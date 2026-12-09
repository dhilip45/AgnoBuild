import React, { useEffect, useState } from 'react';
import { api, useLoad, useApi, fmtDate, fmtDur, getToken, setToken } from './api.js';
import { I, card, inp, bp, bs, bgh, ib, TYPES, Badge, Td, Table, Section, Field, ErrBox, Modal, ConfirmDialog, LogModal, PushPanel, Select, DatePicker, Switch, SkelStat, SkelList, SkelForm, Spinner } from './ui.jsx';
import { PortsForm } from './BuildForm.jsx';

// https://github.com/org/repo.git -> org/repo (full URL stays in the tooltip)
const short = (u) => String(u).replace(/^(https:\/\/|git@)[^/:]+[/:]/, '').replace(/\.git$/, '');

const usePoll = (reload, ms = 5000) => useEffect(() => { const t = setInterval(reload, ms); return () => clearInterval(t); }, []); // eslint-disable-line
const BuildRows = ({ rows, onLog, extra }) => rows.map((b) => (
  <tr key={b.id}>
    <Td c="font-mono text-xs">#{b.id}</Td><Td><span title={b.repo}>{short(b.repo)}</span></Td><Td>{b.branch}</Td>
    {extra && <><Td c="font-mono text-xs">{b.dockerfile}</Td></>}
    <Td>{b.image}</Td><Td c="font-mono text-xs">{b.tag}</Td>
    {extra && <Td>{fmtDur(b.duration_s)}</Td>}
    <Td><Badge s={b.status} /></Td><Td c="text-muted-foreground">{fmtDate(b.created_at)}</Td>
    <Td><button className={ib} title="Open logs" onClick={() => onLog(b)}><I n="term" /></button></Td>
  </tr>
));

export function Images({ toast }) {
  const r = useApi('/images'); const [q, setQ] = useState(''), [det, setDet] = useState(null), [pushing, setPushing] = useState(null), [del, setDel] = useState(null);
  const rows = (r.data || []).filter((i) => (i.repository + i.tag).includes(q));
  const remove = async () => {
    try { await api('/images/' + del.id.replace('sha256:', ''), { method: 'DELETE' }); toast.success(`${del.repository}:${del.tag} was removed from this host.`, { title: 'Image removed' }); r.reload(); }
    catch (e) { toast.error(e.message, { title: 'Could not remove image' }); }
    setDel(null);
  };
  return <div className="space-y-4">
    <ErrBox err={r.err} />
    <input className={inp + ' max-w-[16rem]'} placeholder="Search images" value={q} onChange={(e) => setQ(e.target.value)} />
    <div className={card + ' overflow-hidden'}><Table head={['Image Name', 'Tag', 'Image ID', 'Size', 'Created', 'Actions']} loading={r.loading} empty={r.data && !rows.length && 'No local images found.'}>
      {rows.map((i) => <tr key={i.id + i.tag + i.repository}><Td>{i.repository}</Td><Td c="font-mono text-xs">{i.tag}</Td><Td c="font-mono text-xs">{i.id}</Td><Td>{i.size}</Td><Td c="text-muted-foreground">{i.created}</Td>
        <Td><button className={ib} title="View details" onClick={() => setDet(i)}><I n="eye" /></button><button className={ib} title="Push image" onClick={() => setPushing(i)}><I n="up" /></button><button className={ib} title="Remove image" onClick={() => setDel(i)}><I n="trash" /></button></Td></tr>)}
    </Table></div>
    {det && <Modal title={`${det.repository}:${det.tag}`} onClose={() => setDet(null)} size="max-w-lg">
      <dl className="grid grid-cols-[8.5rem_1fr] gap-x-4 gap-y-2.5 text-sm">
        {[
          ['Repository', det.repository], ['Tag', det.tag], ['Image ID', det.id, true], ['Size', det.size],
          ['Created', det.created], ['Age', det.createdSince], ['Digest', det.digest && det.digest !== '<none>' ? det.digest : 'Not available', true],
          ['Used by containers', det.containers && det.containers !== '' ? det.containers : '0'],
        ].map(([k, v, mono]) => <React.Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className={'min-w-0 break-all ' + (mono ? 'font-mono text-xs' : '')}>{v || '—'}</dd></React.Fragment>)}
      </dl>
      <p className="mt-4 text-xs text-muted-foreground">Use the push button in the table to send this image to a registry.</p>
    </Modal>}
    {del && <ConfirmDialog title="Remove image" danger confirmLabel="Remove" onConfirm={remove} onCancel={() => setDel(null)}>Remove <b>{del.repository}:{del.tag}</b> from this host? Containers using it will keep running, but the image must be rebuilt or pulled to use it again.</ConfirmDialog>}
    {pushing && <div className={card + ' animate-fade-in p-5'}><div className="mb-4 flex items-center justify-between"><h3 className="font-semibold">Push {pushing.repository}:{pushing.tag}</h3><button className={ib} onClick={() => setPushing(null)} aria-label="Close push form"><I n="x" /></button></div><PushPanel image={pushing.repository} tag={pushing.tag} toast={toast} /></div>}
  </div>;
}

