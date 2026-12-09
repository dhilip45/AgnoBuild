import React, { useEffect, useState } from 'react';
import { api, useApi, fmtDate } from './api.js';
import { I, card, inp, bp, bs, ib, Badge, Td, Table, Section, Field, Empty, ErrBox, Select, Spinner } from './ui.jsx';

const K8S_NAME = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

// Log of one deployment, shown inline under the form or the history table.
function DeployLog({ d, onClose }) {
  return <div className={card + ' animate-fade-in p-5'}>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3"><h3 className="font-semibold">Deployment #{d.id}</h3><Badge s={d.status} /></div>
      {onClose && <button className={ib} onClick={onClose} aria-label="Close log"><I n="x" /></button>}
    </div>
    <dl className="mb-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
      <div className="flex gap-2"><dt className="text-muted-foreground">Image</dt><dd className="break-all font-mono">{d.imageRef}</dd></div>
      <div className="flex gap-2"><dt className="text-muted-foreground">Namespace</dt><dd className="font-mono">{d.namespace || '—'}</dd></div>
      <div className="flex gap-2"><dt className="text-muted-foreground">Manifest</dt><dd className="break-all font-mono">{d.manifestPath || '—'}</dd></div>
      <div className="flex gap-2"><dt className="text-muted-foreground">Container</dt><dd className="font-mono">{d.container || '—'}</dd></div>
      <div className="flex gap-2"><dt className="text-muted-foreground">Started</dt><dd>{fmtDate(d.createdAt)}</dd></div>
      <div className="flex gap-2"><dt className="text-muted-foreground">Finished</dt><dd>{d.finishedAt ? fmtDate(d.finishedAt) : d.status === 'Running' ? 'In progress…' : '—'}</dd></div>
    </dl>
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/60 p-3 font-mono text-xs leading-relaxed">{d.log || (d.status === 'Running' ? 'Waiting for output…' : 'No log output.')}</pre>
  </div>;
}

