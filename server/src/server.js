const env = require('./env');   // must be first: validates every environment variable, exits with a clear list if any is missing
const express = require('express');
const cors = require('cors');
const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { encrypt, decrypt, run, redact } = require('./lib');
const store = require('./store');
const logger = require('./logger');
const registerConnections = require('./connections');
const registerPipelines = require('./pipelines');

const L = { app: logger('app', 'server'), http: logger('http', 'api'), store: logger('storage', store.mode), build: logger('ci', 'builds'), push: logger('ci', 'push'),
  git: logger('ci', 'git'), img: logger('ci', 'images'), cred: logger('ci', 'credentials') };
// DB state: with the database disabled storage is ready immediately; otherwise it is ready once the schema is applied.
const state = { ready: !store.enabled, error: null };

const app = express();
app.use(express.json({ limit: '1mb' }));   // kubeconfig uploads can be up to 512 KB
app.use(cors({ origin: env.corsOrigin === '*' ? '*' : env.corsOrigin.split(',').map((s) => s.trim()).filter(Boolean) }));

// One line per API write (and per request at LOG_LEVEL=debug). Health polling and reads stay quiet by default.
app.use('/api', (req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const write = req.method !== 'GET' && req.method !== 'OPTIONS';
    const lvl = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : write ? 'info' : 'debug';
    L.http[lvl](req.method.toLowerCase(), `${req.originalUrl.split('?')[0]} ${res.statusCode} ${Date.now() - t0}ms`);
  });
  next();
});

// ---------- helpers ----------
const httpErr = (status, message) => Object.assign(new Error(message), { status });
const h = (fn) => (req, res, next) => fn(req, res).catch(next);
const RE = {
  url: /^(git@[\w.-]+:[\w./-]+|https:\/\/[\w.-]+\/[\w./-]+)$/,
  branch: /^[\w][\w./-]{0,100}$/,
  image: /^[a-z0-9]+([._-][a-z0-9]+)*(\/[a-z0-9]+([._-][a-z0-9]+)*)*$/,
  tag: /^[\w][\w.-]{0,127}$/,
  key: /^[A-Za-z_][A-Za-z0-9_]*$/,
  imgId: /^(sha256:)?[a-f0-9]{12,64}$/,
};
const need = (ok, msg) => { if (!ok) throw httpErr(400, msg); };
const TYPES = ['Docker Hub', 'GitHub Container Registry', 'AWS Elastic Container Registry', 'Custom Private Registry'];
const FOLDERS = ['Client', 'Server', 'Root', 'Custom'];

// Required bearer token (also accepted as ?token= so EventSource can use it).
// /api/health is the only route without it: it answers with a minimal body until the caller is authenticated.
const authenticated = (req) => {
  const got = Buffer.from(req.get('authorization') || 'Bearer ' + (req.query.token || ''));
  const want = Buffer.from('Bearer ' + env.apiToken);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
};
app.use('/api', (req, res, next) => (req.path === '/health' || authenticated(req) ? next() : res.status(401).json({ error: 'Unauthorized' })));

