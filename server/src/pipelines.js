const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { registryHost } = require('./lib');

const BUILD_TYPES = ['Frontend', 'Backend', 'Full Stack'];
const AUTH_TYPES = ['none', 'ssh', 'token'];

const PIPELINE_STAGES = [
  { stage_order: 1, stage_key: 'git_clone', stage_name: 'Git Clone' },
  { stage_order: 2, stage_key: 'branch_checkout', stage_name: 'Branch Checkout' },
  { stage_order: 3, stage_key: 'repo_validation', stage_name: 'Repository Validation' },
  { stage_order: 4, stage_key: 'dockerfile_validation', stage_name: 'Dockerfile Validation' },
  { stage_order: 5, stage_key: 'docker_build', stage_name: 'Docker Image Build' },
  { stage_order: 6, stage_key: 'image_registration', stage_name: 'Image Registration' },
  { stage_order: 7, stage_key: 'image_push', stage_name: 'Registry Push' },
  { stage_order: 8, stage_key: 'test_execution', stage_name: 'Test Execution' },
  { stage_order: 9, stage_key: 'final_result', stage_name: 'Final Pipeline Result' },
];

const parseJsonArr = (v) => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
};

// Parse real test runner output without inventing numbers when a custom command prints unstructured output.
function parseTestOutput(output, exitCode) {
  const txt = String(output || '');

  // Node.js built-in test runner (node --test)
  const nodeTests = txt.match(/tests\s+(\d+)/i);
  const nodePass = txt.match(/pass\s+(\d+)/i);
  const nodeFail = txt.match(/fail\s+(\d+)/i);
  const nodeSkip = txt.match(/skipped\s+(\d+)/i);
  if (nodeTests && (nodePass || nodeFail)) {
    const total = +nodeTests[1];
    const passed = nodePass ? +nodePass[1] : 0;
    const failed = nodeFail ? +nodeFail[1] : 0;
    const skipped = nodeSkip ? +nodeSkip[1] : 0;
    return { total_tests: total, total_runs: total - skipped, passed_tests: passed, failed_tests: failed, skipped_tests: skipped };
  }

  // Jest / Vitest summary: "Tests: 1 failed, 2 skipped, 5 passed, 8 total"
  const jestLine = txt.match(/Tests:\s+([^\r\n]+)/);
  if (jestLine) {
    const s = jestLine[1];
    const mTot = s.match(/(\d+)\s+total/i);
    if (mTot) {
      const mPass = s.match(/(\d+)\s+passed/i);
      const mFail = s.match(/(\d+)\s+failed/i);
      const mSkip = s.match(/(\d+)\s+skipped/i);
      const total = +mTot[1];
      const passed = mPass ? +mPass[1] : 0;
      const failed = mFail ? +mFail[1] : 0;
      const skipped = mSkip ? +mSkip[1] : 0;
      return { total_tests: total, total_runs: passed + failed, passed_tests: passed, failed_tests: failed, skipped_tests: skipped };
    }
  }

  // Mocha: "5 passing", "1 failing", "2 pending"
  const mPassing = txt.match(/(\d+)\s+passing/i);
  const mFailing = txt.match(/(\d+)\s+failing/i);
  const mPending = txt.match(/(\d+)\s+pending/i);
  if (mPassing || mFailing) {
    const passed = mPassing ? +mPassing[1] : 0;
    const failed = mFailing ? +mFailing[1] : 0;
    const skipped = mPending ? +mPending[1] : 0;
    const total = passed + failed + skipped;
    return { total_tests: total, total_runs: passed + failed, passed_tests: passed, failed_tests: failed, skipped_tests: skipped };
  }

  // Pytest summary line: "=== 4 passed, 1 failed, 1 skipped in 0.42s ==="
  const pyLine = txt.match(/=+\s*([^\r\n=]*\d+\s+(?:passed|failed|error|skipped)[^\r\n=]*)=+/i);
  if (pyLine) {
    const s = pyLine[1];
    const p = +(s.match(/(\d+)\s+passed/i)?.[1] || 0);
    const f = +(s.match(/(\d+)\s+failed/i)?.[1] || 0) + +(s.match(/(\d+)\s+error/i)?.[1] || 0);
    const sk = +(s.match(/(\d+)\s+skipped/i)?.[1] || 0);
    const total = p + f + sk;
    if (total > 0) return { total_tests: total, total_runs: p + f, passed_tests: p, failed_tests: f, skipped_tests: sk };
  }

  // Fallback for generic commands: 1 test command run
  return {
    total_tests: 1,
    total_runs: 1,
    passed_tests: exitCode === 0 ? 1 : 0,
    failed_tests: exitCode === 0 ? 0 : 1,
    skipped_tests: 0,
  };
}

