// Deployments (CD). A deployment takes an image built by a CI pipeline, optionally logs in to its registry to list the
// available versions, patches the image into one manifest from the pipeline's repository, and applies that manifest
// to a Kubernetes cluster saved on the Connections page. Every step is logged and stored with the deployment.
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const kube = require('./kube');
const { registryHost, decrypt, run, redact } = require('./lib');

const TAG_RE = /^[\w][\w.-]{0,127}$/;
const IMAGE_RE = /^[a-z0-9]+([._/-][a-z0-9]+)*$/;
const K8S_NAME = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

module.exports = function registerDeploy(app, deps) {
  const { store, h, need, httpErr, inside, gitEnv, gitAuth, logger } = deps;
  const L = logger('cd', 'deploy');

  // Relative path inside the repository, with no escape attempts (the resolved path is checked again by inside()).
  const normRel = (p) => {
    const s = String(p || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (s.includes('\0') || s.split('/').includes('..')) throw httpErr(400, 'Path may not contain ".."');
    return s;
  };

  // Lists the tags of one image in a registry (Docker Hub, GHCR, or a private v2 registry).
  // With a credential it logs in; without one it works for public images.
  async function listTags(cred, image) {
    const host = cred ? registryHost(cred.url) : 'docker.io';
    const apiHost = host === 'docker.io' ? 'registry-1.docker.io' : host;
    const repo = host === 'docker.io' && !image.includes('/') ? `library/${image}` : image;
    const url = `https://${apiHost}/v2/${repo}/tags/list?n=1000`;
    const basic = cred ? 'Basic ' + Buffer.from(`${cred.username}:${decrypt(cred.secret_enc)}`).toString('base64') : null;
    const get = (u, auth) => fetch(u, { headers: auth ? { Authorization: auth } : {}, signal: AbortSignal.timeout(15e3) });

    let r = await get(url, basic);
    if (r.status === 401) {
      // Token-based registries: ask the realm for a pull token, using the same credentials.
      const m = /Bearer realm="([^"]+)"(?:,service="([^"]+)")?/i.exec(r.headers.get('www-authenticate') || '');
      if (!m) throw httpErr(401, 'The registry rejected the credentials');
      const tr = await get(`${m[1]}?service=${encodeURIComponent(m[2] || apiHost)}&scope=${encodeURIComponent(`repository:${repo}:pull`)}`, basic);
      if (!tr.ok) throw httpErr(401, 'The registry rejected the credentials');
      const tj = await tr.json();
      r = await get(url, `Bearer ${tj.token || tj.access_token || ''}`);
    }
    if (r.status === 404) throw httpErr(404, `Image ${image} was not found in ${host}`);
    if (r.status === 401 || r.status === 403) throw httpErr(401, 'The registry rejected the credentials');
    if (!r.ok) throw httpErr(502, `The registry answered ${r.status}`);
    const j = await r.json();
    return (j.tags || []).slice().sort();
  }

  const pubDeploy = (d, withLog) => ({
    id: d.id, connectionId: d.connection_id, imageRef: d.image_ref, status: d.status,
    namespace: d.namespace || null, manifestPath: d.manifest_path || null, container: d.container_name || null,
    createdAt: d.created_at, finishedAt: d.finished_at || null, ...(withLog ? { log: d.log || '' } : {}),
  });

  // Runs in the background after the request returns. Writes progress into the deployment's log as it goes.
  async function runDeploy(id, x) {
    const lines = [];
    const token = x.pipeline.auth_type === 'token' && x.pipeline.token_enc ? decrypt(x.pipeline.token_enc) : null;
    const secrets = [token, x.cred && decrypt(x.cred.secret_enc)].filter(Boolean);
    const say = (l) => lines.push(redact(l, secrets));
    const save = (patch = {}) => store.deployments.update(id, { log: lines.join('\n'), ...patch }).catch(() => {});
    let dir = null, status = 'Failed';
    try {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbm-deploy-'));
      const src = path.join(dir, 'src');
      const ctx = x.cluster.context_name;
      say(`=== Deployment #${id}: ${x.ref} → ${x.cluster.name} (context ${ctx}, namespace ${x.namespace}) ===`);
      say(`$ git clone --depth 1 --branch ${x.pipeline.branch} ${x.pipeline.url}`);
      await save();
      const g = await run('git', [...gitAuth(token), 'clone', '--depth', '1', '--branch', x.pipeline.branch, '--', x.pipeline.url, src],
        { env: gitEnv, onLine: say, timeout: 10 * 60e3 });
      if (g.code) throw new Error(`Git clone failed (exit ${g.code})`);

      const manifest = await inside(src, x.relPath);
      await fs.access(manifest).catch(() => { throw new Error(`Manifest not found in the repository: ${x.relPath}`); });
      say(`Manifest: ${x.relPath}`);
      if (x.cred) say(`Note: ${x.cluster.name} must be able to pull ${x.ref}. For a private registry add an imagePullSecret to the workload.`);
      await save();

      await kube.withConfig(decrypt(x.cluster.secret_enc), async (kf) => {
        say(`$ kubectl set image --local -f ${x.relPath} ${x.container}=${x.ref} -o yaml`);
        const patch = await kube.kubectl(['set', 'image', '--local', '-f', manifest, `${x.container}=${x.ref}`, '-o', 'yaml'], kf, 60e3);
        if (patch.code) throw new Error(`Could not set the image in the manifest: ${(patch.stderr || '').trim().split('\n')[0] || `exit ${patch.code}`}`);
        const patched = path.join(dir, 'patched.yaml');
        await fs.writeFile(patched, patch.stdout);
        say(`Image set to ${x.ref} in container "${x.container}"`);

        say(`$ kubectl --context ${ctx} apply -n ${x.namespace} -f patched.yaml`);
        await save();
        const ap = await kube.kubectl(['--context', ctx, 'apply', '-n', x.namespace, '-f', patched], kf, 5 * 60e3);
        [...ap.stdout.split('\n'), ...ap.stderr.split('\n')].filter(Boolean).forEach(say);
        if (ap.code) throw new Error(`kubectl apply failed (exit ${ap.code})`);
      });
      status = 'Success';
      say('=== Deployment finished successfully ===');
    } catch (e) {
      say(`✗ ${e.message}`);
      say('=== Deployment failed ===');
      L.warn('failed', `deployment #${id} ${x.ref}: ${e.message}`);
    } finally {
      await save({ status, finished_at: new Date() });
      if (status === 'Success') L.info('done', `deployment #${id} ${x.ref} applied to ${x.cluster.name}`);
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---------- routes ----------
  // Everything the Deployments form needs, without any secret values.
  app.get('/api/deploy/options', h(async (_, res) => {
    const [pipelines, creds, conns] = await Promise.all([store.pipelines.list(), store.creds.list(), store.conns.list()]);
    res.json({
      pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, image: p.image, tag: p.tag, url: p.url, branch: p.branch, folder: p.folder, context: p.context_dir, registryMode: p.registry_mode || 'none', credentialId: p.credential_id || null })),
      credentials: creds.map((c) => ({ id: c.id, name: c.name, type: c.type, url: c.url, username: c.username })),
      clusters: conns.filter((c) => c.kind === 'kubernetes').map((c) => ({ id: c.id, name: c.name, server: c.server_url, context: c.context_name, status: c.status })),
    });
  }));

  // Image versions from the registry. Optional credential: required for private images.
  app.post('/api/deploy/tags', h(async (req, res) => {
    const b = req.body || {};
    const image = typeof b.image === 'string' ? b.image.trim() : '';
    need(IMAGE_RE.test(image), 'Invalid image name');
    let cred = null;
    if (b.credentialId) { cred = await store.creds.get(+b.credentialId); need(cred, 'Registry credential not found'); }
    res.json({ tags: await listTags(cred, image) });
  }));

  // Starts a deployment and returns its id right away; the log fills in while it runs.
  app.post('/api/deploy/run', h(async (req, res) => {
    const b = req.body || {};
    const pipeline = await store.pipelines.get(+b.pipelineId);
    need(pipeline, 'Choose a CI configuration');
    const cluster = await store.conns.get(+b.connectionId);
    need(cluster && cluster.kind === 'kubernetes', 'Choose a Kubernetes cluster connection');
    let cred = null;
    if (b.credentialId) { cred = await store.creds.get(+b.credentialId); need(cred, 'Registry credential not found'); }
    const tag = typeof b.tag === 'string' ? b.tag.trim() : '';
    need(TAG_RE.test(tag), 'Choose an image version');
    const namespace = String(b.namespace || '').trim() || 'default';
    need(K8S_NAME.test(namespace), 'Namespace must be a valid Kubernetes name (lowercase letters, numbers and -)');
    const container = String(b.container || '').trim();
    need(K8S_NAME.test(container), 'Container name must be a valid Kubernetes name (for example: web)');
    const relPath = path.posix.join(normRel(b.folder || '.'), normRel(b.manifestPath));
    need(normRel(b.manifestPath).length > 0, 'Manifest file path is required');

    const ref = `${cred ? registryHost(cred.url) + '/' : ''}${pipeline.image}:${tag}`;
    const id = await store.deployments.add({
      connection_id: cluster.id, image_ref: ref, status: 'Running', namespace, container_name: container, manifest_path: relPath, log: '',
    });
    L.info('start', `deployment #${id} ${ref} → ${cluster.name} (${namespace}/${relPath})`);
    res.status(202).json({ id });
    runDeploy(id, { pipeline, cluster, cred, ref, tag, namespace, container, relPath }).catch((e) => L.error('crash', e.message));
  }));

  app.get('/api/deployments', h(async (_, res) => res.json((await store.deployments.list()).map((d) => pubDeploy(d, false)))));
  app.get('/api/deployments/:id', h(async (req, res) => {
    const d = await store.deployments.get(+req.params.id);
    if (!d) throw httpErr(404, 'Deployment not found');
    res.json(pubDeploy(d, true));
  }));

  return { listTags, runDeploy };
};
