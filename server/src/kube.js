// Kubernetes connections. A kubeconfig is stored encrypted and used through the `kubectl` CLI.
// Every call writes a private temporary copy of the file (mode 0600, own directory) and deletes it afterwards,
// so the stored secret never sits on disk for longer than one command.
// Exec and auth-provider plugins are refused: they would make the server run arbitrary commands from an uploaded file.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const MAX_KUBECONFIG = 512 * 1024;
const bad = (message) => Object.assign(new Error(message), { status: 400 });

async function withConfig(text, fn) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'agno-kube-'));
  const file = path.join(dir, 'config');
  try {
    await fs.promises.writeFile(file, text, { mode: 0o600 });
    return await fn(file);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

// Runs kubectl with only the environment it needs; the kubeconfig is passed explicitly.
function kubectl(args, file, timeout = 30e3) {
  return new Promise((resolve) => {
    execFile('kubectl', ['--kubeconfig', file, ...args], {
      env: { PATH: process.env.PATH, HOME: os.tmpdir(), KUBECONFIG: file },
      timeout, maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') return resolve({ code: 127, stdout: '', stderr: 'kubectl is not installed on the server' });
      if (err && err.killed) return resolve({ code: 124, stdout: '', stderr: 'timed out' });
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// Reads a kubeconfig and returns its contexts (name and API server URL) without exposing credentials.
async function inspect(text) {
  if (typeof text !== 'string' || !text.trim()) throw bad('Upload a kubeconfig file.');
  if (text.length > MAX_KUBECONFIG) throw bad('Kubeconfig file is too large (max 512 KB).');
  return withConfig(text, async (file) => {
    const r = await kubectl(['config', 'view', '--raw', '-o', 'json'], file);
    if (r.code !== 0) throw bad('This file is not a valid kubeconfig. Upload the file you use with kubectl.');
    let cfg;
    try { cfg = JSON.parse(r.stdout); } catch { throw bad('This file is not a valid kubeconfig.'); }
    const users = cfg.users || [];
    if (users.some((u) => u.user && (u.user.exec || u.user['auth-provider']))) {
      throw bad('This kubeconfig uses an exec or auth-provider login plugin. Those run commands on the server, so they are not supported. Use a service-account token or a client certificate instead.');
    }
    const serverOf = Object.fromEntries((cfg.clusters || []).map((c) => [c.name, (c.cluster && c.cluster.server) || '']));
    const contexts = (cfg.contexts || []).map((c) => ({
      name: c.name, cluster: (c.context && c.context.cluster) || '', server: serverOf[(c.context && c.context.cluster) || ''] || '',
    }));
    if (!contexts.length) throw bad('The kubeconfig has no contexts.');
    return { contexts, current: cfg['current-context'] || '' };
  });
}

// Checks that the API server answers and the credentials are accepted for one context.
async function test(text, context) {
  return withConfig(text, async (file) => {
    const r = await kubectl(['--context', context, 'get', '--raw', '/version', '--request-timeout=15s'], file, 25e3);
    if (r.code === 0) {
      let v = '';
      try { v = JSON.parse(r.stdout).gitVersion || ''; } catch { /* keep empty */ }
      return { state: 'ok', message: `Connection successful. Kubernetes ${v || '(version unknown)'} is reachable.`, serverVersion: v };
    }
    const e = (r.stderr || '').split('\n').find((l) => l.trim()) || 'Unknown error';
    const msg = e.slice(0, 250);
    if (r.code === 127) return { state: 'error', message: msg };
    if (r.code === 124 || /i\/o timeout|timed out|Client\.Timeout/i.test(e)) return { state: 'timeout', message: 'Connection timed out. The API server did not answer; check the address and firewall.' };
    if (/Unauthorized|forbidden|401|403/i.test(e)) return { state: 'auth_failed', message: 'Authentication failed: the cluster rejected the credentials in this kubeconfig.' };
    if (/connection refused|no such host|no route to host|dial tcp|network is unreachable/i.test(e)) return { state: 'unreachable', message: `API server unreachable: ${msg}` };
    if (/x509|certificate|tls/i.test(e)) return { state: 'error', message: `TLS error: the server does not trust the cluster certificate. ${msg}` };
    if (/does not exist/i.test(e)) return { state: 'error', message: `The context "${context}" is not in this kubeconfig.` };
    return { state: 'error', message: msg };
  });
}

module.exports = { inspect, test, kubectl, withConfig, MAX_KUBECONFIG };
