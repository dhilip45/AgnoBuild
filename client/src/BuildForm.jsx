import React, { useEffect, useRef, useState } from 'react';
import { api, stream } from './api.js';
import { I, inp, bp, bs, Badge, Section, Field, Term, Progress, PushPanel, ta, Select, Spinner, Dots } from './ui.jsx';

export const URL_RE = /^(git@[\w.-]+:[\w./-]+|https:\/\/[\w.-]+\/[\w./-]+)$/;
export const NO_REPO = { s: 'idle', m: '', branches: [], options: [], envExamples: [] };

// "web-server/Dockerfile" -> { label: 'web-server', dockerfile, context: 'web-server' }; several Dockerfiles in one folder keep their full path as label
export const folderOptions = (dockerfiles) => {
  const perDir = {}; dockerfiles.forEach((d) => { perDir[d.dir] = (perDir[d.dir] || 0) + 1; });
  return dockerfiles.map((d) => ({ dockerfile: d.path, context: d.dir, label: perDir[d.dir] > 1 ? d.path : d.dir === '.' ? 'Root' : d.dir }));
};
const slug = (x) => x.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/[._-]{2,}/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
const imageFor = (url, dir) => {
  const repoName = (url.match(/([^/:]+?)(\.git)?$/) || [])[1] || 'app';
  return slug(dir === '.' ? repoName : `${repoName}-${dir.split('/').pop()}`);
};
const envCommand = (p) => `cp ${p} ${p.replace(/\.(example|sample)$/, '')}`;

const folderNameOf = (dir) => {
  if (dir === '.') return 'Root';
  if (dir.toLowerCase() === 'client') return 'Client';
  if (dir.toLowerCase() === 'server') return 'Server';
  return 'Custom';
};

const FOLDER_PRESETS = [
  { folder: 'Root', context: '.', dockerfile: 'Dockerfile', label: 'Root' },
  { folder: 'Client', context: 'client', dockerfile: 'client/Dockerfile', label: 'Client' },
  { folder: 'Server', context: 'server', dockerfile: 'server/Dockerfile', label: 'Server' },
];

export function RepoStatus({ repo, url, auth, onRecheck }) {
  if (!url) return null;
  if (auth === 'ssh' && url.startsWith('https://')) return <p className="text-xs text-critical mt-2">SSH key auth needs a git@ URL. Choose "None (public HTTPS)" for https:// URLs.</p>;
  if (repo.s === 'checking') return <p className="text-xs text-muted-foreground mt-2 flex items-center gap-2"><Spinner s={12} />Connecting to repository<Dots /></p>;
  if (repo.s === 'ok') return <p className="text-xs text-healthy mt-2 flex items-center gap-2"><i className="w-2 h-2 rounded-full bg-healthy" />{repo.m}<button type="button" className="underline text-muted-foreground" onClick={onRecheck}>Recheck</button></p>;
  if (repo.s === 'bad') return <p className="text-xs text-critical mt-2 break-all flex items-start gap-2"><i className="w-2 h-2 mt-1 rounded-full bg-critical shrink-0" /><span>{repo.m} <button type="button" className="underline text-muted-foreground" onClick={onRecheck}>Retry</button></span></p>;
  return null;
}

export const AUTH = { ssh: 'SSH key (git@ URL, key on the server)', token: 'Personal access token (HTTPS)', none: 'None (public HTTPS)' };
export const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function PortsForm({ ports, onSave }) {
  const [d, setD] = useState(ports); const [err, setErr] = useState({});
  useEffect(() => setD(ports), [ports.fe, ports.be]); // eslint-disable-line
  const save = async () => {
    const e = {};
    [['fe', 'Frontend'], ['be', 'Backend']].forEach(([k, l]) => { const n = +d[k]; if (!(Number.isInteger(n) && n >= 1 && n <= 65535)) e[k] = `${l} port must be 1–65535.`; });
    if (!e.fe && !e.be && +d.fe === +d.be) e.be = 'Frontend and backend ports must differ.';
    setErr(e); if (Object.keys(e).length) return;
    try { await onSave(d); } catch (x) { setErr({ be: x.message }); }
  };
  return <div>
    <div className="grid sm:grid-cols-2 gap-4">
      <Field label="Frontend port" err={err.fe}><input className={inp} inputMode="numeric" value={d.fe} onChange={(e) => setD({ ...d, fe: e.target.value })} /></Field>
      <Field label="Backend port" err={err.be}><input className={inp} inputMode="numeric" value={d.be} onChange={(e) => setD({ ...d, be: e.target.value })} /></Field>
    </div>
    <div className="flex items-center gap-3 mt-3"><button type="button" className={bs} onClick={save}>Save ports</button><span className="text-xs text-muted-foreground font-mono">{ports.fe}:{ports.fe} (frontend) · {ports.be}:{ports.be} (backend)</span></div>
  </div>;
}

