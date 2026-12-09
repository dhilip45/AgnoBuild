import React, { useRef, useState } from 'react';
import { api, useApi, fmtDate } from './api.js';
import { I, card, inp, bp, bs, ib, cn, Badge, Td, Table, Section, Modal, ConfirmDialog, Empty, Progress, Spinner, ErrBox, Select, ConnectViz, Dots } from './ui.jsx';

const AUTH = { key: 'SSH Private Key', password: 'Username / Password', kubeconfig: 'Kubeconfig file' };
const AUTH_SHORT = { key: 'SSH key', password: 'Password', kubeconfig: 'Kubeconfig' };
const ago = (s) => { if (!s) return 'Never'; const m = Math.round((Date.now() - new Date(s).getTime()) / 60000); return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const MAX_KEY = 64 * 1024, MAX_KUBE = 512 * 1024;
const blank = { kind: 'ssh', name: '', host: '', port: '22', user: '', type: 'key', secret: '', pass: '', key: null, kube: null, context: '' };

// ---- validation (mirrors the server, which re-checks everything) ----
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const v4 = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) && h.split('.').every((o) => +o <= 255 && String(+o) === o);
const v6 = (h) => /^[0-9a-f:]+$/i.test(h) && h.includes(':') && h.split(':').length <= 8 && (h.match(/::/g) || []).length <= 1;
const validHost = (h) => (/^[\d.]+$/.test(h) ? v4(h) : v6(h) || HOSTNAME.test(h));
const validPort = (p) => /^\d{1,5}$/.test(p) && +p >= 1 && +p <= 65535;

// ---- test outcomes ----
const RES = {
  ok: ['Connection successful', 'ok', 'healthy'],
  auth_failed: ['Authentication failed', 'fail', 'critical'],
  unreachable: ['Host unreachable', 'fail', 'critical'],
  timeout: ['Connection timeout', 'fail', 'critical'],
  hostkey_changed: ['Host key verification failed', 'shieldx', 'critical'],
  hostkey_unverified: ['Host key not verified yet', 'shield', 'warning'],
  invalid_key: ['Private key problem', 'fail', 'critical'],
  error: ['Connection error', 'fail', 'critical'],
};
const TONE = { healthy: 'border-healthy/30 bg-healthy/10 text-healthy', critical: 'border-critical/30 bg-critical/10 text-critical', warning: 'border-warning/30 bg-warning/10 text-warning', info: 'border-info/30 bg-info/10 text-info' };

const F = ({ id, label, err, hint, children }) => (
  <div>
    <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">{label}</label>
    {children}
    {err ? <p id={id + '-e'} role="alert" className="mt-1 text-xs text-critical">{err}</p> : hint && <p id={id + '-h'} className="mt-1 text-xs text-muted-foreground">{hint}</p>}
  </div>
);
const Secret = ({ id, value, onChange, invalid, autoComplete = 'new-password', placeholder }) => {
  const [show, setShow] = useState(false);
  return <div className="relative">
    <input id={id} type={show ? 'text' : 'password'} className={inp + ' pr-10'} value={value} onChange={onChange} autoComplete={autoComplete} spellCheck={false} placeholder={placeholder} aria-invalid={invalid || undefined} aria-describedby={invalid ? id + '-e' : undefined} />
    <button type="button" className={ib + ' absolute right-1 top-1/2 -translate-y-1/2'} onClick={() => setShow(!show)} aria-label={show ? 'Hide value' : 'Show value'} aria-pressed={show}><I n={show ? 'eyeoff' : 'eye'} s={16} /></button>
  </div>;
};
const fp = (k) => <code className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{k}</code>;