// ---------- settings ----------
const DEF = () => ({
  frontendPort: String(env.clientPort), backendPort: String(env.port), defaultBranch: env.defaultBranch, defaultTag: env.defaultTag,
  dockerPath: env.dockerPath,
  workspace: env.workspaceDir,
});
const cfg = async () => {
  try {
    return { ...DEF(), ...(await store.settings.all()) };
  } catch (e) { L.store.warn('settings', `unavailable, using defaults: ${e.message}`); return DEF(); }
};
app.get('/api/config', h(async (_, res) => res.json(await cfg())));
app.put('/api/config', h(async (req, res) => {
  const b = req.body, out = {};
  for (const k of ['frontendPort', 'backendPort']) if (b[k] != null) { const n = +b[k]; need(Number.isInteger(n) && n > 0 && n < 65536, `${k} must be 1-65535`); out[k] = String(n); }
  const fe = out.frontendPort ?? (await cfg()).frontendPort, be = out.backendPort ?? (await cfg()).backendPort;
  need(fe !== be, 'Frontend and backend ports must differ');
  if (b.dockerPath != null) { need(b.dockerPath === 'docker' || path.isAbsolute(b.dockerPath), 'dockerPath must be "docker" or an absolute path'); out.dockerPath = b.dockerPath; }
  if (b.defaultBranch != null) { need(RE.branch.test(b.defaultBranch), 'Invalid default branch'); out.defaultBranch = b.defaultBranch; }
  if (b.defaultTag != null) { need(RE.tag.test(b.defaultTag), 'Invalid default tag'); out.defaultTag = b.defaultTag; }
  if (b.workspace != null) { need(path.isAbsolute(b.workspace), 'workspace must be an absolute path'); out.workspace = path.normalize(b.workspace); }
  for (const [k, v] of Object.entries(out)) await store.settings.set(k, v);
  res.json(await cfg());
}));

app.get('/api/health', h(async (req, res) => {
  if (!authenticated(req)) return res.json({ authRequired: true, authenticated: false, storage: { ready: state.ready } });
  const c = await cfg();
  const base = { authRequired: true, authenticated: true, storage: { mode: store.mode, enabled: store.enabled, ready: state.ready, error: state.error } };
  try { const r = await run(c.dockerPath, ['version', '--format', '{{.Server.Version}}'], { timeout: 8000 }); res.json({ ...base, docker: r.code === 0 ? 'connected' : 'error', version: r.out.trim() }); }
  catch { res.json({ ...base, docker: 'not found' }); }
}));

// While MySQL is still starting, data routes answer 503 instead of failing with a database error.
app.use('/api', (req, res, next) => (state.ready || req.path === '/health' ? next() : res.status(503).json({ error: state.error || 'Storage is starting, try again in a moment' })));

// ---------- jobs: live log streaming (SSE) ----------
const jobs = new Map();
const newJob = (key) => { const j = { lines: [], subs: new Set(), done: false, status: 'Running' }; jobs.set(key, j); return j; };
const emit = (j, line) => { j.lines.push(line); if (j.lines.length > 5000) j.lines.shift(); j.subs.forEach((r) => r.write(`data: ${JSON.stringify({ line })}\n\n`)); };
const finish = (key, j, status) => {
  j.done = true; j.status = status;
  j.subs.forEach((r) => { r.write(`event: end\ndata: ${JSON.stringify({ status })}\n\n`); r.end(); });
  j.subs.clear(); setTimeout(() => jobs.delete(key), 30 * 60e3);
};
const stream = (key, table) => h(async (req, res) => {
  const k = `${key}-${+req.params.id}`, j = jobs.get(k);
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  if (!j) {
    const row = await store.logOf(table === 'builds' ? 'build' : 'push', +req.params.id);
    if (!row) throw httpErr(404, 'Not found');
    (row.log || '').split('\n').forEach((line) => res.write(`data: ${JSON.stringify({ line })}\n\n`));
    return res.end(`event: end\ndata: ${JSON.stringify({ status: row.status })}\n\n`);
  }
  j.lines.forEach((line) => res.write(`data: ${JSON.stringify({ line })}\n\n`));
  if (j.done) return res.end(`event: end\ndata: ${JSON.stringify({ status: j.status })}\n\n`);
  j.subs.add(res); req.on('close', () => j.subs.delete(res));
});

// simple build queue
let active = 0; const queue = []; const MAX = env.maxConcurrentBuilds;
const pump = () => { while (active < MAX && queue.length) { active++; queue.shift()(); } };
const schedule = (fn) => { queue.push(() => fn().catch(() => {}).finally(() => { active--; pump(); })); pump(); };