export function Creds({ toast }) {
  const r = useApi('/credentials'); const [ed, setEd] = useState(null), [e, setE] = useState({}), [del, setDel] = useState(null), [saving, setSaving] = useState(false);
  const blank = { id: 0, name: '', type: TYPES[0], url: 'docker.io', username: '', secret: '' }; const s = (k, v) => setEd((o) => ({ ...o, [k]: v }));
  const save = async () => {
    const er = {}; if (!ed.name.trim()) er.name = 'Required'; if (!ed.url.trim()) er.url = 'Required'; if (!ed.username.trim()) er.username = 'Required'; if (!ed.id && !ed.secret) er.secret = 'Required';
    setE(er); if (Object.keys(er).length) return;
    setSaving(true);
    try { await api(ed.id ? '/credentials/' + ed.id : '/credentials', { method: ed.id ? 'PUT' : 'POST', body: { name: ed.name, type: ed.type, url: ed.url, username: ed.username, secret: ed.secret || undefined } }); toast.success(`"${ed.name}" is saved. The secret is encrypted on the server.`, { title: 'Credential saved' }); setEd(null); r.reload(); }
    catch (x) { setE({ form: x.message }); toast.error(x.message, { title: 'Could not save credential' }); }
    finally { setSaving(false); }
  };
  const act = (fn, msg) => async () => { try { const x = await fn(); toast.success(msg || x?.message || 'Done'); r.reload(); } catch (x) { toast.error(x.message); } };
  const test = async (c) => {
    const id = toast.loading(`Signing in to ${c.url}`, { title: `Testing ${c.name}` });
    try { const x = await api(`/credentials/${c.id}/test`, { method: 'POST' }); x.ok ? toast.update(id, `Logged in to ${c.url} as ${c.username}.`, 'success', { title: 'Login succeeded' }) : toast.update(id, x.message || 'The registry rejected these credentials.', 'error', { title: 'Login failed' }); }
    catch (x) { toast.update(id, x.message, 'error', { title: 'Test failed' }); }
  };
  return <div className="space-y-4">
    <ErrBox err={r.err} />
    <div className="flex justify-end"><button className={bp} onClick={() => { setE({}); setEd(blank); }}><I n="plus" s={14} />Add credentials</button></div>
    {ed && <Section title={ed.id ? 'Edit credential' : 'Add credential'} desc="Secrets are encrypted on the server and never shown again.">
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Credential name" err={e.name}><input className={inp} value={ed.name} onChange={(x) => s('name', x.target.value)} /></Field>
        <Field label="Registry type"><Select value={ed.type} options={TYPES} onChange={(v) => s('type', v)} /></Field>
        <Field label="Registry URL" err={e.url}><input className={inp} value={ed.url} onChange={(x) => s('url', x.target.value)} /></Field>
        <Field label="Username" err={e.username}><input className={inp} value={ed.username} onChange={(x) => s('username', x.target.value)} /></Field>
        <Field label="Access token / password" err={e.secret} hint={ed.id ? 'Leave blank to keep the existing secret.' : ''}><input type="password" autoComplete="new-password" className={inp} value={ed.secret} onChange={(x) => s('secret', x.target.value)} /></Field>
      </div>
      {e.form && <p className="text-sm text-critical mt-3">{e.form}</p>}
      <div className="flex gap-2 mt-4"><button className={bp} onClick={save} disabled={saving}>{saving && <Spinner />}Save credential</button><button className={bs} onClick={() => setEd(null)}>Cancel</button></div>
    </Section>}
    <div className={card + ' overflow-hidden'}><Table head={['Name', 'Registry type', 'Registry URL', 'Username', 'Secret', 'Default', 'Actions']} loading={r.loading} empty={r.data && !r.data.length && 'No credentials yet. Add one to enable pushing.'}>
      {(r.data || []).map((c) => <tr key={c.id}><Td>{c.name}</Td><Td>{c.type}</Td><Td c="font-mono text-xs">{c.url}</Td><Td>{c.username}</Td><Td c="font-mono">{c.secret}</Td>
        <Td>{c.isDefault ? <Badge s="Default" /> : <button className="text-xs text-primary hover:underline" onClick={act(() => api(`/credentials/${c.id}/default`, { method: 'PUT' }), 'Default updated.')}>Set default</button>}</Td>
        <Td><button className={ib} title="Test connection" onClick={() => test(c)}><I n="plug" /></button>
          <button className={ib} title="Edit" onClick={() => { setE({}); setEd({ ...c, secret: '' }); }}><I n="edit" /></button>
          <button className={ib} title="Delete" onClick={() => setDel(c)}><I n="trash" /></button></Td></tr>)}
    </Table></div>
    {del && <ConfirmDialog title="Delete credential" danger confirmLabel="Delete" onConfirm={async () => { await act(() => api('/credentials/' + del.id, { method: 'DELETE' }), `"${del.name}" was deleted.`)(); setDel(null); }} onCancel={() => setDel(null)}>Delete <b>{del.name}</b>? Pushes that use it will no longer work. This cannot be undone.</ConfirmDialog>}
  </div>;
}