export function Deployments({ go, toast }) {
  const opts = useApi('/deploy/options');
  const history = useApi('/deployments');
  const pipelines = opts.data?.pipelines || [];
  const creds = opts.data?.credentials || [];
  const clusters = opts.data?.clusters || [];

  const [pipelineId, setPipelineId] = useState('');
  const pipe = pipelines.find((p) => String(p.id) === pipelineId);
  const [credId, setCredId] = useState('');
  const [tags, setTags] = useState(null);
  const [tagsBusy, setTagsBusy] = useState(false);
  const [tagErr, setTagErr] = useState('');
  const [tag, setTag] = useState('');
  const [clusterId, setClusterId] = useState('');
  const [namespace, setNamespace] = useState('default');
  const [container, setContainer] = useState('');
  const [folder, setFolder] = useState('.');
  const [manifestPath, setManifestPath] = useState('k8s/deployment.yaml');
  const [errs, setErrs] = useState({});
  const [starting, setStarting] = useState(false);
  const [running, setRunning] = useState(null);
  const [detail, setDetail] = useState(null);

  // Track the running deployment until it finishes.
  useEffect(() => {
    if (!running) return undefined;
    let live = true;
    const tick = async () => {
      try {
        const d = await api(`/deployments/${running}`);
        if (!live) return;
        setDetail(d);
        if (d.status !== 'Running') {
          setRunning(null);
          history.reload();
          if (d.status === 'Success') toast.success(`${d.imageRef} was applied to the cluster.`, { title: 'Deployment succeeded' });
          else toast.error('The log shows where it stopped.', { title: 'Deployment failed' });
          return;
        }
      } catch { /* keep polling */ }
      if (live) setTimeout(tick, 1500);
    };
    tick();
    return () => { live = false; };
  }, [running]);

  // Changing the CI configuration clears everything that depends on it.
  const pickPipeline = (v) => {
    setPipelineId(v); setTags(null); setTag(''); setTagErr('');
    const p = pipelines.find((x) => String(x.id) === v);
    setCredId(p && p.credentialId ? String(p.credentialId) : '');
  };

  const loadVersions = async () => {
    if (!pipe) return;
    setTagsBusy(true); setTagErr(''); setTags(null); setTag('');
    try {
      const r = await api('/deploy/tags', { method: 'POST', body: { image: pipe.image, credentialId: credId ? Number(credId) : undefined } });
      setTags(r.tags);
      if (!r.tags.length) setTagErr('The registry has no versions of this image yet.');
    } catch (e) {
      setTagErr(e.message);
      toast.error(e.message, { title: credId ? 'Registry login failed' : 'Could not load versions' });
    } finally { setTagsBusy(false); }
  };

  const deploy = async () => {
    const e = {};
    if (!pipe) e.pipeline = 'Choose a CI configuration.';
    if (!tag) e.tag = 'Choose an image version.';
    if (!clusterId) e.cluster = 'Choose a cluster connection.';
    if (!K8S_NAME.test(namespace.trim())) e.namespace = 'Use a valid Kubernetes namespace (lowercase letters, numbers and -).';
    if (!K8S_NAME.test(container.trim())) e.container = 'Enter the container name from the manifest (for example: web).';
    if (!manifestPath.trim()) e.manifest = 'Enter the manifest file path inside the folder.';
    setErrs(e);
    if (Object.keys(e).length) return;
    setStarting(true);
    try {
      const r = await api('/deploy/run', {
        method: 'POST',
        body: {
          pipelineId: Number(pipelineId), credentialId: credId ? Number(credId) : undefined, tag,
          connectionId: Number(clusterId), namespace: namespace.trim(), container: container.trim(),
          folder: folder.trim() || '.', manifestPath: manifestPath.trim(),
        },
      });
      setDetail({ id: r.id, status: 'Running', imageRef: `${pipe.image}:${tag}`, log: '', createdAt: new Date().toISOString() });
      setRunning(r.id);
      toast.info(`Deploying ${pipe.image}:${tag}`, { title: 'Deployment started' });
    } catch (err) {
      setErrs({ form: err.message });
      toast.error(err.message, { title: 'Could not start deployment' });
    } finally { setStarting(false); }
  };

  const openHistoryItem = async (id) => {
    try { setDetail(await api(`/deployments/${id}`)); }
    catch (e) { toast.error(e.message, { title: 'Could not load the log' }); }
  };

  const noSetup = !opts.loading && (!pipelines.length || !clusters.length);
  const clusterSel = clusters.find((c) => String(c.id) === clusterId);

  return <div className="space-y-5">
    <ErrBox err={opts.err} />
    {noSetup && <Section title="Before you deploy" icon="rocket">
      <Empty icon="rocket" title="Nothing to deploy yet">
        {!pipelines.length ? 'Create a CI pipeline that pushes an image to a registry. ' : ''}
        {!clusters.length ? 'Add a Kubernetes cluster on the Connections page (upload its kubeconfig). ' : ''}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {!pipelines.length && <button className={bp} onClick={() => go('pipelines')}><I n="pipeline" />Go to CI Pipeline</button>}
          {!clusters.length && <button className={bp} onClick={() => go('connections')}><I n="server" />Go to Connections</button>}
        </div>
      </Empty>
    </Section>}

    <Section title="1. CI configuration" desc="The pipeline whose image you want to deploy." icon="pipeline">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="CI configuration" err={errs.pipeline}>
          <Select value={pipelineId} onChange={pickPipeline} label="CI configuration" options={[{ value: '', label: 'Choose a CI configuration' }, ...pipelines.map((p) => ({ value: String(p.id), label: `${p.name} · ${p.image}` }))]} />
        </Field>
        {pipe && <div className="text-sm">
          <div className="text-muted-foreground">Repository</div>
          <div className="break-all font-mono text-xs">{pipe.url} <span className="text-muted-foreground">({pipe.branch})</span></div>
          <div className="mt-2 text-muted-foreground">Image</div>
          <div className="font-mono text-xs">{pipe.image}</div>
        </div>}
      </div>
    </Section>

    <Section title="2. Registry login and versions" desc="Choose the registry credential, log in, and pick the image version to deploy." icon="key">
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field label="Registry credential" hint="Public images can be read without a credential.">
          <Select value={credId} onChange={(v) => { setCredId(v); setTags(null); setTag(''); }} label="Registry credential" options={[{ value: '', label: 'No login (public image)' }, ...creds.map((c) => ({ value: String(c.id), label: `${c.name} · ${c.url}` }))]} />
        </Field>
        <button type="button" className={bs} onClick={loadVersions} disabled={!pipe || tagsBusy}>
          {tagsBusy ? <Spinner /> : <I n="key" />}{credId ? 'Log in and load versions' : 'Load versions'}
        </button>
      </div>
      {tagErr && <p role="alert" className="mt-3 text-sm text-critical">{tagErr}</p>}
      {tags && tags.length > 0 && <div className="mt-4 max-w-sm">
        <Field label="Image version" err={errs.tag}>
          <Select value={tag} onChange={setTag} label="Image version" options={[{ value: '', label: 'Choose a version' }, ...tags.slice().reverse().map((t) => ({ value: t, label: t }))]} />
        </Field>
      </div>}
    </Section>

    <Section title="3. Target cluster and manifest" desc="Where the image goes: the cluster, the namespace, and the manifest in the repository that holds the workload." icon="server">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Cluster connection" err={errs.cluster} hint={clusterSel ? `API server: ${clusterSel.server || '—'} · context ${clusterSel.context || '—'}` : undefined}>
          <Select value={clusterId} onChange={setClusterId} label="Cluster connection" options={[{ value: '', label: 'Choose a cluster' }, ...clusters.map((c) => ({ value: String(c.id), label: `${c.name} · ${c.server || c.context}` }))]} />
        </Field>
        <Field label="Namespace" err={errs.namespace}>
          <input className={inp + ' font-mono'} value={namespace} onChange={(e) => setNamespace(e.target.value)} placeholder="default" spellCheck={false} />
        </Field>
        <Field label="Container name" err={errs.container} hint="The container inside the Deployment whose image is replaced.">
          <input className={inp + ' font-mono'} value={container} onChange={(e) => setContainer(e.target.value)} placeholder="web" spellCheck={false} />
        </Field>
        <Field label="Folder in repository" hint="Use . for the repository root.">
          <input className={inp + ' font-mono'} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="." spellCheck={false} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Manifest file path" err={errs.manifest} hint={`Relative to the folder above. The file is patched in a temporary copy; the repository is not changed. Full path: ${folder.trim() || '.'}/${manifestPath.trim() || '…'}`}>
            <input className={inp + ' font-mono'} value={manifestPath} onChange={(e) => setManifestPath(e.target.value)} placeholder="k8s/deployment.yaml" spellCheck={false} />
          </Field>
        </div>
      </div>
    </Section>

    <Section title="4. Deploy" desc="Sets the image in the manifest and applies it to the cluster with kubectl apply." icon="rocket">
      {errs.form && <p role="alert" className="mb-3 text-sm text-critical">{errs.form}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={bp} onClick={deploy} disabled={starting || !!running}>
          {starting || running ? <Spinner /> : <I n="rocket" />}{running ? 'Deployment running…' : 'Deploy to cluster'}
        </button>
        {tag && pipe && <span className="font-mono text-xs text-muted-foreground">{pipe.image}:{tag} → {clusterSel ? clusterSel.name : 'cluster'} / {namespace || 'default'}</span>}
      </div>
    </Section>

    {detail && <DeployLog d={detail} onClose={running ? null : () => setDetail(null)} />}

    <Section title="Recent deployments" icon="hist">
      <div className="-m-5">
        <ErrBox err={history.err} />
        {history.loading ? <Table head={['ID', 'Image', 'Namespace', 'Status', 'Started']} loading rows={3} />
          : !(history.data || []).length ? <Empty icon="hist" title="No deployments yet">Deployments you start appear here with their status and logs.</Empty>
          : <Table head={['ID', 'Image', 'Namespace', 'Status', 'Started', '']}>
            {(history.data || []).map((d) => <tr key={d.id} className="hover:bg-muted/40">
              <Td c="font-mono text-xs">#{d.id}</Td>
              <Td c="font-mono text-xs break-all">{d.imageRef}</Td>
              <Td c="font-mono text-xs">{d.namespace || '—'}</Td>
              <Td><Badge s={d.status} /></Td>
              <Td c="text-muted-foreground">{fmtDate(d.createdAt)}</Td>
              <Td><button className={bs} onClick={() => openHistoryItem(d.id)}><I n="hist" />Log</button></Td>
            </tr>)}
          </Table>}
      </div>
    </Section>
  </div>;
}

export function DeploymentHistory({ toast }) {
  const list = useApi('/deployments');
  const [open, setOpen] = useState(null);
  const view = async (id) => {
    try { setOpen(await api(`/deployments/${id}`)); }
    catch (e) { toast.error(e.message, { title: 'Could not load the log' }); }
  };
  const rows = list.data || [];
  return <div className="space-y-5">
    <ErrBox err={list.err} />
    {open && <DeployLog d={open} onClose={() => setOpen(null)} />}
    <Section title="Deployment history" desc="Every deployment with its status and log." icon="hist">
      <div className="-m-5">
        {list.loading ? <Table head={['ID', 'Image', 'Namespace', 'Manifest', 'Status', 'Started']} loading rows={4} />
          : !rows.length ? <Empty icon="hist" title="No deployments yet">Start one from the Deployments page.</Empty>
          : <Table head={['ID', 'Image', 'Namespace', 'Manifest', 'Status', 'Started', '']}>
            {rows.map((d) => <tr key={d.id} className="hover:bg-muted/40">
              <Td c="font-mono text-xs">#{d.id}</Td>
              <Td c="font-mono text-xs break-all">{d.imageRef}</Td>
              <Td c="font-mono text-xs">{d.namespace || '—'}</Td>
              <Td c="font-mono text-xs break-all">{d.manifestPath || '—'}</Td>
              <Td><Badge s={d.status} /></Td>
              <Td c="text-muted-foreground">{fmtDate(d.createdAt)}</Td>
              <Td><button className={bs} onClick={() => view(d.id)}><I n="hist" />Log</button></Td>
            </tr>)}
          </Table>}
      </div>
    </Section>
  </div>;
}