function shellCmd(cmd) {
  return process.platform === 'win32'
    ? { bin: 'cmd.exe', args: ['/d', '/s', '/c', cmd] }
    : { bin: 'sh', args: ['-c', cmd] };
}

function resolveTestCwdConfig(testConfig) {
  if (!testConfig || !String(testConfig).trim()) return null;
  const raw = String(testConfig).trim();
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj.cwd === 'string' && obj.cwd.trim()) return obj.cwd.trim();
      if (obj && typeof obj.workdir === 'string' && obj.workdir.trim()) return obj.workdir.trim();
    } catch { /* treat as plain text */ }
  }
  const m = raw.match(/(?:^|\n)\s*(?:cwd|workdir)\s*[:=]\s*([^\r\n]+)/i);
  return m ? m[1].trim() : null;
}

module.exports = function registerPipelines(app, deps) {
  const {
    store, encrypt, decrypt, run, redact, h, need, httpErr, cfg,
    RE, FOLDERS, inside, gitEnv, gitAuth, genFiles, jobs, newJob, emit, finish, schedule, env, logger,
  } = deps;
  const { NOW } = store;
  const L = logger('ci', 'pipelines');
  const activeExecs = new Map(); // executionId -> { cancelled: boolean }

  const pubPipeline = (p) => ({
    id: p.id,
    name: p.name,
    description: p.description || '',
    buildType: p.build_type,
    repo: p.repo,
    url: p.url,
    branch: p.branch,
    authType: p.auth_type || 'none',
    hasToken: !!p.token_enc,
    registryMode: p.registry_mode || 'none',
    credentialId: p.credential_id || null,
    folder: p.folder,
    dockerfile: p.dockerfile,
    context: p.context_dir,
    image: p.image,
    tag: p.tag,
    buildArgs: parseJsonArr(p.build_args_json),
    envKeys: parseJsonArr(p.env_keys_json),
    preCommands: parseJsonArr(p.pre_commands_json),
    testsEnabled: !!p.tests_enabled,
    testCommand: p.test_command || '',
    testTimeout: p.test_timeout_s || '',
    testConfig: p.test_config || '',
    status: p.status,
    lastExecutionId: p.last_execution_id || null,
    lastExecutedAt: p.last_executed_at || null,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  });

  function validatePipelineBody(b, existing) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    need(name.length >= 1 && name.length <= 120, 'Pipeline name is required (max 120 characters)');
    const description = b.description == null ? null : String(b.description).trim().slice(0, 2000) || null;
    const buildType = b.buildType || 'Full Stack';
    need(BUILD_TYPES.includes(buildType), 'Build type must be Frontend, Backend, or Full Stack');

    const url = typeof b.url === 'string' ? b.url.trim() : '';
    const branch = typeof b.branch === 'string' ? b.branch.trim() : '';
    const authType = AUTH_TYPES.includes(b.authType) ? b.authType : 'none';
    need(RE.url.test(url), 'Invalid Git URL');
    need(RE.branch.test(branch), 'Invalid branch');
    if (authType === 'ssh' && url.startsWith('https://')) throw httpErr(400, 'SSH auth requires a git@ URL');

    let tokenEnc = existing ? existing.token_enc : null;
    if (authType !== 'token') tokenEnc = null;
    else if (typeof b.token === 'string' && b.token.trim()) tokenEnc = encrypt(b.token.trim());

    const folder = FOLDERS.includes(b.folder) ? b.folder : 'Root';
    const dockerfile = typeof b.dockerfile === 'string' ? b.dockerfile.trim() : '';
    need(dockerfile.length > 0 && !dockerfile.includes('\0'), 'Dockerfile path is required');
    const context = typeof b.context === 'string' && b.context.trim() ? b.context.trim() : '.';
    need(!context.includes('\0'), 'Invalid build context');

    const image = typeof b.image === 'string' ? b.image.trim() : '';
    const tag = typeof b.tag === 'string' ? b.tag.trim() : '';
    need(RE.image.test(image), 'Invalid image name (lowercase letters, numbers, . _ - only)');
    need(RE.tag.test(tag), 'Invalid image tag');

    // Registry push: 'none' keeps the image local. 'public' pushes with an optional credential. 'private' needs one.
    const registryMode = ['none', 'public', 'private'].includes(b.registryMode) ? b.registryMode : 'none';
    const credentialId = b.credentialId ? Number(b.credentialId) : null;
    need(credentialId === null || (Number.isInteger(credentialId) && credentialId > 0), 'Invalid registry credential');
    if (registryMode === 'private') need(credentialId, 'A private registry needs a registry credential');

    const buildArgs = (Array.isArray(b.buildArgs) ? b.buildArgs : []).map((a) => {
      const s = String(a).trim();
      const i = s.indexOf('=');
      need(i > 0 && RE.key.test(s.slice(0, i)) && !/[\r\n]/.test(s), 'Build args must be KEY=value');
      return s;
    });
    const envKeys = (Array.isArray(b.envKeys) ? b.envKeys : [])
      .map((k) => String(k).trim())
      .filter(Boolean);
    need(envKeys.every((k) => RE.key.test(k)), 'Environment keys may use letters, numbers and _ only');

    const preCommands = (Array.isArray(b.preCommands) ? b.preCommands : [])
      .map((c) => String(c).trim())
      .filter(Boolean);
    need(preCommands.length <= 20, 'At most 20 pre-commands');
    need(preCommands.every((c) => c.length <= 500 && !/[\0\r\n]/.test(c)), 'Each pre-command must be one line of at most 500 characters');
    need(!preCommands.length || env.allowPreCommands, 'Pre-commands are disabled on this server');

    const testsEnabled = Boolean(b.testsEnabled);
    const testCommand = b.testCommand == null ? null : String(b.testCommand).trim().slice(0, 500) || null;
    need(!testCommand || !/[\0\r\n]/.test(testCommand), 'Test command must be a single line');
    let testTimeout = null;
    if (b.testTimeout !== '' && b.testTimeout != null) {
      const t = Number(b.testTimeout);
      need(Number.isInteger(t) && t >= 5 && t <= 3600, 'Test timeout must be 5–3600 seconds');
      testTimeout = t;
    }
    const testConfig = b.testConfig == null ? null : String(b.testConfig).trim().slice(0, 4000) || null;

    return {
      name,
      description,
      build_type: buildType,
      registry_mode: registryMode,
      credential_id: registryMode === 'none' ? null : credentialId,
      repo: url.replace(/^.*[:/]([^/:]+\/[^/]+?)(\.git)?$/, '$1'),
      url,
      branch,
      auth_type: authType,
      token_enc: tokenEnc,
      folder,
      dockerfile,
      context_dir: context,
      image,
      tag,
      build_args_json: buildArgs,
      env_keys_json: envKeys,
      pre_commands_json: preCommands,
      tests_enabled: testsEnabled ? 1 : 0,
      test_command: testCommand,
      test_timeout_s: testTimeout,
      test_config: testConfig,
    };
  }

  function emitStageEvent(j, payload) {
    if (!j) return;
    j.subs.forEach((r) => r.write(`event: stage\ndata: ${JSON.stringify(payload)}\n\n`));
  }

  async function executePipeline(pipeline, executionId, runtimeToken) {
    const key = `exec-${executionId}`;
    const j = jobs.get(key);
    const c = await cfg();
    const token = runtimeToken || (pipeline.token_enc ? decrypt(pipeline.token_enc) : null);
    const secrets = [token, token && Buffer.from('x-access-token:' + token).toString('base64')];
    const log = (line) => emit(j, redact(line, secrets));
    const dir = path.join(c.workspace, key);
    const src = path.join(dir, 'src');
    const t0 = Date.now();
    const ctrl = { cancelled: false };
    activeExecs.set(executionId, ctrl);

    const buildArgs = parseJsonArr(pipeline.build_args_json);
    const envKeys = parseJsonArr(pipeline.env_keys_json);
    const preCommands = parseJsonArr(pipeline.pre_commands_json);
    const testsEnabled = !!pipeline.tests_enabled;
    const totalStages = PIPELINE_STAGES.length;
    let doneCount = 0;

    const pushProgress = async (stageKey) => {
      const progress = Math.min(100, Math.round((doneCount / totalStages) * 100));
      await store.executions.update(executionId, { current_stage: stageKey, progress });
      emitStageEvent(j, { executionId, stageKey, progress, status: 'Running' });
    };

    const runStage = async (stageKey, stageName, fn) => {
      if (ctrl.cancelled) throw Object.assign(new Error('Execution cancelled by user'), { cancelled: true });
      const st0 = Date.now();
      const stageBuf = [];
      const stageLog = (l) => {
        const clean = redact(l, secrets);
        stageBuf.push(clean);
        emit(j, clean);
      };
      stageLog(`=== [${stageName}] started ===`);
      await store.executions.updateStage(executionId, stageKey, { status: 'Running', started_at: NOW, message: `${stageName} in progress…` });
      await pushProgress(stageKey);
      try {
        const msg = await fn(stageLog);
        const durationMs = Date.now() - st0;
        doneCount++;
        const progress = Math.min(99, Math.round((doneCount / totalStages) * 100));
        await store.executions.updateStage(executionId, stageKey, {
          status: 'Success', finished_at: NOW, duration_ms: durationMs,
          message: String(msg || `${stageName} completed`).slice(0, 490),
          log: stageBuf.join('\n'),
        });
        await store.executions.update(executionId, { progress });
        emitStageEvent(j, { executionId, stageKey, stageStatus: 'Success', progress, durationMs, message: msg });
        stageLog(`=== [${stageName}] succeeded (${(durationMs / 1000).toFixed(2)}s) ===`);
      } catch (err) {
        const durationMs = Date.now() - st0;
        const msg = redact(err.message || `${stageName} failed`, secrets);
        stageLog(`ERROR [${stageName}]: ${msg}`);
        await store.executions.updateStage(executionId, stageKey, {
          status: 'Failed', finished_at: NOW, duration_ms: durationMs,
          message: msg.slice(0, 490),
          log: stageBuf.join('\n'),
        });
        emitStageEvent(j, { executionId, stageKey, stageStatus: 'Failed', durationMs, message: msg });
        throw err;
      }
    };

    let finalStatus = 'Failed';
    let finalErr = null;
    let buildMeta = { df: null, ctx: src };

    try {
      L.info('start', `pipeline #${pipeline.id} "${pipeline.name}" exec #${executionId}`);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });

      // 1. Git Clone
      await runStage('git_clone', 'Git Clone', async (sLog) => {
        const safeUrl = pipeline.url.replace(/\/\/[^@/]*@/, '//***@');
        sLog(`$ git clone --depth 1 --no-checkout ${safeUrl}`);
        const r = await run('git', [...gitAuth(token), 'clone', '--depth', '1', '--no-checkout', '--', pipeline.url, src], { env: gitEnv, onLine: sLog, timeout: 10 * 60e3 });
        if (r.code) throw new Error(`Git clone failed (exit ${r.code})`);
        return `Cloned ${pipeline.repo}`;
      });

      // 2. Branch Checkout
      await runStage('branch_checkout', 'Branch Checkout', async (sLog) => {
        sLog(`$ git fetch --depth 1 origin ${pipeline.branch}`);
        let r = await run('git', ['-C', src, ...gitAuth(token), 'fetch', '--depth', '1', 'origin', pipeline.branch], { env: gitEnv, onLine: sLog, timeout: 5 * 60e3 });
        if (r.code) throw new Error(`Branch "${pipeline.branch}" not found or fetch failed`);
        sLog(`$ git checkout -B ${pipeline.branch} FETCH_HEAD`);
        r = await run('git', ['-C', src, 'checkout', '-B', pipeline.branch, 'FETCH_HEAD'], { env: gitEnv, onLine: sLog, timeout: 2 * 60e3 });
        if (r.code) throw new Error(`Checkout failed for branch "${pipeline.branch}"`);
        const sha = await run('git', ['-C', src, 'rev-parse', '--short', 'HEAD'], { timeout: 10e3 });
        const commit = sha.code === 0 ? sha.out.trim() : '';
        return commit ? `Checked out ${pipeline.branch} (${commit})` : `Checked out ${pipeline.branch}`;
      });

      // 3. Repository Validation
      await runStage('repo_validation', 'Repository Validation', async (sLog) => {
        const wt = await run('git', ['-C', src, 'rev-parse', '--is-inside-work-tree'], { timeout: 10e3 });
        if (wt.code !== 0 || wt.out.trim() !== 'true') throw new Error('Cloned directory is not a valid Git working tree');
        const ctx = await inside(src, pipeline.context_dir || '.');
        const stat = await fs.stat(ctx).catch(() => null);
        if (!stat || !stat.isDirectory()) throw new Error(`Build context folder "${pipeline.context_dir}" does not exist in repository`);
        const items = await fs.readdir(ctx).catch(() => []);
        if (!items.length) throw new Error(`Build context "${pipeline.context_dir}" is empty`);
        sLog(`Build context "${pipeline.context_dir}" verified (${items.length} items)`);
        buildMeta.ctx = ctx;

        for (const cmd of preCommands) {
          sLog(`$ ${cmd}`);
          const sh = shellCmd(cmd);
          const pr = await run(sh.bin, sh.args, { cwd: src, clean: true, env: { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8' }, onLine: sLog, timeout: 5 * 60e3 });
          if (pr.code) throw new Error(`Pre-command failed (exit ${pr.code}): ${cmd}`);
        }
        return `Verified workspace (${items.length} items in ${pipeline.context_dir})`;
      });

      // 4. Dockerfile Validation
      await runStage('dockerfile_validation', 'Dockerfile Validation', async (sLog) => {
        let df = await inside(src, pipeline.dockerfile);
        const st = await fs.stat(df).catch(() => null);
        if (st && st.isFile()) {
          const content = await fs.readFile(df, 'utf8').catch(() => '');
          if (!content.trim()) throw new Error(`Dockerfile "${pipeline.dockerfile}" is empty`);
          const hasFrom = /^\s*FROM\s+/im.test(content);
          if (!hasFrom) sLog(`Warning: ${pipeline.dockerfile} does not contain a top-level FROM instruction`);
          sLog(`Dockerfile found at ${pipeline.dockerfile} (${st.size} bytes)`);
          buildMeta.df = df;
          return `Validated ${pipeline.dockerfile}`;
        }
        sLog(`! ${pipeline.dockerfile} not found in repository, using generated fallback Dockerfile`);
        df = path.join(dir, 'Dockerfile.generated');
        const bPreview = genFiles({ folder: pipeline.folder, image: pipeline.image, tag: pipeline.tag, envKeys }, c);
        await fs.writeFile(df, bPreview['Dockerfile']);
        buildMeta.df = df;
        return `Generated fallback Dockerfile (${pipeline.dockerfile} absent)`;
      });

      // 5. Docker Image Build
      await runStage('docker_build', 'Docker Image Build', async (sLog) => {
        const args = [
          'build', '-f', buildMeta.df, '-t', `${pipeline.image}:${pipeline.tag}`,
          ...buildArgs.flatMap((a) => ['--build-arg', a]),
          '--progress=plain', buildMeta.ctx,
        ];
        sLog(`$ ${c.dockerPath} build -f ${path.basename(buildMeta.df)} -t ${pipeline.image}:${pipeline.tag} ${pipeline.context_dir}`);
        const r = await run(c.dockerPath, args, { cwd: buildMeta.ctx, onLine: sLog });
        if (r.code) throw new Error(`Docker build failed with exit code ${r.code}`);
        return `Built ${pipeline.image}:${pipeline.tag}`;
      });

      // 6. Image Registration
      await runStage('image_registration', 'Image Registration', async (sLog) => {
        const ref = `${pipeline.image}:${pipeline.tag}`;
        sLog(`$ ${c.dockerPath} image inspect ${ref}`);
        const r = await run(c.dockerPath, ['image', 'inspect', ref, '--format', '{{.Id}}|{{.Size}}'], { timeout: 20e3 });
        if (r.code) throw new Error(`Image ${ref} not found in local Docker daemon after build`);
        const [imgId = '', bytesStr = '0'] = r.out.trim().split('|');
        const mb = (Number(bytesStr) / (1024 * 1024)).toFixed(1);
        sLog(`Registered ${ref} · ID ${imgId.slice(0, 19)} · ${mb} MB`);
        return `Registered ${ref} (${mb} MB)`;
      });

      // 7. Registry Push (optional). Private registries always log in with the selected credential; public ones only when one is chosen.
      if (pipeline.registry_mode && pipeline.registry_mode !== 'none') {
        await runStage('image_push', 'Registry Push', async (sLog) => {
          const cred = pipeline.credential_id ? await store.creds.get(pipeline.credential_id) : null;
          if (pipeline.registry_mode === 'private' && !cred) throw new Error('Private registry selected but no credential is set on this pipeline');
          const target = `${cred ? registryHost(cred.url) + '/' : ''}${pipeline.image}:${pipeline.tag}`;
          const cfgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbm-push-'));
          try {
            if (cred) {
              const pass = decrypt(cred.secret_enc);
              secrets.push(pass);
              sLog(`$ docker login ${cred.url} (as ${cred.username})`);
              const lg = await run(c.dockerPath, ['--config', cfgDir, 'login', cred.url, '-u', cred.username, '--password-stdin'], { input: pass, onLine: sLog, timeout: 60e3 });
              if (lg.code) throw new Error('Registry login failed');
            } else {
              sLog('No registry credential selected: pushing without login (public registry).');
            }
            sLog(`$ docker tag ${pipeline.image}:${pipeline.tag} ${target}`);
            const tg = await run(c.dockerPath, ['tag', `${pipeline.image}:${pipeline.tag}`, target], { onLine: sLog, timeout: 60e3 });
            if (tg.code) throw new Error('docker tag failed');
            sLog(`$ docker push ${target}`);
            const pu = await run(c.dockerPath, ['--config', cfgDir, 'push', target], { onLine: sLog, timeout: 30 * 60e3 });
            if (pu.code) throw new Error(`Push failed (exit ${pu.code})`);
            return `Pushed ${target}`;
          } finally {
            await fs.rm(cfgDir, { recursive: true, force: true }).catch(() => {});
          }
        });
      } else {
        doneCount++;
        const progress = Math.min(99, Math.round((doneCount / totalStages) * 100));
        await store.executions.updateStage(executionId, 'image_push', { status: 'Skipped', message: 'Registry push not selected for this pipeline' });
        await store.executions.update(executionId, { current_stage: 'image_push', progress });
        emitStageEvent(j, { executionId, stageKey: 'image_push', stageStatus: 'Skipped', progress, message: 'Registry push not selected' });
        log('=== [Registry Push] skipped (not selected) ===');
      }

      // 8. Test Execution (optional)
      if (!testsEnabled) {
        doneCount++;
        const progress = Math.min(99, Math.round((doneCount / totalStages) * 100));
        await store.executions.updateStage(executionId, 'test_execution', {
          status: 'Skipped',
          message: 'Test cases disabled for this pipeline',
        });
        await store.executions.upsertTestResult(executionId, {
          enabled: 0, test_command: null, status: 'Skipped',
        });
        await store.executions.update(executionId, { current_stage: 'test_execution', progress });
        emitStageEvent(j, { executionId, stageKey: 'test_execution', stageStatus: 'Skipped', progress, message: 'Test cases disabled' });
        log('=== [Test Execution] skipped (test cases disabled) ===');
      } else if (!pipeline.test_command || !pipeline.test_command.trim()) {
        doneCount++;
        const progress = Math.min(99, Math.round((doneCount / totalStages) * 100));
        await store.executions.updateStage(executionId, 'test_execution', {
          status: 'Skipped',
          message: 'No test command configured',
        });
        await store.executions.upsertTestResult(executionId, {
          enabled: 1, test_command: null, status: 'Skipped',
          total_tests: 0, total_runs: 0, passed_tests: 0, failed_tests: 0, skipped_tests: 0, duration_ms: 0,
        });
        await store.executions.update(executionId, { current_stage: 'test_execution', progress });
        emitStageEvent(j, { executionId, stageKey: 'test_execution', stageStatus: 'Skipped', progress, message: 'No test command configured' });
        log('=== [Test Execution] skipped (no test command configured) ===');
      } else {
        await runStage('test_execution', 'Test Execution', async (sLog) => {
          const customCwd = resolveTestCwdConfig(pipeline.test_config);
          let testCwd = buildMeta.ctx;
          if (customCwd) {
            testCwd = await inside(src, customCwd);
          } else {
            const hasCtxPkg = await fs.stat(path.join(buildMeta.ctx, 'package.json')).catch(() => null);
            if (!hasCtxPkg) testCwd = src;
          }
          const timeoutMs = (pipeline.test_timeout_s || 300) * 1000;
          const cmd = pipeline.test_command.trim();
          const tt0 = Date.now();
          await store.executions.upsertTestResult(executionId, {
            enabled: 1, test_command: cmd, status: 'Running',
          });
          sLog(`$ ${cmd} (cwd: ${path.relative(src, testCwd) || '.'}, timeout: ${Math.round(timeoutMs / 1000)}s)`);
          const sh = shellCmd(cmd);
          const tr = await run(sh.bin, sh.args, {
            cwd: testCwd,
            clean: true,
            env: { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8', CI: 'true' },
            onLine: sLog,
            timeout: timeoutMs,
          });
          const testDuration = Date.now() - tt0;
          const counts = parseTestOutput(tr.out, tr.code);
          const failedDetails = tr.code !== 0
            ? `Command "${cmd}" exited with code ${tr.code}\n${tr.out.trim().split('\n').slice(-25).join('\n')}`
            : null;
          await store.executions.upsertTestResult(executionId, {
            enabled: 1,
            test_command: cmd,
            ...counts,
            duration_ms: testDuration,
            status: tr.code === 0 ? 'Passed' : 'Failed',
            failed_details: failedDetails,
          });
          if (tr.code !== 0) {
            throw new Error(`Tests failed (${counts.failed_tests} failed, exit code ${tr.code})`);
          }
          return `${counts.passed_tests}/${counts.total_tests} tests passed in ${(testDuration / 1000).toFixed(2)}s`;
        });
      }

      // 8. Final Pipeline Result
      await runStage('final_result', 'Final Pipeline Result', async (sLog) => {
        sLog(`Pipeline "${pipeline.name}" completed. Image ${pipeline.image}:${pipeline.tag} is ready locally.`);
        return `Success · ${pipeline.image}:${pipeline.tag} ready`;
      });
      finalStatus = 'Success';
    } catch (e) {
      finalStatus = e.cancelled || ctrl.cancelled ? 'Cancelled' : 'Failed';
      finalErr = redact(e.message || 'Pipeline execution failed', secrets);
      L.error('fail', `exec #${executionId}: ${finalErr}`);

      // Mark any pending stages as Skipped, and Final Pipeline Result as Failed
      const stages = await store.executions.stages(executionId);
      for (const s of stages) {
        if (s.stage_key === 'final_result') {
          await store.executions.updateStage(executionId, 'final_result', {
            status: 'Failed',
            started_at: NOW,
            finished_at: NOW,
            duration_ms: 0,
            message: finalErr.slice(0, 490),
          });
        } else if (s.status === 'Pending' || (finalStatus === 'Cancelled' && s.status === 'Running')) {
          await store.executions.updateStage(executionId, s.stage_key, {
            status: 'Skipped',
            message: finalStatus === 'Cancelled' ? 'Cancelled by user' : 'Skipped due to earlier failure',
          });
        }
      }
      emitStageEvent(j, { executionId, stageKey: 'final_result', stageStatus: 'Failed', message: finalErr });
    } finally {
      activeExecs.delete(executionId);
      if (!env.keepWorkspace) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      const secs = Math.max(0, Math.round((Date.now() - t0) / 1000));
      const fullLog = j.lines.join('\n');
      await store.executions.update(executionId, {
        status: finalStatus,
        ...(finalStatus === 'Success' ? { progress: 100 } : {}),
        finished_at: NOW,
        duration_s: secs,
        error_message: finalErr,
        log: fullLog,
      }).catch((e) => L.store?.error?.('save', `exec #${executionId} not saved: ${e.message}`));
      await store.pipelines.update(pipeline.id, {
        status: finalStatus,
        last_execution_id: executionId,
        last_executed_at: NOW,
      }).catch(() => {});
      if (finalStatus === 'Success') L.info('done', `exec #${executionId} "${pipeline.name}" finished in ${secs}s`);
      emitStageEvent(j, { executionId, status: finalStatus, progress: finalStatus === 'Success' ? 100 : undefined });
      finish(key, j, finalStatus);
    }
  }

  async function checkRegistry(data) {
    if (data.credential_id) need(await store.creds.get(data.credential_id), 'Registry credential not found');
  }

  // ---------- routes ----------
  app.get('/api/pipelines', h(async (_, res) => {
    const rows = await store.pipelines.list();
    res.json(rows.map(pubPipeline));
  }));

  app.post('/api/pipelines', h(async (req, res) => {
    const data = validatePipelineBody(req.body || {}, null);
    await checkRegistry(data);
    const id = await store.pipelines.add({ ...data, status: 'Ready' });
    L.info('create', `pipeline #${id} "${data.name}" (${data.image}:${data.tag})`);
    res.status(201).json(pubPipeline(await store.pipelines.get(id)));
  }));

  app.get('/api/pipelines/:id', h(async (req, res) => {
    const row = await store.pipelines.get(+req.params.id);
    if (!row) throw httpErr(404, 'Pipeline not found');
    res.json(pubPipeline(row));
  }));

  app.put('/api/pipelines/:id', h(async (req, res) => {
    const cur = await store.pipelines.get(+req.params.id);
    if (!cur) throw httpErr(404, 'Pipeline not found');
    const data = validatePipelineBody(req.body || {}, cur);
    await checkRegistry(data);
    await store.pipelines.update(cur.id, data);
    L.info('update', `pipeline #${cur.id} "${data.name}"`);
    res.json(pubPipeline(await store.pipelines.get(cur.id)));
  }));

  app.delete('/api/pipelines/:id', h(async (req, res) => {
    const cur = await store.pipelines.get(+req.params.id);
    if (!cur) throw httpErr(404, 'Pipeline not found');
    const running = await store.pipelines.runningExecution(cur.id);
    if (running) throw httpErr(409, 'Cannot delete a pipeline while it is running');
    await store.pipelines.remove(cur.id);
    L.info('delete', `pipeline #${cur.id} "${cur.name}"`);
    res.json({ ok: true });
  }));

  app.post('/api/pipelines/:id/run', h(async (req, res) => {
    const pipeline = await store.pipelines.get(+req.params.id);
    if (!pipeline) throw httpErr(404, 'Pipeline not found');
    const running = await store.pipelines.runningExecution(pipeline.id);
    if (running) throw httpErr(409, `Pipeline "${pipeline.name}" is already running (Execution #${running.id})`);

    const runtimeToken = typeof req.body?.token === 'string' && req.body.token.trim() ? req.body.token.trim() : null;
    const executionId = await store.executions.add({
      pipeline_id: pipeline.id,
      pipeline_name: pipeline.name,
      repo: pipeline.repo,
      url: pipeline.url,
      branch: pipeline.branch,
      build_type: pipeline.build_type,
      image: pipeline.image,
      tag: pipeline.tag,
      status: 'Running',
      current_stage: 'git_clone',
      progress: 0,
    });
    await store.executions.addStages(executionId, PIPELINE_STAGES.map((s) => ({
      ...s,
      status: s.stage_key === 'test_execution' && !pipeline.tests_enabled ? 'Skipped' : 'Pending',
      message: s.stage_key === 'test_execution' && !pipeline.tests_enabled ? 'Test cases disabled' : null,
    })));
    await store.executions.upsertTestResult(executionId, {
      enabled: pipeline.tests_enabled ? 1 : 0,
      test_command: pipeline.test_command || null,
      status: pipeline.tests_enabled ? 'Pending' : 'Skipped',
    });
    await store.pipelines.update(pipeline.id, {
      status: 'Running',
      last_execution_id: executionId,
      last_executed_at: NOW,
    });

    newJob(`exec-${executionId}`);
    schedule(() => executePipeline(pipeline, executionId, runtimeToken));
    res.status(202).json({
      executionId,
      pipelineId: pipeline.id,
      status: 'Running',
    });
  }));

  app.get('/api/pipelines/:id/executions', h(async (req, res) => {
    const rows = await store.executions.list({ pipelineId: +req.params.id });
    res.json(rows);
  }));

  app.get('/api/executions', h(async (req, res) => {
    const rows = await store.executions.list({ pipelineId: req.query.pipelineId ? +req.query.pipelineId : undefined });
    res.json(rows);
  }));

  app.get('/api/executions/:executionId', h(async (req, res) => {
    const execution = await store.executions.get(+req.params.executionId);
    if (!execution) throw httpErr(404, 'Execution not found');
    const [stages, testResult] = await Promise.all([
      store.executions.stages(execution.id),
      store.executions.getTestResult(execution.id),
    ]);
    res.json({ execution, stages, testResult });
  }));

  app.post('/api/executions/:executionId/cancel', h(async (req, res) => {
    const execution = await store.executions.get(+req.params.executionId);
    if (!execution) throw httpErr(404, 'Execution not found');
    if (execution.status !== 'Running') throw httpErr(409, 'Execution is not currently running');
    const ctrl = activeExecs.get(execution.id);
    if (ctrl) ctrl.cancelled = true;
    res.json({ ok: true, status: 'Cancelling' });
  }));

  app.get('/api/executions/:executionId/logs', h(async (req, res) => {
    const id = +req.params.executionId;
    const key = `exec-${id}`;
    const j = jobs.get(key);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    if (!j) {
      const row = await store.executions.logOf(id);
      if (!row) throw httpErr(404, 'Execution not found');
      (row.log || '').split('\n').filter(Boolean).forEach((line) => res.write(`data: ${JSON.stringify({ line })}\n\n`));
      return res.end(`event: end\ndata: ${JSON.stringify({ status: row.status })}\n\n`);
    }
    j.lines.forEach((line) => res.write(`data: ${JSON.stringify({ line })}\n\n`));
    if (j.done) return res.end(`event: end\ndata: ${JSON.stringify({ status: j.status })}\n\n`);
    j.subs.add(res);
    req.on('close', () => j.subs.delete(res));
  }));
};
