// CD connections: encrypted storage, validation, SSH host-key verification and real connection tests.
//
// Docker SSH contexts (`docker context create --docker host=ssh://...`) only work with key-based auth
// through ssh-agent / key files. They do NOT support passwords. The test below uses its own SSH client
// (ssh2), so password connections are tested and stored for AgnoBuild's own SSH workflow,
// not for Docker contexts.
const crypto = require('crypto');
const net = require('net');
const { Client, utils } = require('ssh2');
const kube = require('./kube');

const MAX_KEY = 64 * 1024;
const TEST_TIMEOUT_MS = 15e3;
const TOKEN_TTL_MS = 10 * 60e3;

// ---------- validation ----------
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const USER = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/;
function validHost(h) {
  if (typeof h !== 'string') return false;
  if (net.isIPv6(h)) return true;
  if (/^[\d.]+$/.test(h)) return net.isIPv4(h);   // all-numeric: must be a real IPv4 address (rejects 999.1.1.1)
  return HOSTNAME.test(h);
}
const validPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;

// ---------- host keys ----------
const fingerprint = (key) => 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
const keyType = (key) => { try { return key.toString('ascii', 4, 4 + key.readUInt32BE(0)); } catch { return 'unknown'; } };

// ---------- the actual SSH test (pure: no DB access) ----------
// known: fingerprint already trusted for this host:port (or null); trust: fingerprint the user just confirmed (or null)
function sshTest({ host, port, username, authType, secret, passphrase }, known, trust) {
  return new Promise((resolve) => {
    const c = new Client();
    let done = false, hostKey = null, verdict = null;
    const fin = (r) => {
      if (done) return; done = true; clearTimeout(timer);
      try { c.end(); } catch { /* already closed */ }
      resolve({ ...r, hostKey });
    };
    const timer = setTimeout(() => fin({ state: 'timeout', message: `Connection timed out after ${TEST_TIMEOUT_MS / 1000}s. The host did not complete the SSH handshake.` }), TEST_TIMEOUT_MS);

    c.on('ready', () => {
      const trusted = !known;   // verdict was 'accept-new' because the user confirmed it
      c.exec('docker version --format "{{.Server.Version}}"', (err, stream) => {
        if (err) return fin({ state: 'ok', message: 'Connection successful.', newlyTrusted: trusted });
        let out = '', errOut = '';
        const t = setTimeout(() => { try { stream.close(); } catch { /* ignore */ } }, 8000);
        stream.on('data', (d) => { out += d; }).stderr.on('data', (d) => { errOut += d; });
        stream.on('close', (code) => {
          clearTimeout(t);
          const v = out.trim();
          const docker = code === 0 && v ? { dockerVersion: v } : { dockerNote: 'Docker was not reachable for this user on the server (not installed, not running, or no permission).' };
          fin({ state: 'ok', message: code === 0 && v ? `Connection successful. Docker ${v} is available on the server.` : 'Connection successful. SSH works, but Docker was not detected.', newlyTrusted: trusted, ...docker });
        });
      });
    });

    c.on('error', (e) => {
      if (verdict === 'unverified') return fin({ state: 'hostkey_unverified', message: 'This server\'s host key is not trusted yet. Compare the fingerprint below with the one on your server, then choose Trust and continue.' });
      if (verdict === 'changed') return fin({ state: 'hostkey_changed', message: 'Host key verification failed: the server\'s host key does not match the trusted key. This can mean the server was reinstalled, or that someone is intercepting the connection. The connection was not made.' });
      if (e.level === 'client-authentication') return fin({ state: 'auth_failed', message: authType === 'key' ? 'Authentication failed: the server rejected this username or private key.' : 'Authentication failed: the server rejected this username or password.' });
      if (e.level === 'client-timeout' || /timed out/i.test(e.message) || e.code === 'ETIMEDOUT') return fin({ state: 'timeout', message: 'Connection timed out. The host did not answer; check the address, port and firewall.' });
      switch (e.code) {
        case 'ENOTFOUND': case 'EAI_AGAIN': return fin({ state: 'unreachable', message: `Host unreachable: "${host}" could not be resolved.` });
        case 'ECONNREFUSED': return fin({ state: 'unreachable', message: `Host unreachable: connection refused on port ${port}. Is SSH running there?` });
        case 'EHOSTUNREACH': case 'ENETUNREACH': return fin({ state: 'unreachable', message: 'Host unreachable: there is no route to this host.' });
        case 'ECONNRESET': return fin({ state: 'unreachable', message: 'The server closed the connection during the handshake. Check that this port runs an SSH server.' });
        default: break;
      }
      if (/passphrase|privateKey|private key/i.test(e.message)) return fin({ state: 'invalid_key', message: 'The private key could not be used. Check the key and its passphrase.' });
      fin({ state: 'error', message: `SSH error: ${String(e.message).slice(0, 200)}` });
    });

    try {
      c.connect({
        host, port, username, readyTimeout: 10e3, keepaliveInterval: 0,
        ...(authType === 'key' ? { privateKey: secret, passphrase: passphrase || undefined } : { password: secret, tryKeyboard: true }),
        hostVerifier: (key) => {
          hostKey = { type: keyType(key), fingerprint: fingerprint(key) };
          if (known) { if (known === hostKey.fingerprint) return true; verdict = 'changed'; return false; }
          if (trust && trust === hostKey.fingerprint) return true;
          verdict = 'unverified'; return false;
        },
      });
      if (authType === 'password') c.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => secret)));
    } catch (e) { fin({ state: 'invalid_key', message: 'The private key could not be used. Check the key and its passphrase.' }); }
  });
}