function TestResult({ t, onTrust, target }) {
  if (!t) return null;
  if (t.s === 'testing') return <div className={cn('rounded-lg border px-4 py-3.5', TONE.info)}><ConnectViz state="connecting" target={target} /></div>;
  const [title, , tone] = RES[t.state] || RES.error;
  const viz = t.state === 'ok' ? 'ok' : t.state === 'hostkey_unverified' ? 'warn' : 'fail';
  return <div className={cn('animate-drop rounded-lg border px-4 py-3.5 text-sm', TONE[tone])}>
    <ConnectViz state={viz} target={target} title={title} detail={t.message} />
    {t.dockerNote && <p className="mt-1 text-xs text-foreground/70">{t.dockerNote}</p>}
    {t.hostKey && <div className="mt-2 space-y-1 text-xs text-foreground/80">
      <div>Server host key ({t.hostKey.type}): {fp(t.hostKey.fingerprint)}</div>
      {t.state === 'hostkey_changed' && t.trustedFingerprint && <div>Previously trusted: {fp(t.trustedFingerprint)}</div>}
    </div>}
    {t.state === 'hostkey_unverified' && onTrust && <button type="button" className={bs + ' mt-3'} onClick={() => onTrust(t.hostKey.fingerprint)}><I n="shield" />Trust this host key and continue</button>}
    {t.state === 'hostkey_changed' && <p className="mt-2 text-xs text-foreground/70">Changed keys are never trusted automatically. If you know the server was reinstalled, open the connection's details and forget the old host key.</p>}
  </div>;
}

const Connecting = () => <span className="inline-flex items-center gap-1.5 rounded-md border border-info/30 bg-info/10 px-2 py-0.5 text-xs font-medium text-info"><Spinner s={12} />Connecting<Dots /></span>;

export default function Connections({ toast }) {
  const list = useApi('/connections');
  const [f, setF] = useState(blank), [err, setErr] = useState({}), [test, setTest] = useState(null), [token, setToken] = useState(null);
  const [editing, setEditing] = useState(null), [saving, setSaving] = useState(false), [formOpen, setFormOpen] = useState(false);
  const [read, setRead] = useState(null), [drag, setDrag] = useState(false);
  const [kubeInfo, setKubeInfo] = useState(null), [kubeBusy, setKubeBusy] = useState(false), [kubeDrag, setKubeDrag] = useState(false);
  const [q, setQ] = useState(''), [flt, setFlt] = useState('');
  const [busy, setBusy] = useState({}), [del, setDel] = useState(null), [view, setView] = useState(null), [trust, setTrust] = useState(null), [forget, setForget] = useState(null);
  const fileRef = useRef(), kubeRef = useRef();
  const conns = list.data || [];
  const orig = editing;
  const isKube = f.kind === 'kubernetes';

  const invalidate = () => { setTest(null); setToken(null); };
  const set = (k, v) => { setF((o) => ({ ...o, [k]: v })); setErr((o) => ({ ...o, [k]: undefined, form: undefined })); invalidate(); };
  const clearFiles = () => { if (fileRef.current) fileRef.current.value = ''; if (kubeRef.current) kubeRef.current.value = ''; };
  const reset = () => { setF(blank); setErr({}); invalidate(); setEditing(null); setRead(null); setKubeInfo(null); setKubeBusy(false); clearFiles(); setFormOpen(false); };
  const openCreate = () => { reset(); setFormOpen(true); };
  const changeKind = (k) => { setF((o) => ({ ...blank, kind: k, name: o.name })); setErr({}); invalidate(); setKubeInfo(null); clearFiles(); };
  const changeType = (t) => { setF((o) => ({ ...blank, name: o.name, host: o.host, port: o.port, user: o.user, type: t })); setErr({}); invalidate(); setRead(null); if (fileRef.current) fileRef.current.value = ''; };

  // ---- SSH private key: drag-and-drop or file picker. Read in the browser, format-checked, kept in memory only. ----
  const takeFile = (file) => {
    if (!file) return;
    invalidate();
    const bad = (m) => { setRead(null); setF((o) => ({ ...o, key: null })); setErr((o) => ({ ...o, key: m })); };
    if (file.size > MAX_KEY) return bad('File is too large for a private key (max 64 KB).');
    setErr((o) => ({ ...o, key: undefined })); setRead(0);
    const r = new FileReader();
    r.onprogress = (e) => e.lengthComputable && setRead(Math.round((e.loaded / e.total) * 100));
    r.onerror = () => bad('The file could not be read.');
    r.onload = () => {
      const text = String(r.result);
      if (/BEGIN (PUBLIC KEY|CERTIFICATE)|^ssh-(rsa|ed25519)|^ecdsa-/m.test(text)) return bad('This looks like a public key. Upload the private key.');
      if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text)) return bad('Not a recognised private key. Expected a PEM or OpenSSH file starting with -----BEGIN … PRIVATE KEY-----.');
      setRead(100); setTimeout(() => setRead(null), 350);
      setF((o) => ({ ...o, key: { name: file.name, size: file.size, text, encrypted: /ENCRYPTED/.test(text) } }));
    };
    r.readAsText(file);
  };
  const removeKey = () => { setF((o) => ({ ...o, key: null, pass: '' })); invalidate(); setRead(null); if (fileRef.current) fileRef.current.value = ''; };
  const onDrop = (e) => { e.preventDefault(); setDrag(false); takeFile(e.dataTransfer.files[0]); };

  // ---- Kubernetes kubeconfig: read in the browser, then the server lists its contexts (nothing is saved yet) ----
  const takeKube = async (file) => {
    if (!file) return;
    invalidate(); setKubeInfo(null);
    const bad = (m) => { setF((o) => ({ ...o, kube: null, context: '' })); setErr((o) => ({ ...o, kube: m })); };
    if (file.size > MAX_KUBE) return bad('Kubeconfig file is too large (max 512 KB).');
    setErr((o) => ({ ...o, kube: undefined }));
    setKubeBusy(true);
    try {
      const text = await file.text();
      if (!/clusters\s*:|"clusters"/.test(text) || !/contexts\s*:|"contexts"/.test(text)) return bad('This does not look like a kubeconfig. It needs clusters and contexts.');
      const info = await api('/connections/kube/inspect', { method: 'POST', body: { kubeconfig: text } });
      setF((o) => ({ ...o, kube: { name: file.name, size: file.size, text }, context: info.current || (info.contexts[0] && info.contexts[0].name) || '' }));
      setKubeInfo(info);
    } catch (e) { bad(e.message); }
    finally { setKubeBusy(false); }
  };
  const removeKube = () => { setF((o) => ({ ...o, kube: null, context: orig?.contextName || '' })); setKubeInfo(orig ? { contexts: [{ name: orig.contextName, server: orig.serverUrl }], current: orig.contextName } : null); invalidate(); clearFiles(); };
  const onKubeDrop = (e) => { e.preventDefault(); setKubeDrag(false); takeKube(e.dataTransfer.files[0]); };
  const selectedCtx = (kubeInfo?.contexts || []).find((c) => c.name === f.context);

  // ---- what changed relative to the connection being edited ----
  const keepStored = !!orig && !isKube && orig.authType === f.type && !(f.type === 'key' ? f.key : f.secret);
  const kubeChanged = isKube && (!!f.kube || (!!orig && f.context !== orig.contextName));
  const targetChanged = isKube
    ? (!orig || kubeChanged)
    : (!orig || f.host.trim().toLowerCase() !== orig.host.toLowerCase() || +f.port !== orig.port || f.user.trim() !== orig.username || f.type !== orig.authType || !!f.key || !!f.secret || !!f.pass);

  const validate = () => {
    const e = {}, name = f.name.trim();
    if (!name) e.name = 'Connection name is required.';
    else if (name.length > 120) e.name = 'Use at most 120 characters.';
    else if (conns.some((c) => c.name.toLowerCase() === name.toLowerCase() && (!orig || c.id !== orig.id))) e.name = 'A connection with this name already exists.';
    if (isKube) {
      if (!f.kube && !orig) e.kube = 'Upload a kubeconfig file.';
      if (!f.context) e.context = 'Choose the context to use.';
    } else {
      if (!f.host.trim()) e.host = 'Server IP address or hostname is required.';
      else if (!validHost(f.host.trim())) e.host = 'Enter a valid IPv4/IPv6 address or hostname (e.g. 192.168.1.100 or server.example.com).';
      if (!validPort(String(f.port).trim())) e.port = 'Port must be a whole number from 1 to 65535.';
      if (!f.user.trim()) e.user = 'Username is required.';
      else if (!/^[\w][\w.@-]{0,63}$/.test(f.user.trim())) e.user = 'Use letters, numbers and . _ @ - only.';
      if (f.type === 'key') {
        if (!f.key && !keepStored) e.key = err.key || 'Upload a private key file.';
        else if (f.key?.encrypted && !f.pass) e.pass = 'This key is encrypted. Enter its passphrase.';
      } else if (!f.secret && !keepStored) e.secret = 'Password or access token is required.';
    }
    setErr(e); return !Object.keys(e).length;
  };

  const sshPayload = (extra = {}) => ({
    id: orig?.id, name: f.name.trim(), host: f.host.trim(), port: +f.port, username: f.user.trim(), authType: f.type,
    secret: f.type === 'key' ? f.key?.text : f.secret || undefined,
    passphrase: f.type === 'key' ? (f.key ? f.pass : f.pass || undefined) : undefined,
    keyFilename: f.key?.name, ...extra,
  });
  const kubePayload = (extra = {}) => ({
    kind: 'kubernetes', id: orig?.id, name: f.name.trim(), context: f.context,
    kubeconfig: f.kube?.text, kubeFilename: f.kube?.name, ...extra,   // no kubeconfig sent when editing without a new file: the server keeps the stored one
  });
  const payload = (extra) => (isKube ? kubePayload(extra) : sshPayload(extra));

  // Server-side validation errors (HTTP 400) are shown on the field they belong to.
  const showApiError = (msg) => {
    if (/passphrase/i.test(msg)) setErr((o) => ({ ...o, pass: msg }));
    else if (/context/i.test(msg) && isKube) setErr((o) => ({ ...o, context: msg }));
    else if (/kubeconfig|kubectl/i.test(msg) && isKube) setErr((o) => ({ ...o, kube: msg }));
    else if (/key/i.test(msg) && f.type === 'key' && !isKube) setErr((o) => ({ ...o, key: msg }));
    else setErr((o) => ({ ...o, form: msg }));
    setTest(null);
  };

  const runTest = async (trustFingerprint) => {
    if (!validate()) return;
    setTest({ s: 'testing' }); setToken(null);
    try {
      const r = isKube
        ? await api('/connections/kube/test', { method: 'POST', body: kubePayload() })
        : await api('/connections/test', { method: 'POST', body: sshPayload(trustFingerprint ? { trustFingerprint } : {}) });
      setTest(r); setToken(r.testToken || null);
      if (r.state === 'ok') toast.success(r.serverVersion ? `Kubernetes ${r.serverVersion} is reachable.` : r.dockerVersion ? `Docker ${r.dockerVersion} is available on the server.` : r.message, { title: 'Connected', duration: 3000 });
      if (orig) list.reload();
    } catch (e) { showApiError(e.message); }
  };

  const save = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const body = payload({ testToken: token });
      await api(orig ? `/connections/${orig.id}` : '/connections', { method: orig ? 'PUT' : 'POST', body });
      const label = isKube ? `${f.context} context on the cluster` : `${f.user.trim()}@${f.host.trim()}:${f.port}`;
      toast.success(`${label} is ready for deployments.`, { title: orig ? `\u201c${f.name.trim()}\u201d updated` : `\u201c${f.name.trim()}\u201d saved` });
      reset(); list.reload();
    } catch (e) { setTest(null); setToken(null); showApiError(e.message); toast.error(e.message, { title: 'Could not save connection' }); }
    finally { setSaving(false); }
  };

  const startEdit = (c) => {
    setView(null); setEditing(c); setErr({}); invalidate(); setRead(null); clearFiles();
    if (c.kind === 'kubernetes') {
      setF({ ...blank, kind: 'kubernetes', name: c.name, context: c.contextName || '' });
      setKubeInfo({ contexts: [{ name: c.contextName, server: c.serverUrl }], current: c.contextName });
    } else {
      setF({ ...blank, kind: 'ssh', name: c.name, host: c.host, port: String(c.port), user: c.username, type: c.authType, secret: '', pass: '', key: null });
      setKubeInfo(null);
    }
    setFormOpen(true);
  };

  // ---- saved connections ----
  const testSaved = async (c, trustFingerprint) => {
    setBusy((b) => ({ ...b, [c.id]: true }));
    const target = c.kind === 'kubernetes' ? `${c.contextName} · ${c.serverUrl}` : `${c.username}@${c.host}:${c.port}`;
    const id = toast.loading(target, { title: `Connecting to ${c.name}` });
    try {
      const r = await api(`/connections/${c.id}/test`, { method: 'POST', body: trustFingerprint ? { trustFingerprint } : {} });
      if (r.state === 'hostkey_unverified') { toast.update(id, 'Verify the server host key to continue.', 'warning', { title: 'Host key not trusted yet' }); setTrust({ c, r }); }
      else if (r.state === 'ok') toast.update(id, r.dockerNote ? 'SSH works, but Docker was not detected.' : r.message, r.dockerNote ? 'warning' : 'success', { title: `${c.name} connected` });
      else toast.update(id, r.message, r.state === 'auth_failed' ? 'warning' : 'error', { title: RES[r.state]?.[0] || 'Connection failed' });
      list.reload();
    } catch (e) { toast.update(id, e.message, 'error', { title: 'Test failed' }); }
    finally { setBusy((b) => ({ ...b, [c.id]: false })); }
  };
  const remove = async () => { await api(`/connections/${del.id}`, { method: 'DELETE' }); toast.success(`${del.name} and its stored credentials were removed.`, { title: `\u201c${del.name}\u201d deleted` }); if (orig?.id === del.id) reset(); setDel(null); list.reload(); };
  const forgetKey = async () => { await api(`/connections/${forget.id}/host-key`, { method: 'DELETE' }); toast.info('Test the connection to verify and trust the current key.', { title: 'Host key removed' }); setForget(null); setView(null); list.reload(); };

  const shown = conns.filter((c) => (!flt || c.status === flt) && (!q || `${c.name} ${c.host} ${c.username} ${c.contextName || ''} ${c.serverUrl || ''}`.toLowerCase().includes(q.toLowerCase())));
  const canSave = !saving && (targetChanged ? test?.state === 'ok' && !!token : true);
  const targetLabel = isKube ? `${f.context || 'context'} · ${selectedCtx?.server || 'Kubernetes'}` : `${f.user.trim() || 'user'}@${f.host.trim() || 'host'}:${f.port || 22}`;

  return <div className="space-y-5">
    {formOpen && <div className={card + ' animate-fade-in p-5'} id="connection-form">
      <div className="mb-4 flex items-center justify-between gap-3"><h3 className="font-semibold">{orig ? `Edit connection · ${orig.name}` : 'Create connection'}</h3><button className={ib} onClick={reset} aria-label="Close form"><I n="x" /></button></div>
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 max-w-xs"><F id="c-kind" label="Connection type" hint={orig ? 'The type of a saved connection cannot be changed.' : undefined}>
            <Select id="c-kind" value={f.kind} onChange={changeKind} disabled={!!orig} options={[{ value: 'ssh', label: 'SSH server' }, { value: 'kubernetes', label: 'Kubernetes cluster' }]} /></F></div>
          <F id="c-name" label="Connection Name" err={err.name}><input id="c-name" className={inp} placeholder={isKube ? 'e.g. Production cluster' : 'e.g. Production Server'} value={f.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!err.name || undefined} maxLength={120} /></F>

          {!isKube && <>
            <F id="c-host" label="Server IP Address / Hostname" err={err.host}><input id="c-host" className={inp} placeholder="e.g. 192.168.1.100" value={f.host} onChange={(e) => set('host', e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!err.host || undefined} /></F>
            <F id="c-port" label="SSH Port" err={err.port}><input id="c-port" className={inp} inputMode="numeric" placeholder="22" value={f.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, '').slice(0, 5))} aria-invalid={!!err.port || undefined} /></F>
            <F id="c-user" label="Username" err={err.user}><input id="c-user" className={inp} placeholder="e.g. ubuntu" autoComplete="off" value={f.user} onChange={(e) => set('user', e.target.value)} aria-invalid={!!err.user || undefined} /></F>
            <F id="c-type" label="Authentication Type"><Select id="c-type" value={f.type} onChange={changeType} options={[{ value: 'key', label: AUTH.key }, { value: 'password', label: AUTH.password }]} /></F>

            {f.type === 'key' && <div key="key" className="grid animate-drop gap-4 sm:col-span-2">
              <F id="c-key" label="Upload Private Key" err={err.key} hint="PEM and OpenSSH private key formats. The key is encrypted before it is stored and never shown again.">
                {f.key || (keepStored && orig?.keyFilename) ? (
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2.5">
                    <I n="sshkey" s={18} c="shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1 text-sm"><div className="truncate font-medium" title={f.key ? f.key.name : orig.keyFilename}>{f.key ? f.key.name : orig.keyFilename}</div>
                      <div className="text-xs text-muted-foreground">{f.key ? `${(f.key.size / 1024).toFixed(1)} KB${f.key.encrypted ? ' · passphrase protected' : ''}` : 'Stored key (kept unless you replace it)'}</div></div>
                    <button type="button" className={bs} onClick={() => fileRef.current.click()}><I n="refresh" />Replace</button>
                    {f.key && <button type="button" className={bs} onClick={removeKey}><I n="trash" />Remove</button>}
                  </div>
                ) : (
                  <div role="button" tabIndex={0} id="c-key" aria-label="Upload private key: drop a file here or press Enter to choose one"
                    onClick={() => fileRef.current.click()} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileRef.current.click())}
                    onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
                    className={cn('flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors', drag ? 'border-primary bg-primary/5' : 'border-input hover:border-primary/50 hover:bg-muted/40', err.key && 'border-critical/50')}>
                    <I n="up" s={22} c="text-muted-foreground" /><span className="text-sm font-medium">Drag a private key here, or click to browse</span>
                    <span className="text-xs text-muted-foreground">e.g. id_ed25519 or key.pem · max 64 KB</span>
                  </div>)}
                {read !== null && <div className="mt-2 space-y-1" role="status"><div className="text-xs text-muted-foreground">Reading key… {read}%</div><Progress v={read} s={read === 100 ? 'Success' : undefined} /></div>}
                <input ref={fileRef} type="file" className="hidden" tabIndex={-1} aria-hidden="true" onChange={(e) => { takeFile(e.target.files[0]); e.target.value = ''; }} />
              </F>
              <div className="max-w-md"><F id="c-pass" label="Passphrase (optional)" err={err.pass} hint={orig?.hasPassphrase && !f.key ? 'A passphrase is stored. Leave blank to keep it.' : 'Only needed if the private key is protected.'}>
                <Secret id="c-pass" value={f.pass} onChange={(e) => set('pass', e.target.value)} invalid={!!err.pass} /></F></div>
            </div>}

            {f.type === 'password' && <div key="pw" className="animate-drop sm:col-span-2"><div className="max-w-md"><F id="c-secret" label="Password / Access Token" err={err.secret} hint={keepStored ? 'A password is stored. Leave blank to keep it.' : undefined}>
              <Secret id="c-secret" value={f.secret} onChange={(e) => set('secret', e.target.value)} invalid={!!err.secret} /></F></div>
              <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground"><I n="info" s={14} c="mt-px shrink-0" />Password logins use AgnoBuild's own SSH client. Docker SSH contexts only support key-based authentication, so use an SSH key where you need those.</p></div>}
          </>}

          {isKube && <>
            <div className="sm:col-span-2"><F id="c-kube" label="Kubeconfig file" err={err.kube} hint={orig && !f.kube ? 'The stored kubeconfig is kept unless you upload a new file.' : 'The kubeconfig you use with kubectl (YAML or JSON, max 512 KB). It is encrypted before storage. Exec and auth-provider plugins are not supported.'}>
              {f.kube || (orig && !f.kube) ? (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2.5">
                  <I n="box" s={18} c="shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1 text-sm"><div className="truncate font-medium" title={f.kube ? f.kube.name : orig.keyFilename}>{f.kube ? f.kube.name : orig.keyFilename || 'kubeconfig'}</div>
                    <div className="text-xs text-muted-foreground">{f.kube ? `${(f.kube.size / 1024).toFixed(1)} KB` : 'Stored kubeconfig (encrypted)'}</div></div>
                  <button type="button" className={bs} onClick={() => kubeRef.current.click()} disabled={kubeBusy}><I n="refresh" />Replace</button>
                  {f.kube && orig && <button type="button" className={bs} onClick={removeKube}><I n="trash" />Undo</button>}
                </div>
              ) : (
                <div role="button" tabIndex={0} id="c-kube" aria-label="Upload kubeconfig: drop a file here or press Enter to choose one"
                  onClick={() => kubeRef.current.click()} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), kubeRef.current.click())}
                  onDragOver={(e) => { e.preventDefault(); setKubeDrag(true); }} onDragLeave={() => setKubeDrag(false)} onDrop={onKubeDrop}
                  className={cn('flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors', kubeDrag ? 'border-primary bg-primary/5' : 'border-input hover:border-primary/50 hover:bg-muted/40', err.kube && 'border-critical/50')}>
                  <I n="up" s={22} c="text-muted-foreground" /><span className="text-sm font-medium">{kubeBusy ? 'Reading kubeconfig…' : 'Drag a kubeconfig here, or click to browse'}</span>
                  <span className="text-xs text-muted-foreground">e.g. ~/.kube/config · max 512 KB</span>
                </div>)}
              <input ref={kubeRef} type="file" className="hidden" tabIndex={-1} aria-hidden="true" onChange={(e) => { takeKube(e.target.files[0]); e.target.value = ''; }} />
            </F></div>
            {kubeInfo && <F id="c-context" label="Context" err={err.context}>
              <Select id="c-context" value={f.context} onChange={(v) => set('context', v)} options={kubeInfo.contexts.map((c) => ({ value: c.name, label: c.name }))} />
            </F>}
            {kubeInfo && <F id="c-server" label="API server"><div className="break-all pt-2 font-mono text-xs text-foreground/80">{selectedCtx?.server || '—'}</div></F>}
          </>}
        </div>

        {err.form && <p role="alert" className="rounded-lg border border-critical/30 bg-critical/10 px-3 py-2 text-sm text-critical">{err.form}</p>}
        <TestResult t={test} target={targetLabel} onTrust={(fingerprint) => runTest(fingerprint)} />

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={bs} onClick={() => runTest()} disabled={test?.s === 'testing' || kubeBusy}>{test?.s === 'testing' ? <Spinner /> : <I n="plug" />}Test Connection</button>
          <button type="button" className={bp} onClick={save} disabled={!canSave}>{saving ? <Spinner /> : <I n="check" />}{orig ? 'Save Changes' : 'Save Connection'}</button>
          {!canSave && !saving && <span className="text-xs text-muted-foreground">{targetChanged ? 'Test the connection successfully to enable saving.' : ''}</span>}
        </div>
      </div>
    </div>}

    <Section title="Connections" desc="Status shows the result of the last real connection test." icon="server"
      right={<div className="flex flex-wrap items-center gap-2">
        <div className="relative w-48"><span className="pointer-events-none absolute left-2.5 top-2.5 text-muted-foreground"><I n="search" s={14} /></span>
          <input className={inp + ' pl-8'} placeholder="Search connections" aria-label="Search connections" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="w-44"><Select label="Filter by status" value={flt} onChange={setFlt} options={[{ value: '', label: 'All statuses' }, 'Connected', 'Disconnected', 'Authentication Failed', 'Not Tested']} /></div>
        <button type="button" className={bp} onClick={openCreate}><I n="plus" />Create connection</button>
      </div>}>
      <div className="-m-5">
        <ErrBox err={list.err} />
        {list.loading ? <Table head={['Name', 'Type', 'Server', 'Port', 'User / Context', 'Authentication', 'Status', 'Last Tested', 'Actions']} loading rows={4} />
          : !conns.length ? <Empty icon="server" title="No connections yet">Add an SSH server or a Kubernetes cluster. Nothing is saved until a real connection test succeeds.
            <div className="mt-4"><button type="button" className={bp} onClick={openCreate}><I n="plus" />Create connection</button></div></Empty>
          : !shown.length ? <Empty icon="search" title="No matching connections">Try a different search or status filter.</Empty>
          : <Table stickyLast head={['Name', 'Type', 'Server', 'Port', 'User / Context', 'Authentication', 'Status', 'Last Tested', 'Actions']}>
            {shown.map((c) => {
              const kube = c.kind === 'kubernetes';
              return <tr key={c.id} className={cn('transition-colors hover:bg-muted/40', busy[c.id] && 'bg-info/5')}>
                <Td c="font-medium text-foreground">{c.name}</Td>
                <Td><span className="inline-flex items-center gap-1.5 text-xs"><I n={kube ? 'box' : 'server'} s={13} c="text-muted-foreground" />{kube ? 'Kubernetes' : 'SSH'}</span></Td>
                <Td c="font-mono text-xs break-all">{kube ? c.serverUrl : c.host}</Td>
                <Td c="font-mono text-xs">{kube ? '—' : c.port}</Td>
                <Td>{kube ? <span title="Context in the kubeconfig">{c.contextName}</span> : c.username}</Td>
                <Td><span title={AUTH[c.authType]}>{AUTH_SHORT[c.authType]}</span></Td>
                <Td>{busy[c.id] ? <Connecting /> : <span title={c.statusDetail || ''}><Badge s={c.status} /></span>}</Td>
                <Td c="text-muted-foreground"><span title={c.lastTested ? fmtDate(c.lastTested) : ''}>{ago(c.lastTested)}</span></Td>
                <Td><div className="flex items-center gap-0.5">
                  <button className={ib} title="Test connection" aria-label={`Test connection ${c.name}`} onClick={() => testSaved(c)} disabled={busy[c.id]}>{busy[c.id] ? <Spinner /> : <I n="plug" />}</button>
                  <button className={ib} title="View details" aria-label={`View details of ${c.name}`} onClick={() => setView(c)}><I n="eye" /></button>
                  <button className={ib} title="Edit" aria-label={`Edit ${c.name}`} onClick={() => startEdit(c)}><I n="edit" /></button>
                  <button className={ib + ' hover:text-critical'} title="Delete" aria-label={`Delete ${c.name}`} onClick={() => setDel(c)}><I n="trash" /></button>
                </div></Td></tr>;
            })}
          </Table>}
      </div>
    </Section>


    {del && <ConfirmDialog title="Delete connection" danger confirmLabel="Delete" onConfirm={remove} onCancel={() => setDel(null)}>
      Delete <b>{del.name}</b> ({del.kind === 'kubernetes' ? `${del.contextName} on ${del.serverUrl}` : `${del.username}@${del.host}`})? Its stored credentials are removed from the server. This cannot be undone.</ConfirmDialog>}

    {forget && <ConfirmDialog title="Forget trusted host key" danger confirmLabel="Forget key" onConfirm={forgetKey} onCancel={() => setForget(null)}>
      Only do this if you know the server's identity legitimately changed (for example it was reinstalled). The next test will ask you to verify and trust the new fingerprint.</ConfirmDialog>}

    {trust && <Modal title={`Trust host key · ${trust.c.name}`} onClose={() => setTrust(null)} size="max-w-lg">
      <TestResult t={trust.r} target={`${trust.c.username}@${trust.c.host}:${trust.c.port}`} />
      <div className="mt-4 flex justify-end gap-2"><button className={bs} onClick={() => setTrust(null)}>Cancel</button>
        <button className={bp} onClick={() => { const x = trust; setTrust(null); testSaved(x.c, x.r.hostKey.fingerprint); }}><I n="shield" />Trust and test</button></div>
    </Modal>}

    {view && <Modal title={`Connection details · ${view.name}`} onClose={() => setView(null)} size="max-w-lg">
      <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-2.5 text-sm">
        {(view.kind === 'kubernetes' ? [
          ['Type', 'Kubernetes cluster'], ['API server', view.serverUrl], ['Context', view.contextName],
          ['Kubeconfig file', view.keyFilename || '—'], ['Credentials', 'Kubeconfig stored (encrypted)'],
        ] : [
          ['Type', 'SSH server'], ['Server', view.host], ['SSH port', view.port], ['Username', view.username], ['Authentication', AUTH[view.authType]],
          ...(view.authType === 'key' ? [['Private key file', view.keyFilename || '—'], ['Passphrase', view.hasPassphrase ? 'Stored (encrypted)' : 'None']] : [['Password', 'Stored (encrypted)']]),
          ['Host key', view.hostKey ? <span>{view.hostKey.type} {fp(view.hostKey.fingerprint)}<span className="mt-0.5 block text-xs text-muted-foreground">Trusted {fmtDate(view.hostKey.trustedAt)}</span></span> : 'Not trusted yet'],
        ]).concat([['Status', <Badge s={view.status} />], ['Last result', view.statusDetail || '—'], ['Last tested', view.lastTested ? fmtDate(view.lastTested) : 'Never'], ['Created', fmtDate(view.createdAt)]])
          .map(([k, v]) => <React.Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></React.Fragment>)}
      </dl>
      <p className="mt-4 text-xs text-muted-foreground">Passwords, private keys and kubeconfig files are encrypted at rest and are never sent back to the browser.</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {view.kind !== 'kubernetes' && view.hostKey && <button className={bs} onClick={() => setForget(view)}><I n="shieldx" />Forget host key</button>}
        <button className={bs} onClick={() => startEdit(view)}><I n="edit" />Edit</button>
      </div>
    </Modal>}
  </div>;
}