// ---------- generated files (previews contain no secret values) ----------
function genFiles(b, ports) {
  const port = b.folder === 'Server' ? ports.backendPort : ports.frontendPort;
  const keys = (b.envKeys || []).filter((k) => RE.key.test(k));
  return {
    'Dockerfile': `# Generated – used only if the repository has no Dockerfile at the chosen path\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build --if-present\nEXPOSE ${port}\nCMD ["npm","start"]\n`,
    '.env.example': keys.map((k) => `${k}=`).join('\n') + `\nFRONTEND_PORT=${ports.frontendPort}\nBACKEND_PORT=${ports.backendPort}\n`,
    'docker-compose.yaml': `services:\n  frontend:\n    image: ${b.image}:${b.tag}\n    ports:\n      - "${ports.frontendPort}:${ports.frontendPort}"\n  backend:\n    image: ${b.image}:${b.tag}\n    ports:\n      - "${ports.backendPort}:${ports.backendPort}"\n    env_file: .env\n`,
  };
}

function parseBuild(b) {
  need(RE.url.test(b.url || ''), 'Invalid Git URL');
  need(RE.branch.test(b.branch || ''), 'Invalid branch');
  need(FOLDERS.includes(b.folder), 'Invalid folder');
  need(RE.image.test(b.image || ''), 'Invalid image name');
  need(RE.tag.test(b.tag || ''), 'Invalid tag');
  need(typeof b.dockerfile === 'string' && b.dockerfile.length && !b.dockerfile.includes('\0'), 'Dockerfile path required');
  const args = (b.buildArgs || []).map((a) => { const i = String(a).indexOf('='); need(i > 0 && RE.key.test(a.slice(0, i)) && !/[\r\n]/.test(a), 'Build args must be KEY=value'); return a; });
  const pre = Array.isArray(b.preCommands) ? b.preCommands.map((c) => String(c).trim()).filter(Boolean) : [];
  need(pre.length <= 20, 'At most 20 pre-commands');
  need(pre.every((c) => c.length <= 500 && !/[\0\r\n]/.test(c)), 'Each pre-command must be one line of at most 500 characters');
  need(!pre.length || env.allowPreCommands, 'Pre-commands are disabled on this server');
  return { ...b, buildArgs: args, preCommands: pre, context: b.context || '.', repo: b.url.replace(/^.*[:/]([^/:]+\/[^/]+?)(\.git)?$/, '$1') };
}
const inside = async (root, rel) => {
  const p = path.resolve(root, rel);
  if (p !== root && !p.startsWith(root + path.sep)) throw httpErr(400, `Path escapes repository: ${rel}`);
  const [rp, rr] = await Promise.all([fs.realpath(p).catch(() => p), fs.realpath(root)]);
  if (rp !== rr && !rp.startsWith(rr + path.sep)) throw httpErr(400, `Path escapes repository: ${rel}`);
  return p;
};
const gitEnv = { GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new' };
const gitAuth = (token) => (token ? ['-c', 'http.extraHeader=Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64')] : []);