export function Config({ ports, savePorts, health, toast }) {
  const c = useApi('/config'); const cr = useApi('/credentials');
  const [f, setF] = useState(null); useEffect(() => { if (c.data) setF(c.data); }, [c.data]);
  const [saving, setSaving] = useState(false);
  const save = async () => { setSaving(true); try { await api('/config', { method: 'PUT', body: { dockerPath: f.dockerPath, workspace: f.workspace, defaultBranch: f.defaultBranch, defaultTag: f.defaultTag } }); toast.success('Docker path, workspace and defaults were updated.', { title: 'Configuration saved' }); } catch (e) { toast.error(e.message, { title: 'Could not save configuration' }); } finally { setSaving(false); } };
  const ok = health?.docker === 'connected';
  return <div className="space-y-4"><ErrBox err={c.err} />{!f && !c.err && <div className="grid items-start gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Section key={i} title="Loading…" icon="sl"><SkelForm fields={2} /></Section>)}</div>}{f && <div className="grid lg:grid-cols-2 gap-4 items-start">
    <Section icon="sl" title="Application ports"><PortsForm ports={ports} onSave={savePorts} /></Section>
    <Section icon="db" title="Storage"><StorageInfo storage={health?.storage} /></Section>
    <Section icon="plug" title="Docker connection"><div className="flex items-center gap-2 text-sm"><i className={'w-2.5 h-2.5 rounded-full ' + (ok ? 'bg-healthy' : 'bg-critical')} />{ok ? `Connected · Docker ${health.version}` : `Not connected (${health?.docker || 'unknown'})`}</div><p className="text-xs text-muted-foreground mt-2">Check the Docker path below and that the backend user can run docker.</p></Section>
    <Section icon="folder" title="Paths"><div className="space-y-4"><Field label="Docker executable path"><input className={inp} value={f.dockerPath} onChange={(e) => setF({ ...f, dockerPath: e.target.value })} /></Field><Field label="Workspace directory"><input className={inp} value={f.workspace} onChange={(e) => setF({ ...f, workspace: e.target.value })} /></Field></div></Section>
    <Section icon="gear" title="Defaults"><div className="space-y-4">
      <div className="grid grid-cols-2 gap-4"><Field label="Default branch"><input className={inp} value={f.defaultBranch} onChange={(e) => setF({ ...f, defaultBranch: e.target.value })} /></Field><Field label="Default tag"><input className={inp} value={f.defaultTag} onChange={(e) => setF({ ...f, defaultTag: e.target.value })} /></Field></div>
      <Field label="Default registry"><Select value={String((cr.data || []).find((x) => x.isDefault)?.id || '')} placeholder="No credentials saved" options={(cr.data || []).map((x) => ({ value: String(x.id), label: x.name }))}
        onChange={async (v) => { try { await api(`/credentials/${v}/default`, { method: 'PUT' }); toast.success('Default registry updated.'); cr.reload(); } catch (x) { toast.error(x.message); } }} /></Field>
      <button className={bp} onClick={save} disabled={saving}>{saving && <Spinner />}Save configuration</button></div></Section>
  </div>}</div>;
}