export function validateBuildFields(f, { requireToken = true } = {}) {
  const e = {};
  const envKeys = (f.env || '').split('\n').map((s) => s.split('=')[0].trim()).filter(Boolean);
  const preCommands = (f.pre || '').split('\n').map((s) => s.trim()).filter((x) => x && !x.startsWith('#'));
  if (!URL_RE.test(f.url || '')) e.url = 'Enter a valid SSH (git@host:org/repo.git) or HTTPS Git URL.';
  if (!/^[\w][\w./-]{0,100}$/.test(f.branch || '')) e.branch = 'Enter a valid branch name.';
  if (requireToken && f.auth === 'token' && !f.token) e.token = 'Token is required for this method.';
  if (f.auth === 'ssh' && (f.url || '').startsWith('https://')) e.url = 'SSH key auth needs a git@ URL. Choose HTTPS auth for https:// URLs.';
  if (!(f.dockerfile || '').trim()) e.dockerfile = 'Dockerfile path is required.';
  if (!/^[a-z0-9]+([._-][a-z0-9]+)*(\/[a-z0-9]+([._-][a-z0-9]+)*)*$/.test(f.image || '')) e.image = 'Use lowercase letters, numbers, . _ - only.';
  if (!/^[\w][\w.-]{0,127}$/.test(f.tag || '')) e.tag = 'Enter a valid tag.';
  if ((f.args || '').split('\n').map((s) => s.trim()).filter(Boolean).some((a) => !/^[A-Za-z_]\w*=/.test(a))) e.args = 'Use KEY=value, one per line.';
  if (envKeys.some((k) => !KEY.test(k))) e.env = 'Environment keys may use letters, numbers and _ only.';
  if (preCommands.length > 20 || preCommands.some((c) => c.length > 500)) e.pre = 'At most 20 commands, 500 characters each.';
  return { e, envKeys, preCommands };
}

export function useBuildForm({ initial, ports, pv = 0 } = {}) {
  const isEdit = Boolean(initial?.id);
  const [f, setF] = useState(() => ({
    url: initial?.url || '',
    branch: initial?.branch || 'main',
    auth: initial?.authType || 'none',
    token: '',
    folder: initial?.folder || 'Root',
    dockerfile: initial?.dockerfile || 'Dockerfile',
    context: initial?.context || '.',
    image: initial?.image || '',
    tag: initial?.tag || 'latest',
    args: Array.isArray(initial?.buildArgs) ? initial.buildArgs.join('\n') : '',
    env: Array.isArray(initial?.envKeys) ? initial.envKeys.join('\n') : '',
    pre: Array.isArray(initial?.preCommands) ? initial.preCommands.join('\n') : '',
  }));
  const [edited, setEdited] = useState(isEdit);
  const [err, setErr] = useState({});
  const [repo, setRepo] = useState(NO_REPO);
  const [sel, setSel] = useState('Dockerfile');
  const [files, setFiles] = useState({});
  const reqId = useRef(0);
  const imgAuto = useRef(!initial?.image);
  const firstMount = useRef(true);
  const set = (k, v) => setF((o) => ({ ...o, [k]: v }));

  useEffect(() => {
    if (isEdit) return;
    api('/config').then((c) => setF((o) => ({ ...o, branch: c.defaultBranch || o.branch, tag: c.defaultTag || o.tag }))).catch(() => {});
  }, [isEdit]);

  const envKeys = f.env.split('\n').map((s) => s.split('=')[0].trim()).filter(Boolean);
  const preCommands = f.pre.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));

  useEffect(() => {
    if (!f.image || !f.tag) return undefined;
    const t = setTimeout(() => api('/preview/files', { method: 'POST', body: { image: f.image, tag: f.tag, folder: f.folder, envKeys } }).then(setFiles).catch(() => {}), 400);
    return () => clearTimeout(t);
  }, [f.image, f.tag, f.folder, f.env, ports?.fe, ports?.be, pv]); // eslint-disable-line

  const withFolder = (o, opt) => ({
    ...o,
    dockerfile: opt.dockerfile,
    context: opt.context,
    folder: opt.folder || folderNameOf(opt.context),
    ...(imgAuto.current ? { image: imageFor(o.url, opt.context) } : {}),
  });
  const pick = (opt) => { setF((o) => withFolder(o, opt)); setEdited(false); };

  const urlOk = URL_RE.test(f.url) && !(f.auth === 'ssh' && f.url.startsWith('https://')) && !(f.auth === 'token' && !f.token && !(isEdit && initial?.hasToken));
  const inspect = async (branch, { preserve = false } = {}) => {
    if (!URL_RE.test(f.url)) return;
    const id = ++reqId.current;
    setRepo((r) => ({ ...r, s: 'checking' }));
    try {
      const r = await api('/git/inspect', { method: 'POST', body: { url: f.url, branch, token: f.auth === 'token' && f.token ? f.token : undefined } });
      if (id !== reqId.current) return;
      if (!r.ok) { setRepo({ ...NO_REPO, s: 'bad', m: r.message || 'Could not reach repository' }); return; }
      const options = folderOptions(r.dockerfiles);
      setRepo({ s: 'ok', m: r.message, branches: r.branches, options, envExamples: r.envExamples });
      if (!preserve) {
        setF((o) => {
          const next = options.find((x) => x.dockerfile === o.dockerfile) || options[0];
          return { ...(next ? withFolder(o, next) : o), branch: r.branch };
        });
        setEdited(false);
      }
    } catch (e) { if (id === reqId.current) setRepo({ ...NO_REPO, s: 'bad', m: e.message }); }
  };

  useEffect(() => {
    reqId.current++;
    setRepo(NO_REPO);
    if (!urlOk) { firstMount.current = false; return undefined; }
    const preserve = firstMount.current && isEdit;
    firstMount.current = false;
    const t = setTimeout(() => inspect(preserve ? f.branch : undefined, { preserve }), 700);
    return () => clearTimeout(t);
  }, [f.url, f.auth, f.token]); // eslint-disable-line

  const addPre = (cmd) => set('pre', f.pre.split('\n').map((x) => x.trim()).includes(cmd) ? f.pre : (f.pre.trim() ? f.pre.replace(/\n*$/, '\n') : '') + cmd);

  return { f, setF, set, edited, setEdited, err, setErr, repo, sel, setSel, files, imgAuto, pick, inspect, addPre, envKeys, preCommands };
}