// Connect to a repository: list branches and find Dockerfiles / .env.example files on the chosen branch.
app.post('/api/git/inspect', h(async (req, res) => {
  const { url, branch, token } = req.body;
  need(RE.url.test(url || ''), 'Invalid Git URL');
  need(!branch || RE.branch.test(branch), 'Invalid branch');
  const secrets = [token, token && Buffer.from('x-access-token:' + token).toString('base64')];
  const auth = gitAuth(token);
  const fail = (out) => { L.git.warn('inspect', `${url.replace(/\/\/[^@/]*@/, '//***@')} unreachable`); res.json({ ok: false, message: redact(out.trim().slice(-300), secrets) }); };

  const ls = await run('git', [...auth, 'ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*'], { env: gitEnv, timeout: 30e3 });
  if (ls.code) return fail(ls.out);
  let head = null; const found = [];
  for (const line of ls.out.split('\n')) {
    const m = line.match(/^ref: refs\/heads\/(\S+)\tHEAD$/) || line.match(/^[0-9a-f]{40,64}\trefs\/heads\/(\S+)$/);
    if (!m) continue;
    line.startsWith('ref:') ? (head = m[1]) : found.push(m[1]);
  }
  const branches = found.filter((x) => RE.branch.test(x)).sort((x, y) => (x === head ? -1 : y === head ? 1 : x.localeCompare(y))).slice(0, 100);
  if (!branches.length) return fail('Repository is reachable but has no branches');
  const use = branches.includes(branch) ? branch : branches[0];

  // Tree-only clone (no file contents): enough to find Dockerfiles quickly
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbm-git-'));
  try {
    const cl = await run('git', [...auth, 'clone', '--depth', '1', '--filter=blob:none', '--no-checkout', '--branch', use, '--', url, dir], { env: gitEnv, timeout: 60e3 });
    if (cl.code) return fail(cl.out);
    const tree = await run('git', ['-C', dir, 'ls-tree', '-r', '--name-only', 'HEAD'], { timeout: 30e3 });
    const files = tree.out.split('\n').filter((f) => f && !/(^|\/)node_modules\//.test(f));
    const dockerfiles = files.filter((f) => /(^|\/)Dockerfile(\.[\w.-]+)?$/i.test(f) && f.split('/').length <= 5)
      .map((f) => ({ path: f, dir: path.posix.dirname(f) }))
      .sort((x, y) => (x.dir === '.' ? -1 : y.dir === '.' ? 1 : x.path.localeCompare(y.path))).slice(0, 30);
    const envExamples = files.filter((f) => /(^|\/)\.env\.(example|sample)$/.test(f) && f.split('/').length <= 4).slice(0, 10);
    res.json({
      ok: true, branch: use, branches, dockerfiles, envExamples,
      message: `Connected · ${branches.length} branch${branches.length === 1 ? '' : 'es'} · ${dockerfiles.length} Dockerfile${dockerfiles.length === 1 ? '' : 's'} found on ${use}`,
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}));

app.post('/api/preview/files', h(async (req, res) => {
  const b = req.body, ports = await cfg();
  need(RE.image.test(b.image || '') && RE.tag.test(b.tag || ''), 'Invalid image or tag');
  res.json(genFiles({ ...b, envKeys: Array.isArray(b.envKeys) ? b.envKeys : [] }, ports));
}));

// ---------- builds ----------
async function runBuild(id, b, token) {
  const c = await cfg(), key = `build-${id}`, j = jobs.get(key);
  const secrets = [token, token && Buffer.from('x-access-token:' + token).toString('base64')];
  const log = (l) => emit(j, redact(l, secrets));
  const dir = path.join(c.workspace, key), t0 = Date.now();
  let status = 'Failed';
  try {
    await store.builds.update(id, { status: 'Running' });
    L.build.info('start', `#${id} ${b.image}:${b.tag} from ${b.repo}@${b.branch}`);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const src = path.join(dir, 'src');
    log(`$ git clone --depth 1 --branch ${b.branch} ${b.url.replace(/\/\/[^@/]*@/, '//***@')}`);
    let r = await run('git', [...gitAuth(token), 'clone', '--depth', '1', '--branch', b.branch, '--', b.url, src], { env: gitEnv, onLine: log, timeout: 10 * 60e3 });
    if (r.code) throw new Error('git clone failed');
    for (const cmd of b.preCommands) {   // user pre-commands run in the repo root, with a clean environment (no server secrets)
      log(`$ ${cmd}`);
      r = await run('sh', ['-c', cmd], { cwd: src, clean: true, env: { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8' }, onLine: log, timeout: 5 * 60e3 });
      if (r.code) throw new Error(`pre-command failed (exit ${r.code}): ${cmd}`);
    }
    let df = await inside(src, b.dockerfile);
    const ctx = await inside(src, b.context);
    const names = await fs.readdir(ctx).catch(() => []);
    log(`Build context "${b.context}" has ${names.length} item(s): ${names.slice(0, 30).join(', ') || '(empty)'}`);
    if (!(await fs.stat(df).catch(() => null))) {
      log(`! ${b.dockerfile} not found in repository, using generated Dockerfile`);
      df = path.join(dir, 'Dockerfile.generated');
      await fs.writeFile(df, genFiles(b, c)['Dockerfile']);
    }
    const args = ['build', '-f', df, '-t', `${b.image}:${b.tag}`, ...b.buildArgs.flatMap((a) => ['--build-arg', a]), '--progress=plain', ctx];
    log(`$ docker ${args.slice(0, 4).join(' ')} …`);
    r = await run(c.dockerPath, args, { onLine: log, cwd: ctx });
    if (r.code) throw new Error(`docker build exited with code ${r.code}`);
    status = 'Success'; log(`Successfully built ${b.image}:${b.tag}. The image has NOT been pushed.`);
  } catch (e) { log(`ERROR: ${e.message}`); L.build.error('fail', `#${id} ${e.message}`); }
  finally {
    if (!env.keepWorkspace) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    const secs = Math.round((Date.now() - t0) / 1000);
    await store.builds.update(id, { status, duration_s: secs, log: j.lines.join('\n') }).catch((e) => L.store.error('save', `build #${id} result not saved: ${e.message}`));
    if (status === 'Success') L.build.info('done', `#${id} ${b.image}:${b.tag} built in ${secs}s`);
    finish(key, j, status);
  }
}

app.post('/api/builds', h(async (req, res) => {
  const b = parseBuild(req.body), ports = await cfg();
  const files = genFiles({ ...b, envKeys: b.envKeys }, ports);
  const id = await store.builds.add({ repo: b.repo, url: b.url, branch: b.branch, folder: b.folder, dockerfile: b.dockerfile, context_dir: b.context, image: b.image, tag: b.tag, files_json: files });
  newJob(`build-${id}`);
  L.build.info('queue', `#${id} ${b.image}:${b.tag} (${active}/${MAX} running, ${queue.length} waiting)`);
  schedule(() => runBuild(id, b, b.token));   // token lives in memory only, never stored
  res.status(202).json({ id, status: 'Queued' });
}));
app.get('/api/builds', h(async (req, res) => res.json(await store.builds.list(req.query))));
app.get('/api/builds/:id', h(async (req, res) => {
  const b = await store.builds.get(+req.params.id);
  b ? res.json(b) : res.status(404).json({ error: 'Not found' });
}));
app.get('/api/builds/:id/logs', stream('build', 'builds'));
app.get('/api/dashboard', h(async (_, res) => {
  res.json({ ...(await store.builds.stats()), recent: await store.builds.recent(8), repos: await store.builds.repos(5) });
}));

// ---------- local images ----------
app.get('/api/images', h(async (_, res) => {
  const c = await cfg();
  const r = await run(c.dockerPath, ['images', '--format', '{{json .}}'], { timeout: 20e3 });
  res.json(r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((i) => ({ repository: i.Repository, tag: i.Tag, id: i.ID, size: i.Size, created: i.CreatedAt, createdSince: i.CreatedSince, digest: i.Digest, containers: i.Containers })));
}));
app.delete('/api/images/:id', h(async (req, res) => {
  need(RE.imgId.test(req.params.id), 'Invalid image id');
  const c = await cfg(); const r = await run(c.dockerPath, ['rmi', req.params.id], { timeout: 60e3 });
  if (r.code) return res.status(409).json({ error: r.out.trim().slice(-300) });
  L.img.info('remove', req.params.id);
  res.json({ ok: true });
}));

// ---------- credentials ----------
const pub = (c) => ({ id: c.id, name: c.name, type: c.type, url: c.url, username: c.username, secret: '••••••••••••', isDefault: !!c.is_default });
const credBody = (b, partial) => {
  need(b.name && b.name.length <= 120, 'Name required'); need(TYPES.includes(b.type), 'Invalid registry type');
  need(/^[\w.-]+(:\d+)?(\/[\w.-]+)*$/.test(b.url || ''), 'Invalid registry URL'); need(b.username, 'Username required');
  if (!partial) need(b.secret, 'Access token / password required');
};
app.get('/api/credentials', h(async (_, res) => res.json((await store.creds.list()).map(pub))));
app.post('/api/credentials', h(async (req, res) => {
  const b = req.body; credBody(b);
  const first = (await store.creds.count()) === 0;
  const id = await store.creds.add({ name: b.name, type: b.type, url: b.url, username: b.username, secret_enc: encrypt(b.secret), is_default: first ? 1 : 0 });
  L.cred.info('create', `saved "${b.name}" (${b.type})`);
  res.status(201).json({ id });
}));
app.put('/api/credentials/:id', h(async (req, res) => {
  const b = req.body; credBody(b, true);
  need(await store.creds.get(+req.params.id), 'Credential not found');
  await store.creds.update(+req.params.id, { name: b.name, type: b.type, url: b.url, username: b.username, ...(b.secret ? { secret_enc: encrypt(b.secret) } : {}) });
  L.cred.info('update', `updated "${b.name}"`);
  res.json({ ok: true });
}));
app.delete('/api/credentials/:id', h(async (req, res) => { await store.creds.remove(+req.params.id); L.cred.info('delete', `removed credential #${+req.params.id}`); res.json({ ok: true }); }));
app.put('/api/credentials/:id/default', h(async (req, res) => { await store.creds.setDefault(+req.params.id); res.json({ ok: true }); }));

// docker login inside a throwaway config dir so host credentials are never touched
async function withLogin(credId, fn) {
  const c = await store.creds.get(+credId);
  if (!c) throw httpErr(404, 'Credential not found');
  const secret = decrypt(c.secret_enc), cfgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbm-'));
  const d = (await cfg()).dockerPath;
  try {
    const r = await run(d, ['--config', cfgDir, 'login', c.url, '-u', c.username, '--password-stdin'], { input: secret, timeout: 60e3 });
    return await fn({ c, secret, cfgDir, dockerPath: d, login: r });
  } finally { await fs.rm(cfgDir, { recursive: true, force: true }).catch(() => {}); }
}
app.post('/api/credentials/:id/test', h(async (req, res) => {
  await withLogin(req.params.id, async ({ c, login, secret }) => {
    L.cred[login.code === 0 ? 'info' : 'warn']('test', `login to ${c.url} as ${c.username} ${login.code === 0 ? 'succeeded' : 'failed'}`);
    res.json({ ok: login.code === 0, message: redact(login.out.trim().slice(-300), [secret]) });
  });
}));

// ---------- push (manual only) ----------
app.post('/api/push', h(async (req, res) => {
  const { image, tag, credentialId } = req.body;
  need(RE.image.test(image || '') && RE.tag.test(tag || ''), 'Invalid image or tag');
  const c = await store.creds.get(+credentialId);
  need(c, 'Select a saved credential');
  const hub = c.type === 'Docker Hub' || c.type === 'GitHub Container Registry';
  const host = c.type === 'Docker Hub' ? 'docker.io' : c.url;
  const ref = `${host}/${hub ? c.username.toLowerCase() + '/' : ''}${image}:${tag}`;
  const d = (await cfg()).dockerPath;
  const chk = await run(d, ['image', 'inspect', `${image}:${tag}`], { timeout: 15e3 });
  need(chk.code === 0, 'Image not found locally. Build it first.');
  const pid = await store.pushes.add({ image_ref: ref, credential_id: c.id });
  const key = `push-${pid}`, j = newJob(key);
  L.push.info('start', `#${pid} ${ref}`);
  res.status(202).json({ id: pid, ref });
  (async () => {
    let status = 'Failed';
    try {
      await withLogin(c.id, async ({ secret, cfgDir, dockerPath, login }) => {
        const log = (l) => emit(j, redact(l, [secret]));
        log(`$ docker login ${c.url} (as ${c.username})`); login.out.split('\n').filter(Boolean).forEach(log);
        if (login.code) throw new Error('Registry login failed');
        log(`$ docker tag ${image}:${tag} ${ref}`);
        if ((await run(dockerPath, ['tag', `${image}:${tag}`, ref], { onLine: log })).code) throw new Error('docker tag failed');
        log(`$ docker push ${ref}`);
        if ((await run(dockerPath, ['--config', cfgDir, 'push', ref], { onLine: log })).code) throw new Error('docker push failed');
        status = 'Success'; log(`Pushed ${ref}`);
      });
    } catch (e) { emit(j, `ERROR: ${redact(e.message, [])}`); L.push.error('fail', `#${pid} ${e.message}`); }
    await store.pushes.update(pid, { status, log: j.lines.join('\n') }).catch((e) => L.store.error('save', `push #${pid} result not saved: ${e.message}`));
    if (status === 'Success') L.push.info('done', `#${pid} pushed ${ref}`);
    finish(key, j, status);
  })();
}));
app.get('/api/push/:id/logs', stream('push', 'pushes'));

// ---------- CD: connections (SSH), dashboard summary, activity ----------
registerConnections(app, { store, encrypt, decrypt, h, need, httpErr });

// ---------- CI: pipelines, executions, optional test results ----------
registerPipelines(app, {
  store, encrypt, decrypt, run, redact, h, need, httpErr, cfg,
  RE, FOLDERS, inside, gitEnv, gitAuth, genFiles, jobs, newJob, emit, finish, schedule, env, logger,
});

// ---------- CD: deployments (registry tags, patch the image in a manifest, apply to a Kubernetes cluster) ----------
require('./deploy')(app, { store, h, need, httpErr, inside, gitEnv, gitAuth, logger });

// ---------- serve the built frontend (single-port deployment) ----------
const dist = path.join(__dirname, '..', '..', 'client', 'dist');
if (require('fs').existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_, res) => res.sendFile(path.join(dist, 'index.html')));
}

// ---------- errors ----------
app.use((e, req, res, _next) => {
  if (!e.status) L.app.error('unhandled', `${req.method} ${req.path}: ${e.message}`);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Internal server error' });
});
process.on('unhandledRejection', (e) => L.app.error('rejection', e && e.message ? e.message : e));
process.on('uncaughtException', (e) => { L.app.error('crash', e.message); process.exit(1); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function prepareStorage() {
  for (let i = 1; ; i++) {
    try { await store.init(); return; }
    catch (e) {
      state.error = e.message;
      if (i >= 60) throw e;
      if (i === 1 || i % 10 === 0) L.store.warn('wait', `${store.mode} not reachable yet (attempt ${i}/60): ${e.message}`);
      await sleep(3000);
    }
  }
}

// Listen first so the port always answers (/api/health works before the DB is ready); prepare storage in the background.
const port = env.port, host = env.host;
app.listen(port, host, () => L.app.info('listen', `http://${host}:${port}`));

prepareStorage().then(async () => {
  // Builds interrupted by a restart cannot resume; mark them failed.
  await store.builds.failInterrupted();
  await store.pipelines.failInterrupted();
  state.ready = true; state.error = null;
  L.store.info('ready', store.enabled ? `${store.mode} ${require('./dbconfig').describe()}` : 'database disabled (ENABLE_DB=false), keeping data in session memory (lost on restart)');
}).catch((e) => { L.store.error('start', `failed: ${e.message}`); process.exit(1); });