const StorageInfo = ({ storage }) => !storage ? <SkelList rows={2} /> : <div className="space-y-2.5 text-sm">
  <div className="flex items-center gap-2"><i className={'size-2.5 rounded-full ' + (storage.enabled ? (storage.ready ? 'bg-healthy' : 'animate-pulse bg-warning') : 'bg-warning')} />
    {storage.enabled ? (storage.ready ? `${storage.mode === 'postgres' ? 'PostgreSQL' : 'MySQL'} is enabled and ready. All data is saved in the database.` : `${storage.mode === 'postgres' ? 'PostgreSQL' : 'MySQL'} is enabled and starting…`) : 'Database is disabled (ENABLE_DB=false). Data is kept in server memory for this session.'}</div>
  {!storage.enabled && <p className="text-xs text-muted-foreground">Builds, credentials and connections are lost when the server restarts. Use this for quick trials.</p>}
  <p className="text-xs text-muted-foreground">Change it with <code className="font-mono">ENABLE_DB</code> and <code className="font-mono">DB_MODE=mysql|postgres</code> in <code className="font-mono">.env</code>, then run <code className="font-mono">bash run.sh</code>.</p>
</div>;

export function Settings({ dark, setDark, toast, health }) {
  const [t, setT] = useState(getToken());
  return <div className="grid lg:grid-cols-2 gap-4 items-start">
    <Section icon="sun" title="Appearance"><div className="flex items-center justify-between text-sm"><span>Dark theme</span><Switch checked={dark} onChange={setDark} label="Dark theme" /></div></Section>
    <Section icon="db" title="Storage" desc="Where builds, credentials and connections are saved."><StorageInfo storage={health?.storage} /></Section>
    <Section icon="key" title="API access" desc="Required. Use the API_TOKEN value from the server's .env file. Stored in this browser."><div className="space-y-3"><Field label="API token"><input type="password" autoComplete="off" className={inp} value={t} onChange={(e) => setT(e.target.value)} /></Field><button className={bp} onClick={() => { setToken(t.trim()); toast.success('Reloading with the new token…', { title: 'API token saved' }); setTimeout(() => location.reload(), 700); }}>Save token</button></div></Section>
  </div>;
}