export function GitRepoSection({ f, set, err, repo, imgAuto, inspect, tokenHint }) {
  return (
    <Section icon="branch" title="Git repository" desc="Where the source code lives. Branches and folders are detected from the repository.">
      <div className="grid sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <Field label="Git repository URL" err={err.url}>
            <input className={inp} placeholder="https://github.com/your-org/your-repo.git" value={f.url} onChange={(e) => { if (!f.image) imgAuto.current = true; set('url', e.target.value.trim()); }} />
          </Field>
          <RepoStatus repo={repo} url={f.url} auth={f.auth} onRecheck={() => inspect(f.branch)} />
        </div>
        <Field label="Branch" err={err.branch} hint={repo.s === 'ok' ? `${repo.branches.length} found in the repository` : 'Branches load after you enter the URL'}>
          {repo.s === 'ok'
            ? <Select value={f.branch} options={repo.branches} onChange={(v) => { set('branch', v); inspect(v); }} />
            : <input className={inp} value={f.branch} onChange={(e) => set('branch', e.target.value)} />}
        </Field>
        <Field label="Authentication method">
          <Select value={f.auth} onChange={(v) => set('auth', v)} options={Object.entries(AUTH).map(([k, v]) => ({ value: k, label: v }))} />
        </Field>
        {f.auth === 'token' && (
          <div className="sm:col-span-2">
            <Field label="Access token" err={err.token} hint={tokenHint || 'Kept in memory for this build only. Never saved.'}>
              <input type="password" autoComplete="off" className={inp} value={f.token} onChange={(e) => set('token', e.target.value)} />
            </Field>
          </div>
        )}
      </div>
    </Section>
  );
}