const STATUS = { ok: 'Connected', auth_failed: 'Authentication Failed' };   // everything else = Disconnected
const statusOf = (state) => STATUS[state] || 'Disconnected';

module.exports = function registerConnections(app, { store, encrypt, decrypt, h, need, httpErr }) {
  const log = require('./logger')('cd', 'connections');
  const { NOW } = store;
  // ----- one-time tokens: the server only saves a connection whose exact settings just passed a real test -----
  const tokens = new Map();
  const sig = (o) => crypto.createHash('sha256').update(JSON.stringify([o.host.toLowerCase(), o.port, o.username, o.authType,
    crypto.createHash('sha256').update(o.secret).digest('hex'), crypto.createHash('sha256').update(o.passphrase || '').digest('hex')])).digest('hex');
  const issue = (s) => { const t = crypto.randomBytes(24).toString('hex'); tokens.set(t, { s, exp: Date.now() + TOKEN_TTL_MS }); return t; };
  const redeem = (t, s) => { const e = tokens.get(t); tokens.delete(t); return !!e && e.exp > Date.now() && e.s === s; };
  // Kubernetes: a token is bound to the exact kubeconfig contents and the context that were tested
  const kubeSig = (text, ctx) => crypto.createHash('sha256').update(JSON.stringify(['kube', crypto.createHash('sha256').update(text).digest('hex'), ctx])).digest('hex');
  setInterval(() => { const n = Date.now(); for (const [k, v] of tokens) if (v.exp < n) tokens.delete(k); }, 60e3).unref();

  // simple limiter so the endpoint cannot be used to port-scan quickly: 20 tests per minute
  const hits = [];
  
  const limit = () => { const n = Date.now(); while (hits.length && hits[0] < n - 60e3) hits.shift(); need(hits.length < 20, 'Too many connection tests. Wait a minute and try again.'); hits.push(n); };

  // ----- shape returned to the frontend: never includes secrets -----
  const pub = (r, hk) => ({
    id: r.id, name: r.name, host: r.host, port: r.port, username: r.username, authType: r.auth_type,
    kind: r.kind || 'ssh', contextName: r.context_name || null, serverUrl: r.server_url || null,
    keyFilename: r.key_filename || null, hasPassphrase: !!r.passphrase_enc,
    status: r.status, statusDetail: r.status_detail || null, lastTested: r.last_tested, createdAt: r.created_at,
    hostKey: hk || null,
  });
  const hk = (k) => (k ? { type: k.key_type, fingerprint: k.fingerprint, trustedAt: k.trusted_at } : null);
  const hostKeyOf = async (host, port) => hk(await store.hosts.get(host.toLowerCase(), port));

  // ----- input checks -----
  function checkTarget(b) {
    need(typeof b.host === 'string' && validHost(b.host.trim()), 'Enter a valid IPv4/IPv6 address or hostname.');
    const port = b.port === '' || b.port == null ? 22 : Number(b.port);
    need(validPort(port), 'SSH port must be a whole number from 1 to 65535.');
    need(typeof b.username === 'string' && USER.test(b.username.trim()), 'Username may use letters, numbers and . _ @ - only (max 64).');
    need(['key', 'password'].includes(b.authType), 'Choose an authentication type.');
    return { host: b.host.trim(), port, username: b.username.trim(), authType: b.authType };
  }
  function checkSecret(authType, secret, passphrase) {
    need(typeof secret === 'string' && secret.length > 0, authType === 'key' ? 'Upload a private key.' : 'Password / access token is required.');
    if (authType === 'password') { need(secret.length <= 1024, 'Password is too long.'); return { secret, passphrase: null }; }
    need(secret.length <= MAX_KEY, 'Private key is too large (max 64 KB).');
    need(!/BEGIN (PUBLIC KEY|CERTIFICATE)|^ssh-(rsa|ed25519)|^ecdsa-/m.test(secret), 'This looks like a public key. Upload the private key.');
    need(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(secret), 'Not a recognised private key. Expected a PEM or OpenSSH file starting with -----BEGIN … PRIVATE KEY-----.');
    const key = secret.replace(/\r\n/g, '\n').trim() + '\n';
    const parsed = utils.parseKey(key, passphrase || undefined);
    if (parsed instanceof Error) {
      const m = parsed.message;
      need(false, /no passphrase|encrypted/i.test(m) && !passphrase ? 'This key is encrypted. Enter its passphrase.'
        : /passphrase|decrypt/i.test(m) ? 'Wrong passphrase for this private key.' : 'The private key could not be read. Check that the file is complete and not a public key.');
    }
    const k = Array.isArray(parsed) ? parsed[0] : parsed;
    need(k && k.isPrivateKey && k.isPrivateKey(), 'The file does not contain a private key.');
    return { secret: key, passphrase: passphrase || null };
  }
  const nameOk = (n) => { need(typeof n === 'string' && n.trim().length >= 1 && n.trim().length <= 120, 'Connection name is required (max 120 characters).'); return n.trim(); };

  // Resolve a request body to complete credentials, filling in stored secrets when editing and the secret was left blank.
  async function resolve(b, existing) {
    const t = checkTarget(b);
    let secret = b.secret, passphrase = b.passphrase;
    if (!secret && existing && existing.auth_type === t.authType) {
      secret = decrypt(existing.secret_enc);
      if (passphrase == null && existing.passphrase_enc) passphrase = decrypt(existing.passphrase_enc);
    }
    return { ...t, ...checkSecret(t.authType, secret, passphrase) };
  }
  const load = async (id) => { const r = await store.conns.get(+id); if (!r) throw httpErr(404, 'Connection not found'); return r; };
  const stored = (r) => ({ host: r.host, port: r.port, username: r.username, authType: r.auth_type, secret: decrypt(r.secret_enc), passphrase: r.passphrase_enc ? decrypt(r.passphrase_enc) : null });

  // ----- Kubernetes helpers -----
  // Resolves an uploaded (or stored) kubeconfig plus the chosen context to the values we keep.
  async function kubeResolve(b, existing) {
    const text = typeof b.kubeconfig === 'string' && b.kubeconfig ? b.kubeconfig : (existing ? decrypt(existing.secret_enc) : '');
    const info = await kube.inspect(text);   // validates size, format and login plugins
    const want = (typeof b.context === 'string' && b.context) || (existing && existing.context_name) || info.current || (info.contexts[0] && info.contexts[0].name);
    const c = info.contexts.find((x) => x.name === want);
    need(!!c, 'Choose a context that exists in this kubeconfig.');
    let host = '', port = 443;
    try { const u = new URL(c.server); host = u.hostname.replace(/^\[|\]$/g, ''); port = +u.port || (u.protocol === 'http:' ? 80 : 443); }
    catch { need(false, 'The selected context has no valid API server URL.'); }
    return { text, context: c.name, server: c.server, host, port };
  }
  const kubeRow = (name, k, b, extra) => ({
    kind: 'kubernetes', name, host: k.host, port: k.port, username: k.context, auth_type: 'kubeconfig',
    secret_enc: encrypt(k.text), passphrase_enc: null, key_filename: safeFile(b.kubeFilename),
    context_name: k.context, server_url: k.server, ...extra,
  });
  async function kubeRun(r) {
    limit();
    const t0 = Date.now();
    const res = await kube.test(decrypt(r.secret_enc), r.context_name);
    log[res.state === 'ok' ? 'info' : 'warn']('test', `kubernetes ${r.name} (${r.context_name}) ${res.state} in ${Date.now() - t0}ms`);
    return res;
  }
  async function createKube(b) {
    const name = nameOk(b.name), k = await kubeResolve(b, null);
    need(typeof b.testToken === 'string' && redeem(b.testToken, kubeSig(k.text, k.context)), 'Test this connection successfully before saving it. The test result expires after 10 minutes or when settings change.');
    need(!(await store.conns.byName(name)), 'A connection with this name already exists.');
    const id = await store.conns.add(kubeRow(name, k, b, { status: 'Connected', status_detail: 'Connection successful.', last_tested: NOW }));
    log.info('create', `saved kubernetes \"${name}\" (context ${k.context}, ${k.server})`);
    return pub(await load(id), null);
  }
  async function updateKube(b, cur) {
    const name = nameOk(b.name), k = await kubeResolve(b, cur);
    const fileChanged = typeof b.kubeconfig === 'string' && !!b.kubeconfig;
    const changed = fileChanged || k.context !== cur.context_name;
    if (changed) need(typeof b.testToken === 'string' && redeem(b.testToken, kubeSig(k.text, k.context)), 'These settings changed. Test the connection successfully before saving.');
    need(!(await store.conns.byName(name, cur.id)), 'A connection with this name already exists.');
    await store.conns.update(cur.id, {
      ...kubeRow(name, k, b, {}),
      key_filename: fileChanged ? safeFile(b.kubeFilename) : cur.key_filename,
      ...(changed ? { status: 'Connected', status_detail: 'Connection successful.', last_tested: NOW } : {}),
    });
    log.info('update', `updated kubernetes \"${name}\"`);
    return pub(await load(cur.id), null);
  }

  // Runs the test against the stored trusted key; records a newly confirmed key only after a successful login.
  async function runTest(o, trust) {
    limit();
    const k = await hostKeyOf(o.host, o.port);
    const t0 = Date.now();
    const r = await sshTest(o, k && k.fingerprint, trust);
    if (r.state === 'ok' && r.newlyTrusted && r.hostKey) {
      await store.hosts.put(o.host.toLowerCase(), o.port, r.hostKey.type, r.hostKey.fingerprint);
      log.info('hostkey', `trusted ${o.host}:${o.port} ${r.hostKey.fingerprint}`);
    }
    if (r.state === 'hostkey_changed') log.warn('hostkey', `changed key for ${o.host}:${o.port}, connection refused`);
    log[r.state === 'ok' ? 'info' : 'warn']('test', `${o.username}@${o.host}:${o.port} ${r.state} in ${Date.now() - t0}ms`);
    if (r.state === 'hostkey_changed' && k) r.trustedFingerprint = k.fingerprint;
    delete r.newlyTrusted;
    return r;
  }
  const record = (id, r) => store.conns.update(id, { status: statusOf(r.state), status_detail: String(r.message).slice(0, 250), last_tested: NOW });
  const safeName = (b) => String(b.keyFilename || 'private-key').replace(/[^\w. -]/g, '').slice(0, 255);
  const safeFile = (n) => String(n || 'kubeconfig').replace(/[^\w. -]/g, '').slice(0, 255) || 'kubeconfig';

  // ---------- routes ----------
  app.get('/api/connections', h(async (_, res) => {
    const rows = await store.conns.list();
    const m = new Map((await store.hosts.all()).map((k) => [`${k.host}:${k.port}`, hk(k)]));
    res.json(rows.map((r) => pub(r, m.get(`${r.host.toLowerCase()}:${r.port}`))));
  }));

  // Kubernetes: list the contexts of an uploaded kubeconfig (nothing is saved).
  app.post('/api/connections/kube/inspect', h(async (req, res) => res.json(await kube.inspect(req.body?.kubeconfig))));
  // Test one context of a kubeconfig before saving. On success returns a one-time testToken.
  app.post('/api/connections/kube/test', h(async (req, res) => {
    limit();
    const b = req.body || {};
    const existing = b.id ? await load(b.id) : null;
    const k = await kubeResolve(b, existing);
    const r = await kube.test(k.text, k.context);
    if (existing) await record(existing.id, r);
    res.json({ ...r, server: k.server, context: k.context, ...(r.state === 'ok' ? { testToken: issue(kubeSig(k.text, k.context)) } : {}) });
  }));

  // Test settings that are not saved yet (or an edit in progress). On success returns a one-time testToken.
  app.post('/api/connections/test', h(async (req, res) => {
    const b = req.body || {};
    const existing = b.id ? await load(b.id) : null;
    const o = await resolve(b, existing);
    need(!b.trustFingerprint || /^SHA256:[A-Za-z0-9+/]{43}$/.test(b.trustFingerprint), 'Invalid fingerprint.');
    const r = await runTest(o, b.trustFingerprint || null);
    if (existing) await record(existing.id, r);
    res.json({ ...r, ...(r.state === 'ok' ? { testToken: issue(sig(o)) } : {}) });
  }));

  app.post('/api/connections', h(async (req, res) => {
    const b = req.body || {};
    if (b.kind === 'kubernetes') return res.status(201).json(await createKube(b));
    const name = nameOk(b.name), o = await resolve(b, null);
    need(typeof b.testToken === 'string' && redeem(b.testToken, sig(o)), 'Test this connection successfully before saving it. The test result expires after 10 minutes or when settings change.');
    need(!(await store.conns.byName(name)), 'A connection with this name already exists.');
    const id = await store.conns.add({
      name, host: o.host, port: o.port, username: o.username, auth_type: o.authType, secret_enc: encrypt(o.secret),
      passphrase_enc: o.passphrase ? encrypt(o.passphrase) : null, key_filename: o.authType === 'key' ? safeName(b) : null,
      status: 'Connected', status_detail: 'Connection successful.', last_tested: NOW,
    });
    log.info('create', `saved "${name}" (${o.username}@${o.host}:${o.port})`);
    res.status(201).json(pub(await load(id), await hostKeyOf(o.host, o.port)));
  }));

  app.get('/api/connections/:id', h(async (req, res) => { const r = await load(req.params.id); res.json(pub(r, await hostKeyOf(r.host, r.port))); }));
  app.get('/api/connections/:id/status', h(async (req, res) => {
    let r = await load(req.params.id);
    if (req.query.refresh === '1') { const t = r.kind === 'kubernetes' ? await kubeRun(r) : await runTest(stored(r), null); await record(r.id, t); r = await load(r.id); }
    res.json({ id: r.id, status: r.status, statusDetail: r.status_detail, lastTested: r.last_tested });
  }));

  app.post('/api/connections/:id/test', h(async (req, res) => {
    const r = await load(req.params.id);
    need(!req.body?.trustFingerprint || /^SHA256:[A-Za-z0-9+/]{43}$/.test(req.body.trustFingerprint), 'Invalid fingerprint.');
    if (r.kind === 'kubernetes') { const kt = await kubeRun(r); await record(r.id, kt); return res.json(kt); }
    const t = await runTest(stored(r), req.body?.trustFingerprint || null);
    await record(r.id, t);
    res.json(t);
  }));

  app.put('/api/connections/:id', h(async (req, res) => {
    const b = req.body || {}, cur = await load(req.params.id);
    if (cur.kind === 'kubernetes') return res.json(await updateKube(b, cur));
    const name = nameOk(b.name);
    const o = await resolve({ ...b, host: b.host ?? cur.host, port: b.port ?? cur.port, username: b.username ?? cur.username, authType: b.authType ?? cur.auth_type }, cur);
    const changed = o.host.toLowerCase() !== cur.host.toLowerCase() || o.port !== cur.port || o.username !== cur.username || o.authType !== cur.auth_type
      || !!b.secret || (b.passphrase != null && o.authType === 'key');
    if (changed) need(typeof b.testToken === 'string' && redeem(b.testToken, sig(o)), 'These settings changed. Test the connection successfully before saving.');
    need(!(await store.conns.byName(name, cur.id)), 'A connection with this name already exists.');
    await store.conns.update(cur.id, {
      name, host: o.host, port: o.port, username: o.username, auth_type: o.authType, secret_enc: encrypt(o.secret),
      passphrase_enc: o.passphrase ? encrypt(o.passphrase) : null,
      key_filename: o.authType === 'key' ? (b.secret ? safeName(b) : cur.key_filename) : null,
      ...(changed ? { status: 'Connected', status_detail: 'Connection successful.', last_tested: NOW } : {}),
    });
    log.info('update', `updated "${name}"`);
    const r = await load(cur.id); res.json(pub(r, await hostKeyOf(r.host, r.port)));
  }));

  app.delete('/api/connections/:id', h(async (req, res) => { const r = await load(req.params.id); await store.conns.remove(r.id); log.info('delete', `removed "${r.name}"`); res.json({ ok: true }); }));

  // Explicit user action: forget the trusted host key (e.g. the server was legitimately reinstalled). Never automatic.
  app.delete('/api/connections/:id/host-key', h(async (req, res) => {
    const r = await load(req.params.id);
    await store.hosts.remove(r.host.toLowerCase(), r.port);
    await store.conns.update(r.id, { status: 'Not Tested', status_detail: 'Host key removed. Test again to verify and trust the new key.' });
    log.info('hostkey', `forgot key for ${r.host}:${r.port}`);
    res.json({ ok: true });
  }));

  // ---------- data for the global dashboard (real counts only) ----------
  app.get('/api/cd/summary', h(async (_, res) => res.json(await store.cd.summary())));
  app.get('/api/activity', h(async (_, res) => res.json(await store.activity())));
};

module.exports.validHost = validHost;
module.exports.validPort = validPort;
module.exports.fingerprint = fingerprint;