export function SourceConfigSection({ f, set, edited, setEdited, err, repo, pick, showFolderPresets = false }) {
  return (
    <Section icon="folder" title="Source configuration" desc={repo.s === 'ok' ? 'Folders with a Dockerfile were found on this branch. Pick one.' : 'Connect a Git URL above to detect folders, or pick a project folder preset.'}>
      {showFolderPresets && (
        <div className="mb-4">
          <span className="mb-1.5 block text-[13px] font-medium">Project folder</span>
          <div className="flex flex-wrap gap-2">
            {FOLDER_PRESETS.map((p) => (
              <button key={p.folder} type="button" onClick={() => pick(p)}
                className={'h-9 px-4 rounded-md text-sm border transition-colors ' + (f.folder === p.folder && !edited ? 'bg-primary text-white border-transparent' : 'border-input hover:bg-accent')}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {repo.s === 'ok' && (repo.options.length
        ? <div className="flex flex-wrap gap-2 mb-4">
            {repo.options.map((o) => (
              <button key={o.dockerfile} type="button" onClick={() => pick(o)}
                className={'h-9 px-4 rounded-md text-sm border transition-colors ' + (f.dockerfile === o.dockerfile && !edited ? 'bg-primary text-white border-transparent' : 'border-input dark:border-input hover:bg-accent dark:hover:bg-accent')}>
                {o.label}
              </button>
            ))}
          </div>
        : <p className="text-xs text-warning mb-4">No Dockerfile was found on this branch. The generated Dockerfile (see preview) will be used.</p>)}
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Dockerfile path" err={err.dockerfile} hint={edited ? 'Edited manually' : repo.s === 'ok' ? 'Detected from the repository' : 'Path inside the repository'}>
          <input className={inp} value={f.dockerfile} placeholder="path/to/Dockerfile" onChange={(e) => { set('dockerfile', e.target.value); setEdited(true); }} />
        </Field>
        <Field label="Build context" hint="Folder sent to Docker, relative to the repository root">
          <input className={inp} value={f.context} onChange={(e) => { set('context', e.target.value); setEdited(true); }} />
        </Field>
      </div>
    </Section>
  );
}

export function PreCommandSection({ f, set, err, repo, addPre }) {
  return (
    <Section icon="term" title="Pre-command" desc="Optional. Runs in the repository root after the clone and before docker build.">
      <Field label="Commands (one per line)" err={err.pre} hint="Output appears in the build log. If a command fails, execution stops. Do not put secrets here.">
        <textarea rows="3" className={ta + ' font-mono text-xs'} placeholder="cp .env.example .env" value={f.pre} onChange={(e) => set('pre', e.target.value)} />
      </Field>
      {repo.envExamples.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <span className="text-xs text-muted-foreground">Found in repo, click to add:</span>
          {repo.envExamples.map((p) => (
            <button key={p} type="button" onClick={() => addPre(envCommand(p))} className="h-7 px-2.5 rounded border border-input dark:border-input hover:bg-accent dark:hover:bg-accent text-xs font-mono">
              {envCommand(p)}
            </button>
          ))}
        </div>
      )}
    </Section>
  );
}

export function DockerImageSection({ f, set, err, imgAuto }) {
  return (
    <Section icon="box" title="Docker image" desc="Name, tag and build-time settings">
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Image name" err={err.image}><input className={inp} placeholder="my-app" value={f.image} onChange={(e) => { imgAuto.current = false; set('image', e.target.value); }} /></Field>
        <Field label="Image tag" err={err.tag}><input className={inp} placeholder="latest" value={f.tag} onChange={(e) => set('tag', e.target.value)} /></Field>
        <Field label="Build arguments (KEY=value per line)" err={err.args} hint="Visible in image history. Do not put secrets here."><textarea rows="3" className={ta + ' font-mono text-xs'} value={f.args} onChange={(e) => set('args', e.target.value)} /></Field>
        <Field label="Environment keys (one per line)" err={err.env} hint="Only key names are used. Values are never stored or shown."><textarea rows="3" className={ta + ' font-mono text-xs'} placeholder={'DB_HOST\nJWT_SECRET'} value={f.env} onChange={(e) => set('env', e.target.value)} /></Field>
      </div>
    </Section>
  );
}

export function GeneratedFilesSection({ f, sel, setSel, files }) {
  const tree = [['app-src/', 'folder'], ['Dockerfile', 'file'], ['.env.example', 'file'], ['docker-compose.yaml', 'file']];
  const preview = sel === 'app-src/' ? `Cloned source is placed in a temporary workspace\nduring the build (${f.context}) and removed afterwards.` : (files[sel] ?? 'Enter an image name and tag to generate the preview.');
  return (
    <Section icon="file" title="Generated files" desc="Preview only. Secret values are never included.">
      <div className="grid grid-cols-5 gap-3">
        <div className="col-span-2 space-y-0.5">
          {tree.map(([n, t]) => (
            <button key={n} type="button" onClick={() => setSel(n)} className={'w-full flex items-center gap-2 px-2 py-1.5 rounded text-sm text-left ' + (sel === n ? 'bg-muted dark:bg-muted font-medium' : 'hover:bg-muted/60 dark:hover:bg-accent/60')}>
              <I n={t} s={14} /><span className="truncate">{n}</span>
            </button>
          ))}
        </div>
        <pre className="col-span-3 bg-[#0a1526] text-slate-300 rounded-md p-3 text-xs font-mono overflow-auto h-48 whitespace-pre">{preview}</pre>
      </div>
      {sel === 'Dockerfile' && <p className="text-xs text-muted-foreground mt-2">Used only if the repository has no Dockerfile at the chosen path.</p>}
    </Section>
  );
}
