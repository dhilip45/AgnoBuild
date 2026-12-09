import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, API_BASE, fmtDate, fmtDur, getToken, stream, useApi } from './api.js';
import {
  Badge, card, ConfirmDialog, Empty, ErrBox, Field, I, ib, inp, LogModal, Modal,
  Progress, Section, Select, Spinner, Switch, ta, Table, Td, Term, bp, bs, bgh,
} from './ui.jsx';
import {
  DockerImageSection, GitRepoSection, PreCommandSection,
  SourceConfigSection, useBuildForm, validateBuildFields,
} from './BuildForm.jsx';

const BUILD_TYPES = ['Frontend', 'Backend', 'Full Stack'];
const short = (u) => String(u || '').replace(/^(https:\/\/|git@)[^/:]+[/:]/, '').replace(/\.git$/, '');

const STAGE_ICON = {
  Pending: <span className="inline-block size-2.5 rounded-full bg-muted-foreground/40" aria-hidden="true" />,
  Running: <Spinner s={16} />,
  Success: <I n="ok" s={17} c="text-healthy" />,
  Failed: <I n="fail" s={17} c="text-critical" />,
  Skipped: <I n="skip" s={15} c="text-muted-foreground" />,
};

const fmtMs = (ms) => {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
};


// Four compact visual groups. The backend stages remain unchanged.
const PIPELINE_GROUPS = [
  {
    id: 'git',
    name: 'Git Checkout',
    icon: 'git',
    keywords: ['git clone', 'branch checkout', 'repository validation', 'git checkout'],
  },
  {
    id: 'prebuild',
    name: 'Pre-Command',
    icon: 'terminal',
    keywords: ['pre-command', 'pre command', 'prebuild', 'pre-build', 'dockerfile validation', 'build configuration validation'],
  },
  {
    id: 'build',
    name: 'Docker Build',
    icon: 'docker',
    keywords: ['docker image build', 'image build verification', 'image verification', 'trivy', 'security scan'],
  },
  {
    id: 'registration',
    name: 'Image Registration',
    icon: 'image',
    keywords: ['image registration', 'register image', 'test execution'],
  },
];

const normalizedStageStatus = (status) => {
  const value = String(status || 'Pending').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['success', 'completed', 'complete', 'passed'].includes(value)) return 'Success';
  if (['running', 'in_progress', 'processing'].includes(value)) return 'Running';
  if (['failed', 'failure', 'error'].includes(value)) return 'Failed';
  if (value === 'skipped') return 'Skipped';
  if (['cancelled', 'canceled'].includes(value)) return 'Cancelled';
  return 'Pending';
};

const getPipelineGroupId = (stage) => {
  const name = String(stage.stage_name || '').trim().toLowerCase();

  // "Final Pipeline Result" is an execution summary, not a real operation.
  // Keep it out of the four stage groups so an overall failed result cannot
  // incorrectly make Image Registration appear to have failed.
  if (name.includes('final pipeline result') || name === 'pipeline result') return null;

  const matched = PIPELINE_GROUPS.find((group) =>
    group.keywords.some((keyword) => name.includes(keyword))
  );
  return matched?.id || null;
};

const getPipelineGroupStatus = (operations) => {
  if (!operations.length) return 'Pending';

  const statuses = operations.map((stage) => normalizedStageStatus(stage.status));

  if (statuses.includes('Failed')) return 'Failed';
  if (statuses.includes('Cancelled')) return 'Cancelled';
  if (statuses.includes('Running')) return 'Running';

  // A group is complete only after every operation assigned to it is terminal.
  if (statuses.every((status) => status === 'Success' || status === 'Skipped')) {
    return statuses.every((status) => status === 'Skipped') ? 'Skipped' : 'Success';
  }

  return 'Pending';
};

const PIPELINE_STATUS_STYLE = {
  Success: { chip: 'border-healthy/30 bg-healthy/10 text-healthy', icon: 'bg-healthy text-white', line: 'bg-healthy' },
  Running: { chip: 'border-primary/30 bg-primary/10 text-primary', icon: 'bg-primary text-primary-foreground', line: 'bg-primary' },
  Failed: { chip: 'border-critical/30 bg-critical/10 text-critical', icon: 'bg-critical text-white', line: 'bg-critical' },
  Cancelled: { chip: 'border-warning/30 bg-warning/10 text-warning', icon: 'bg-warning text-white', line: 'bg-warning' },
  Skipped: { chip: 'border-muted-foreground/20 bg-muted text-muted-foreground', icon: 'bg-muted-foreground/60 text-white', line: 'bg-muted-foreground/40' },
  Pending: { chip: 'border-border bg-muted/50 text-muted-foreground', icon: 'bg-muted-foreground/30 text-white', line: 'bg-border' },
};

const PIPELINE_STATUS_ICON = {
  Success: 'ok', Running: 'refresh', Failed: 'fail', Cancelled: 'fail', Pending: 'clock',
};

// ---- Run notifications ----
// After "Run Pipeline" starts, a loading toast stays on screen until the run reaches a final state, then it is
// updated to success, failed or cancelled. The watcher lives outside React state, so the result still appears
// if the person navigates to another page while the pipeline is running.
const TERMINAL_STATUSES = ['Success', 'Failed', 'Cancelled'];
const watchedExecutions = new Set();

const describeFailure = (detail) => {
  const stages = detail?.stages || [];
  const bad = stages.find((s) => normalizedStageStatus(s.status) === 'Failed');
  const group = bad && PIPELINE_GROUPS.find((g) => g.id === getPipelineGroupId(bad));
  return {
    stage: group?.name || bad?.stage_name || 'Pipeline',
    reason: bad?.error_message || bad?.message || detail?.execution?.error_message || 'See execution logs for details.',
  };
};

function watchExecution({ executionId, pipelineName, toastId, toast }) {
  if (watchedExecutions.has(executionId)) return;
  watchedExecutions.add(executionId);

  const finish = (detail) => {
    const ex = detail.execution;
    const status = normalizedStageStatus(ex.status);
    const name = ex.pipeline_name || pipelineName;
    const label = `Execution #${executionId}`;

    if (status === 'Success') {
      toast.update(toastId, `${name} finished every stage in ${fmtDur(ex.duration_s)}.`, 'success', { title: `${label} succeeded` });
    } else if (status === 'Cancelled') {
      toast.update(toastId, `${name} was cancelled before it finished.`, 'warning', { title: `${label} cancelled` });
    } else {
      const f = describeFailure(detail);
      toast.update(toastId, `${f.stage}: ${f.reason}`, 'error', { title: `${label} failed`, duration: 10000 });
    }
  };

  const poll = async () => {
    try {
      const d = await api(`/executions/${executionId}`, { quiet: true });
      if (d?.execution && TERMINAL_STATUSES.includes(normalizedStageStatus(d.execution.status))) {
        watchedExecutions.delete(executionId);
        finish(d);
        return;
      }
    } catch {
      // The server may be briefly unreachable; keep trying until the run reports a final state.
    }
    window.setTimeout(poll, 2000);
  };
  window.setTimeout(poll, 1500);
}

// ---- PipelineStageTrack:start ----
// Horizontal "Jenkins / GitHub Actions" style stage track. Purely visual: it only renders the grouped stage
// statuses it is given (Success / Running / Failed / Cancelled / Skipped / Pending). It never invents progress.
//
// Branching: when a group's operations carry the same non-empty `parallel_group` (or `branch_group`) value,
// those operations are drawn as branches below the main line (first branch sits on the line, the others below it).
// A parent may also pass `group.branches = [{ id, name, status }]`. The current backend sends neither, so today
// the track shows the four stages on one line; branches appear automatically when the backend reports them.
const TRACK_MAIN_Y = 40;     // px from the top of the track to the centre of the main line
const TRACK_LANE = 56;       // px between the main line and each branch lane
const TRACK_NODE = {
  Success: 'bg-healthy text-white',
  Failed: 'bg-critical text-white',
  Cancelled: 'bg-warning text-white',
  Skipped: 'bg-muted-foreground/45 text-white',
  Pending: 'bg-muted-foreground/35 text-white',
};
const TRACK_EDGE = {
  Success: 'border-healthy', Running: 'border-primary', Failed: 'border-critical',
  Cancelled: 'border-warning', Skipped: 'border-muted-foreground/40', Pending: 'border-muted-foreground/35',
};
const trackCx = (...a) => a.filter(Boolean).join(' ');

function trackBranches(group) {
  if (Array.isArray(group.branches) && group.branches.length > 1) return group.branches;
  const ops = group.operations || [];
  const tag = (o) => o.parallel_group || o.branch_group || null;
  const first = ops.map(tag).find(Boolean);
  const lanes = first ? ops.filter((o) => tag(o) === first) : [];
  return lanes.length > 1
    ? lanes.map((o, i) => ({ id: o.stage_key || `${group.id}-${i}`, name: String(o.stage_name || `Branch ${i + 1}`), status: normalizedStageStatus(o.status) }))
    : [];
}

function TrackNode({ status, selected, label }) {
  const svg = 'size-3.5';
  return (
    // the card-coloured backing keeps the line from showing through translucent (pending / skipped) nodes
    <span role="img" aria-label={label} className={trackCx('grid size-6 place-items-center rounded-full bg-card transition-shadow duration-300', selected && 'ring-[3px] ring-foreground/20 ring-offset-2 ring-offset-card')}>
      <span className={trackCx('grid size-full place-items-center rounded-full transition-colors duration-500', status === 'Running' ? 'text-primary' : TRACK_NODE[status] || TRACK_NODE.Pending)}>
        {status === 'Running' ? (
          <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
            <g className="animate-spin" style={{ transformOrigin: '12px 12px' }}>
              <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray="16 60" />
            </g>
          </svg>
        ) : status === 'Success' ? (
          <svg viewBox="0 0 24 24" className={svg} fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        ) : status === 'Failed' ? (
          <svg viewBox="0 0 24 24" className={svg} fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
        ) : status === 'Cancelled' || status === 'Skipped' ? (
          <svg viewBox="0 0 24 24" className={svg} fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" aria-hidden="true"><path d="M7 12h10" /></svg>
        ) : null}
      </span>
    </span>
  );
}

function PipelineStageTrack({ groups, selectedId, onSelect }) {
  const n = groups.length;
  const W = n + 1;                                              // grid weights: 0.5 (start) + n stages + 0.5 (end)
  const pos = (k) => (k <= 0 ? 0 : k > n ? 1 : (k - 0.25) / (n + 0.5));   // position of node k along the line, 0..1
  const pct = (v) => `${(v * 100).toFixed(3)}%`;

  // Progress comes from the real statuses: leading completed stages fill the line, then the first unfinished one decides the next segment.
  let done = 0;
  while (done < n && ['Success', 'Skipped'].includes(groups[done].status)) done += 1;
  const next = groups[done];
  const tail = next && ['Running', 'Failed', 'Cancelled'].includes(next.status) ? next.status : null;
  const fillTo = done >= n ? 1 : pos(done);
  const segFrom = pos(done), segTo = pos(done + 1);

  const lanesOf = groups.map(trackBranches);
  const maxLanes = Math.max(1, ...lanesOf.map((l) => l.length));
  const height = maxLanes > 1 ? TRACK_MAIN_Y + (maxLanes - 1) * TRACK_LANE + 12 + 6 + 20 + 4 : TRACK_MAIN_Y + 12 + 6;
  const endDot = 'absolute left-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-card after:block after:size-full after:rounded-full after:bg-muted-foreground/45';
  const edgeLabel = 'absolute inset-x-0 top-0 h-5 text-center text-[12.5px] leading-5 text-muted-foreground';

  return (
    <div className="overflow-x-auto pb-1">
      <div className="relative min-w-[600px] px-1" role="list" aria-label="Pipeline stages" style={{ height }}>
        {/* the continuous line: grey track, green progress, and the segment towards the running / failed stage */}
        <div className="pointer-events-none absolute h-[3px] -translate-y-1/2 rounded-full bg-muted-foreground/30" style={{ top: TRACK_MAIN_Y, left: pct(0.25 / W), right: pct(1 - (n + 0.75) / W) }}>
          <div className="absolute inset-y-0 left-0 rounded-full bg-healthy transition-[width] duration-700 ease-out" style={{ width: pct(fillTo) }} />
          {tail && (
            <div
              className={trackCx('absolute inset-y-0 overflow-hidden rounded-full transition-[left,width] duration-700 ease-out',
                tail === 'Running' ? 'bg-primary/30' : tail === 'Failed' ? 'bg-critical' : 'bg-warning')}
              style={{ left: pct(segFrom), width: pct(Math.max(0, segTo - segFrom)) }}
            >
              {tail === 'Running' && <div className="absolute inset-y-0 left-0 w-1/2 animate-indeterminate rounded-full bg-gradient-to-r from-transparent via-primary to-transparent" />}
            </div>
          )}
        </div>

        <div className="relative grid" style={{ gridTemplateColumns: `0.5fr repeat(${n}, 1fr) 0.5fr` }}>
          <div role="presentation" className="relative" style={{ height }}>
            <span className={edgeLabel}>Start</span><span className={endDot} style={{ top: TRACK_MAIN_Y }} />
          </div>

          {groups.map((group, i) => {
            const lanes = lanesOf[i];
            const status = group.status;
            const selected = selectedId === group.id;
            const main = lanes.length ? lanes[0].status : status;
            return (
              <div key={group.id} role="listitem" className="relative" style={{ height }}>
                <button
                  type="button"
                  onClick={() => onSelect(group.id)}
                  aria-pressed={selected}
                  aria-label={`${group.name}: ${status}`}
                  title={`${group.name} · ${status}`}
                  className="group absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className={trackCx('absolute inset-x-0 top-0 h-5 truncate px-1 text-center text-[12.5px] leading-5 transition-colors',
                    selected ? 'font-semibold text-foreground' : status === 'Failed' ? 'text-critical' : status === 'Running' ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground')}>
                    {group.name}
                  </span>
                  <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 transition-transform duration-200 group-hover:scale-110" style={{ top: TRACK_MAIN_Y }}>
                    <TrackNode status={main} selected={selected} label={`${group.name}: ${status}`} />
                  </span>

                  {lanes.map((b, li) => {
                    const y = TRACK_MAIN_Y + li * TRACK_LANE;
                    return (
                      <React.Fragment key={b.id}>
                        {li > 0 && (
                          <>
                            {/* elbows leave the main line, run down to this lane and meet the branch node */}
                            <span aria-hidden="true" className={trackCx('absolute rounded-bl-2xl border-b-[3px] border-l-[3px] transition-colors duration-500', TRACK_EDGE[b.status] || TRACK_EDGE.Pending)}
                              style={{ left: '12%', width: 'calc(38% - 12px)', top: TRACK_MAIN_Y - 1.5, height: li * TRACK_LANE + 3 }} />
                            <span aria-hidden="true" className={trackCx('absolute rounded-br-2xl border-b-[3px] border-r-[3px] transition-colors duration-500', TRACK_EDGE[b.status] || TRACK_EDGE.Pending)}
                              style={{ right: '12%', width: 'calc(38% - 12px)', top: TRACK_MAIN_Y - 1.5, height: li * TRACK_LANE + 3 }} />
                            <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2" style={{ top: y }}>
                              <TrackNode status={b.status} label={`${b.name}: ${b.status}`} />
                            </span>
                          </>
                        )}
                        <span title={b.name} className={trackCx('absolute truncate text-center text-[11.5px] leading-5', li === 0 && selected ? 'font-semibold text-foreground' : 'text-muted-foreground')} style={{ top: y + 18, left: '16%', right: '16%' }}>{b.name}</span>
                      </React.Fragment>
                    );
                  })}
                </button>
              </div>
            );
          })}

          <div role="presentation" className="relative" style={{ height }}>
            <span className={edgeLabel}>End</span><span className={endDot} style={{ top: TRACK_MAIN_Y }} />
          </div>
        </div>
      </div>
    </div>
  );
}
// ---- PipelineStageTrack:end ----

function PipelineForm({ initial, ports, toast, onSaved, onCancel }) {
  const isEdit = Boolean(initial?.id);
  const [name, setName] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [testsEnabled, setTestsEnabled] = useState(Boolean(initial?.testsEnabled));
  const [testCommand, setTestCommand] = useState(initial?.testCommand || '');
  const [testTimeout, setTestTimeout] = useState(initial?.testTimeout ? String(initial.testTimeout) : '');
  const [testConfig, setTestConfig] = useState(initial?.testConfig || '');
  const [pushOn, setPushOn] = useState(initial?.registryMode ? initial.registryMode !== 'none' : false);
  const [visibility, setVisibility] = useState(initial?.registryMode === 'private' ? 'private' : 'public');
  const [credId, setCredId] = useState(initial?.credentialId ? String(initial.credentialId) : '');
  const credList = useApi('/credentials').data || [];
  const [saving, setSaving] = useState(false);

  const { f, set, edited, setEdited, err, setErr, repo, imgAuto, pick, inspect, addPre, envKeys, preCommands } = useBuildForm({ initial, ports });
  const credName = (credList.find((c) => String(c.id) === credId) || {}).name;

  const validate = () => {
    const { e } = validateBuildFields(f, { requireToken: !isEdit || !initial?.hasToken });
    if (!name.trim()) e.name = 'Pipeline name is required.';
    else if (name.trim().length > 120) e.name = 'Pipeline name must be 120 characters or fewer.';
    if (testTimeout.trim()) {
      const n = Number(testTimeout);
      if (!Number.isInteger(n) || n < 5 || n > 3600) e.testTimeout = 'Test timeout must be 5–3600 seconds.';
    }
    if (testCommand.includes('\n')) e.testCommand = 'Test command must be a single line.';
    if (pushOn && visibility === 'private' && !credId) e.credential = 'A private registry needs a registry credential.';
    setErr(e);
    return !Object.keys(e).length;
  };

  const save = async (ev) => {
    ev?.preventDefault();
    if (!validate()) {
      toast.warning('Fix the highlighted fields before saving the pipeline.', { title: 'Check the form' });
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: name.trim(),
        description: description.trim(),
        url: f.url,
        branch: f.branch,
        authType: f.auth,
        token: f.auth === 'token' && f.token ? f.token : undefined,
        folder: f.folder,
        dockerfile: f.dockerfile,
        context: f.context,
        image: f.image,
        tag: f.tag,
        buildArgs: f.args.split('\n').map((s) => s.trim()).filter(Boolean),
        envKeys,
        preCommands,
        registryMode: pushOn ? visibility : 'none',
        credentialId: pushOn && credId ? Number(credId) : null,
        testsEnabled,
        testCommand: testCommand.trim(),
        testTimeout: testTimeout.trim() ? Number(testTimeout) : null,
        testConfig: testConfig.trim(),
      };
      const saved = await api(isEdit ? `/pipelines/${initial.id}` : '/pipelines', { method: isEdit ? 'PUT' : 'POST', body });
      toast.success(`Pipeline "${saved.name}" saved. Click Create Pipeline in the table when ready to run.`, { title: isEdit ? 'Pipeline updated' : 'Pipeline saved' });
      onSaved(saved);
    } catch (e) {
      toast.error(e.message, { title: 'Could not save pipeline' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className={bs} onClick={onCancel}><I n="back" s={15} /> Back to Pipelines</button>
      </div>

      <Section icon="pipeline" title="Pipeline information" desc="Name and description of this pipeline.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Pipeline Name" err={err.name}>
            <input className={inp} placeholder="e.g. Web Frontend CI" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Description (optional)">
              <textarea rows="2" className={ta} placeholder="Optional notes about what this pipeline builds and tests" value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
          </div>
        </div>
      </Section>

      <GitRepoSection
        f={f} set={set} err={err} repo={repo} imgAuto={imgAuto} inspect={inspect}
        tokenHint={isEdit && initial?.hasToken ? 'Token already saved (leave blank to keep, or enter a new one to replace).' : 'Optional for private HTTPS repos; encrypted at rest on the server.'}
      />

      <SourceConfigSection f={f} set={set} edited={edited} setEdited={setEdited} err={err} repo={repo} pick={pick} showFolderPresets />

      <DockerImageSection f={f} set={set} err={err} imgAuto={imgAuto} />

      <Section
        icon="box"
        title="Registry push"
        desc="Send the built image to a registry after it is built. A private registry needs a credential from Registry Credentials; a public registry can be used with or without one."
        right={
          <div className="flex items-center gap-2.5 text-xs font-medium">
            <span className="text-muted-foreground">{pushOn ? 'Push enabled' : 'Not pushed'}</span>
            <Switch checked={pushOn} onChange={setPushOn} label="Push image to registry" />
          </div>
        }
      >
        {!pushOn ? (
          <p className="text-sm text-muted-foreground">The image stays on this server. Turn this on to push it to a registry after the build.</p>
        ) : (
          <div className="grid animate-fade-in gap-4 sm:grid-cols-2">
            <Field label="Registry type">
              <Select
                value={visibility}
                onChange={setVisibility}
                label="Registry type"
                options={[{ value: 'public', label: 'Public registry (credential optional)' }, { value: 'private', label: 'Private registry (credential required)' }]}
              />
            </Field>
            <Field
              label={visibility === 'private' ? 'Registry credential' : 'Registry credential (optional)'}
              err={err.credential}
              hint={visibility === 'private' ? undefined : 'Leave empty to push without logging in.'}
            >
              <Select
                value={credId}
                onChange={(v) => { setCredId(v); setErr((o) => ({ ...o, credential: undefined })); }}
                label="Registry credential"
                options={[
                  { value: '', label: visibility === 'private' ? 'Choose a credential' : 'No login (anonymous push)' },
                  ...credList.map((c) => ({ value: String(c.id), label: `${c.name} · ${c.url}` })),
                ]}
              />
            </Field>
            {!credList.length && <p className="text-xs text-muted-foreground sm:col-span-2">No registry credentials saved yet. Add one on the Registry Credentials page.</p>}
          </div>
        )}
      </Section>

      <PreCommandSection f={f} set={set} err={err} repo={repo} addPre={addPre} />

      <Section
        icon="test"
        title="Optional test configuration"
        desc="Test cases are optional. You can save and run a pipeline without configuring tests."
        right={
          <div className="flex items-center gap-2.5 text-xs font-medium">
            <span className="text-muted-foreground">{testsEnabled ? 'Enabled' : 'Disabled'}</span>
            <Switch checked={testsEnabled} onChange={setTestsEnabled} label="Enable Test Cases" />
          </div>
        }
      >
        {!testsEnabled ? (
          <p className="text-sm text-muted-foreground">
            Test Execution will be marked as <span className="font-medium text-foreground">Skipped</span> during pipeline runs. Toggle <span className="font-medium text-foreground">Enable Test Cases</span> above if you want to run a test suite.
          </p>
        ) : (
          <div className="grid animate-fade-in gap-4 sm:grid-cols-2">
            <Field label="Test command (optional)" err={err.testCommand} hint="Runs inside the cloned repository after the image is built.">
              <input className={inp + ' font-mono text-xs'} placeholder="npm test" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} />
            </Field>
            <Field label="Test timeout in seconds (optional)" err={err.testTimeout} hint="Defaults to 300s if left blank.">
              <input className={inp} inputMode="numeric" placeholder="300" value={testTimeout} onChange={(e) => setTestTimeout(e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Test configuration (optional)" hint='Optional working directory or notes, e.g. cwd: client or {"cwd":"server"}'>
                <textarea rows="2" className={ta + ' font-mono text-xs'} placeholder="cwd: ." value={testConfig} onChange={(e) => setTestConfig(e.target.value)} />
              </Field>
            </div>
          </div>
        )}
      </Section>

      <Section icon="info" title="Pipeline summary" desc="Saving stores the configuration without starting execution.">
        <dl className="grid gap-x-6 gap-y-2.5 text-sm sm:grid-cols-2">
          <div className="grid grid-cols-3 gap-2"><dt className="text-muted-foreground">Name</dt><dd className="col-span-2 truncate font-medium">{name.trim() || '—'}</dd></div>
          <div className="grid grid-cols-3 gap-2"><dt className="text-muted-foreground">Repository</dt><dd className="col-span-2 truncate font-mono text-xs" title={f.url}>{f.url ? short(f.url) : '—'}</dd></div>
          <div className="grid grid-cols-3 gap-2"><dt className="text-muted-foreground">Branch</dt><dd className="col-span-2 font-mono text-xs">{f.branch || '—'}</dd></div>
          <div className="grid grid-cols-3 gap-2"><dt className="text-muted-foreground">Folder</dt><dd className="col-span-2">{f.folder} <span className="font-mono text-xs text-muted-foreground">({f.context || '.'})</span></dd></div>
          <div className="grid grid-cols-3 gap-2"><dt className="text-muted-foreground">Image</dt><dd className="col-span-2 truncate font-mono text-xs">{f.image ? `${f.image}:${f.tag || 'latest'}` : '—'}</dd></div>
          <div className="grid grid-cols-3 gap-2"><dt className="text-muted-foreground">Registry</dt><dd className="col-span-2">{pushOn ? `${visibility === 'private' ? 'Private' : 'Public'} · ${credName || 'no login'}` : 'Not pushed'}</dd></div>
          <div className="grid grid-cols-3 gap-2">
            <dt className="text-muted-foreground">Test cases</dt>
            <dd className="col-span-2"><Badge s={testsEnabled ? 'Ready' : 'Skipped'} />{testsEnabled && testCommand.trim() && <span className="ml-2 font-mono text-xs text-muted-foreground">{testCommand.trim()}</span>}</dd>
          </div>
        </dl>
      </Section>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button type="button" className={bs} onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className={bp} disabled={saving}>
          {saving ? <Spinner s={15} /> : <I n="check" s={15} />}
          {isEdit ? 'Update Pipeline' : 'Save Pipeline'}
        </button>
      </div>
    </form>
  );
}

function PipelineExecutionScreen({ executionId, onBack, onHistory, toast }) {
  const [detail, setDetail] = useState(null);
  const [err, setErr] = useState('');
  const [logs, setLogs] = useState([]);
  const [cancelling, setCancelling] = useState(false);
  const [tick, setTick] = useState(0);
  const [selectedStageId, setSelectedStageId] = useState('git');
  const esRef = useRef(null);

  const loadDetail = useCallback(async () => {
    try {
      const d = await api(`/executions/${executionId}`, { quiet: true });
      setDetail(d);
      setErr('');
      return d;
    } catch (e) {
      setErr(e.message);
      return null;
    }
  }, [executionId]);

  useEffect(() => {
    let active = true;
    setLogs([]);
    loadDetail();

    const t = getToken();
    const es = new EventSource(`${API_BASE}/executions/${executionId}/logs${t ? `?token=${encodeURIComponent(t)}` : ''}`);
    esRef.current = es;
    es.onmessage = (e) => {
      try {
        const { line } = JSON.parse(e.data);
        if (active && line !== undefined) setLogs((prev) => [...prev, line]);
      } catch { /* ignore malformed chunk */ }
    };
    es.addEventListener('stage', () => {
      if (active) loadDetail();
    });
    es.addEventListener('end', () => {
      es.close();
      if (active) loadDetail();
    });
    es.onerror = () => {
      es.close();
    };

    const poll = setInterval(async () => {
      const d = await loadDetail();
      if (d?.execution?.status && d.execution.status !== 'Running') clearInterval(poll);
    }, 2000);

    return () => {
      active = false;
      es.close();
      clearInterval(poll);
    };
  }, [executionId, loadDetail]);

  const exec = detail?.execution;
  const stages = detail?.stages || [];
  const groupedStages = useMemo(() => PIPELINE_GROUPS.map((group) => {
    const operations = stages.filter((stage) => getPipelineGroupId(stage) === group.id);
    return { ...group, operations, status: getPipelineGroupStatus(operations) };
  }), [stages]);
  const selectedStage = groupedStages.find((group) => group.id === selectedStageId) || groupedStages[0];
  const completedStages = groupedStages.filter((group) => ['Success', 'Skipped'].includes(group.status)).length;
  const failedGroup = groupedStages.find((group) => group.status === 'Failed');
  const testResult = detail?.testResult;
  const isRunning = exec?.status === 'Running';

  useEffect(() => {
    if (!isRunning) return undefined;
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [isRunning]);

  const elapsedSec = useMemo(() => {
    if (!exec) return null;
    if (exec.duration_s != null && !isRunning) return exec.duration_s;
    if (!exec.started_at) return null;
    return Math.max(0, Math.round((Date.now() - new Date(exec.started_at).getTime()) / 1000));
  }, [exec, isRunning, tick]); // eslint-disable-line

  const cancel = async () => {
    setCancelling(true);
    try {
      await api(`/executions/${executionId}/cancel`, { method: 'POST' });
      toast.info('Cancellation requested…', { title: `Execution #${executionId}` });
      loadDetail();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setCancelling(false);
    }
  };


  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={bs} onClick={onBack}><I n="back" s={15} /> Back to Pipelines</button>
          <button type="button" className={bgh} onClick={onHistory}><I n="hist" s={15} /> Execution History</button>
        </div>
        {isRunning && (
          <button type="button" className="inline-flex h-9 items-center gap-2 rounded-lg border border-critical/30 bg-critical/10 px-3.5 text-sm font-medium text-critical hover:bg-critical/15 disabled:opacity-50" onClick={cancel} disabled={cancelling}>
            {cancelling ? <Spinner s={14} /> : <I n="stop" s={14} />} Cancel Execution
          </button>
        )}
      </div>

      <ErrBox err={err} />

      {/* Pipeline Header */}
      <Section
        icon="pipeline"
        title={exec ? `${exec.pipeline_name} · Execution #${exec.id}` : `Execution #${executionId}`}
        desc={exec ? `${exec.image}:${exec.tag}` : 'Loading pipeline execution details…'}
        right={exec && <Badge s={exec.status} />}
      >
        {!exec ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner s={16} /> Loading execution status…</div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-sm">
              <div>
                <div className="text-xs text-muted-foreground">Repository</div>
                <div className="mt-0.5 font-mono text-xs truncate" title={exec.url}>{short(exec.repo || exec.url)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Branch</div>
                <div className="mt-0.5 font-mono text-xs">{exec.branch}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Execution ID</div>
                <div className="mt-0.5 font-mono text-xs">#{exec.id}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Started At</div>
                <div className="mt-0.5 text-xs">{fmtDate(exec.started_at)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Duration</div>
                <div className="mt-0.5 font-mono text-xs">{fmtDur(elapsedSec)}</div>
              </div>
            </div>

            {/* Four-stage sequential pipeline tracker */}
            <div className="rounded-xl border bg-surface/60 p-3.5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">Pipeline stages</div>
                  <div className="text-xs text-muted-foreground">
                    Each stage runs until its operations finish, then the next stage starts.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono text-muted-foreground">{completedStages}/4 completed</span>
                  <Badge s={exec.status} />
                </div>
              </div>

              <PipelineStageTrack groups={groupedStages} selectedId={selectedStage?.id} onSelect={setSelectedStageId} />

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-2 font-medium">
                  {isRunning && <Spinner s={13} />}
                  {isRunning
                    ? `Running stage: ${groupedStages.find((group) => group.status === 'Running')?.name || stages.find((stage) => normalizedStageStatus(stage.status) === 'Running')?.stage_name || 'Initializing…'}`
                    : exec.status === 'Success'
                      ? 'All pipeline stages completed successfully'
                      : exec.status === 'Cancelled'
                        ? 'Pipeline execution was cancelled'
                        : failedGroup?.name
                          ? `${failedGroup.name} failed: ${stages.find((stage) => getPipelineGroupId(stage) === failedGroup.id && normalizedStageStatus(stage.status) === 'Failed')?.error_message || exec.error_message || 'See execution logs for details.'}`
                          : exec.error_message || 'Pipeline execution failed'}
                </span>
                {exec.progress != null && <span className="font-mono text-muted-foreground">{exec.progress}%</span>}
              </div>
            </div>
          </div>
        )}
      </Section>

      <div className="grid xl:grid-cols-5 gap-4 items-start">
        {/* Selected stage operation details */}
        <div className="xl:col-span-2 space-y-4">
          <Section
            icon="activity"
            title={selectedStage ? selectedStage.name : 'Stage details'}
            desc="Select a stage above to inspect its individual operations."
            right={selectedStage && <Badge s={selectedStage.status} />}
          >
            {!selectedStage || !selectedStage.operations.length ? (
              <div className="rounded-lg border bg-surface/60 p-3 text-xs text-muted-foreground">
                No operations have been reported for this stage yet.
              </div>
            ) : (
              <ol className="space-y-2">
                {selectedStage.operations.map((st, index) => {
                  const status = normalizedStageStatus(st.status);
                  return (
                    <li key={st.stage_key || `${selectedStage.id}-${index}`} className="rounded-lg border bg-surface/60 p-3">
                      <div className="flex items-start gap-2.5">
                        <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
                          {status === 'Running' ? <Spinner s={15} /> : STAGE_ICON[status] || STAGE_ICON.Pending}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium">{st.stage_order}. {st.stage_name}</span>
                            <div className="flex shrink-0 items-center gap-2">
                              {st.duration_ms != null && <span className="font-mono text-[10px] text-muted-foreground">{fmtMs(st.duration_ms)}</span>}
                              <Badge s={status} />
                            </div>
                          </div>
                          {st.message && (
                            <p className={`mt-1 break-words text-xs ${status === 'Failed' ? 'text-critical' : 'text-muted-foreground'}`}>
                              {st.message}
                            </p>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {selectedStage?.status === 'Failed' && (
              <div className="mt-3 rounded-lg border border-critical/30 bg-critical/5 p-3 text-xs text-critical">
                <strong>{selectedStage.name} failed.</strong>{' '}
                {selectedStage.operations.find((stage) => normalizedStageStatus(stage.status) === 'Failed')?.message || exec.error_message || 'Check execution logs for the failure reason.'}
              </div>
            )}
          </Section>

          {/* Optional Test Execution Results */}
          <Section icon="test" title="Test execution summary" right={testResult && <Badge s={testResult.status} />}>
            {!testResult || !testResult.enabled ? (
              <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
                <I n="skip" s={16} />
                <span>Test cases are not enabled for this pipeline. The Test Execution stage was skipped.</span>
              </div>
            ) : (
              <div className="space-y-3">
                {testResult.test_command && (
                  <div className="rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs break-all">$ {testResult.test_command}</div>
                )}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border bg-surface/60 p-2.5">
                    <div className="text-[11px] text-muted-foreground">Total Tests</div>
                    <div className="mt-0.5 text-lg font-semibold font-mono">{testResult.total_tests ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border bg-surface/60 p-2.5">
                    <div className="text-[11px] text-muted-foreground">Total Runs</div>
                    <div className="mt-0.5 text-lg font-semibold font-mono">{testResult.total_runs ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border bg-surface/60 p-2.5">
                    <div className="text-[11px] text-muted-foreground">Duration</div>
                    <div className="mt-0.5 text-lg font-semibold font-mono">{fmtMs(testResult.duration_ms)}</div>
                  </div>
                  <div className="rounded-lg border border-healthy/25 bg-healthy/5 p-2.5">
                    <div className="text-[11px] text-healthy">Passed</div>
                    <div className="mt-0.5 text-lg font-semibold font-mono text-healthy">{testResult.passed_tests ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border border-critical/25 bg-critical/5 p-2.5">
                    <div className="text-[11px] text-critical">Failed</div>
                    <div className="mt-0.5 text-lg font-semibold font-mono text-critical">{testResult.failed_tests ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border bg-surface/60 p-2.5">
                    <div className="text-[11px] text-muted-foreground">Skipped</div>
                    <div className="mt-0.5 text-lg font-semibold font-mono">{testResult.skipped_tests ?? '—'}</div>
                  </div>
                </div>
                {testResult.failed_details && (
                  <div className="rounded-lg border border-critical/30 bg-critical/5 p-3">
                    <div className="mb-1 text-xs font-semibold text-critical">Failed stage details</div>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-critical">{testResult.failed_details}</pre>
                  </div>
                )}
              </div>
            )}
          </Section>
        </div>

        {/* Live Logs */}
        <div className="xl:col-span-3">
          <Section icon="term" title="Execution logs" desc="Live output streamed from Git, Docker build, and optional test execution.">
            <Term lines={logs} h="h-[34rem]" />
          </Section>
        </div>
      </div>
    </div>
  );
}

function ExecutionHistoryView({ initialPipelineId, onViewExecution, onClearFilter }) {
  const [filterPid, setFilterPid] = useState(initialPipelineId ? String(initialPipelineId) : '');
  const [logExec, setLogExec] = useState(null);
  const pipelines = useApi('/pipelines');
  const qs = filterPid ? `?pipelineId=${encodeURIComponent(filterPid)}` : '';
  const hist = useApi(`/executions${qs}`);

  useEffect(() => {
    setFilterPid(initialPipelineId ? String(initialPipelineId) : '');
  }, [initialPipelineId]);

  const reloadRef = useRef(hist.reload);
  reloadRef.current = hist.reload;
  useEffect(() => {
    const t = setInterval(() => reloadRef.current(), 5000);
    return () => clearInterval(t);
  }, []);

  const rows = hist.data || [];
  const pipeOpts = [{ value: '', label: 'All pipelines' }, ...(pipelines.data || []).map((p) => ({ value: String(p.id), label: p.name }))];

  return (
    <div className="space-y-4">
      <ErrBox err={hist.err} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Select
            className="min-w-[14rem]"
            label="Filter by pipeline"
            value={filterPid}
            options={pipeOpts}
            onChange={(v) => { setFilterPid(v); if (!v && onClearFilter) onClearFilter(); }}
          />
        </div>
        <button type="button" className={bs} onClick={hist.reload}>
          <I n="refresh" s={14} /> Refresh
        </button>
      </div>

      <div className={card + ' overflow-hidden'}>
        <Table
          head={['Execution ID', 'Pipeline Name', 'Repository', 'Started At', 'Duration', 'Total Tests', 'Passed', 'Failed', 'Status', 'Actions']}
          loading={hist.loading}
          stickyLast
          empty={!hist.loading && !rows.length && (
            <Empty icon="hist" title="No pipeline executions yet">
              Click Create Pipeline on a saved pipeline to run it and record execution history.
            </Empty>
          )}
        >
          {rows.map((e) => (
            <tr key={e.id}>
              <Td c="font-mono text-xs">#{e.id}</Td>
              <Td c="font-medium">{e.pipeline_name}</Td>
              <Td><span title={e.url}>{short(e.repo || e.url)}</span></Td>
              <Td c="text-muted-foreground">{fmtDate(e.started_at)}</Td>
              <Td c="font-mono text-xs">{fmtDur(e.duration_s)}</Td>
              <Td c="font-mono text-xs">{e.tests_enabled ? (e.total_tests ?? '—') : <span className="text-muted-foreground">Skipped</span>}</Td>
              <Td c="font-mono text-xs text-healthy">{e.tests_enabled ? (e.passed_tests ?? '—') : '—'}</Td>
              <Td c="font-mono text-xs text-critical">{e.tests_enabled ? (e.failed_tests ?? '—') : '—'}</Td>
              <Td><Badge s={e.status} /></Td>
              <Td>
                <div className="flex items-center gap-1">
                  <button type="button" className={ib} title="View Details" onClick={() => onViewExecution(e.id)}><I n="eye" /></button>
                  <button type="button" className={ib} title="View Logs" onClick={() => setLogExec(e)}><I n="term" /></button>
                </div>
              </Td>
            </tr>
          ))}
        </Table>
      </div>

      {logExec && (
        <LogModal
          id={logExec.id}
          streamPath={`/executions/${logExec.id}/logs`}
          title={`Execution #${logExec.id} · ${logExec.pipeline_name}`}
          onClose={() => setLogExec(null)}
        />
      )}
    </div>
  );
}

export default function Pipelines({ ports, toast }) {
  const [tab, setTab] = useState('pipelines'); // 'pipelines' | 'history'
  const [view, setView] = useState('list'); // 'list' | 'form' | 'execution'
  const [editing, setEditing] = useState(null);
  const [viewingPipe, setViewingPipe] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [execId, setExecId] = useState(null);
  const [historyFilterPid, setHistoryFilterPid] = useState(null);
  const [startingId, setStartingId] = useState(null);

  const list = useApi('/pipelines');
  const listReloadRef = useRef(list.reload);
  listReloadRef.current = list.reload;

  useEffect(() => {
    const t = setInterval(() => listReloadRef.current(), 5000);
    return () => clearInterval(t);
  }, []);

  const rows = list.data || [];

  const runPipeline = async (p) => {
    if (p.status === 'Running' || startingId === p.id) return;
    setStartingId(p.id);
    try {
      const r = await api(`/pipelines/${p.id}/run`, { method: 'POST', body: {} });
      const toastId = toast.loading(`Execution #${r.executionId} is running. This message updates when it finishes.`, { title: `Pipeline started · ${p.name}` });
      watchExecution({ executionId: r.executionId, pipelineName: p.name, toastId, toast });
      list.reload();
      setExecId(r.executionId);
      setView('execution');
    } catch (e) {
      toast.error(e.message, { title: 'Could not start pipeline' });
      list.reload();
    } finally {
      setStartingId(null);
    }
  };

  const removePipeline = async () => {
    try {
      await api(`/pipelines/${deleting.id}`, { method: 'DELETE' });
      toast.success(`Pipeline "${deleting.name}" was deleted.`, { title: 'Pipeline deleted' });
      setDeleting(null);
      list.reload();
    } catch (e) {
      toast.error(e.message, { title: 'Could not delete pipeline' });
    }
  };

  if (view === 'form') {
    return (
      <PipelineForm
        initial={editing}
        ports={ports}
        toast={toast}
        onSaved={() => { setEditing(null); setView('list'); setTab('pipelines'); list.reload(); }}
        onCancel={() => { setEditing(null); setView('list'); }}
      />
    );
  }

  if (view === 'execution' && execId) {
    return (
      <PipelineExecutionScreen
        executionId={execId}
        toast={toast}
        onBack={() => { setView('list'); setTab('pipelines'); list.reload(); }}
        onHistory={() => { setView('list'); setTab('history'); }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border bg-card p-1 shadow-card" role="tablist" aria-label="CI Pipeline Views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pipelines'}
            onClick={() => setTab('pipelines')}
            className={'inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors ' + (tab === 'pipelines' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          >
            <I n="pipeline" s={15} /> Pipelines
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            onClick={() => { setHistoryFilterPid(null); setTab('history'); }}
            className={'inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors ' + (tab === 'history' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          >
            <I n="hist" s={15} /> Execution History
          </button>
        </div>

        <button type="button" className={bp} aria-label="+ Add Pipeline" onClick={() => { setEditing(null); setView('form'); }}>
          <I n="plus" s={16} /> Add Pipeline
        </button>
      </div>

      {tab === 'history' ? (
        <ExecutionHistoryView
          initialPipelineId={historyFilterPid}
          onClearFilter={() => setHistoryFilterPid(null)}
          onViewExecution={(id) => { setExecId(id); setView('execution'); }}
        />
      ) : (
        <>
          <ErrBox err={list.err} />
          <div className={card + ' overflow-hidden'}>
            <Table
              head={['Pipeline Name', 'Repository', 'Branch', 'Created Date', 'Last Execution', 'Status', 'Actions']}
              loading={list.loading}
              stickyLast
              empty={!list.loading && !rows.length && (
                <Empty icon="pipeline" title="No CI pipelines saved yet">
                  Create your first CI pipeline to automate Git clone, branch checkout, Docker image build, and optional tests.
                </Empty>
              )}
            >
              {rows.map((p) => {
                const isRunning = p.status === 'Running' || startingId === p.id;
                return (
                  <tr key={p.id}>
                    <Td>
                      <div className="font-medium text-foreground">{p.name}</div>
                      {p.description && <div className="max-w-[16rem] truncate text-xs text-muted-foreground">{p.description}</div>}
                    </Td>
                    <Td><span title={p.url}>{short(p.repo || p.url)}</span></Td>
                    <Td c="font-mono text-xs">{p.branch}</Td>
                    <Td c="text-muted-foreground">{fmtDate(p.createdAt)}</Td>
                    <Td c="text-muted-foreground">
                      {p.lastExecutionId ? (
                        <button
                          type="button"
                          className="text-left text-xs text-primary hover:underline"
                          onClick={() => { setExecId(p.lastExecutionId); setView('execution'); }}
                        >
                          #{p.lastExecutionId} · {fmtDate(p.lastExecutedAt)}
                        </button>
                      ) : 'Never'}
                    </Td>
                    <Td><Badge s={p.status} /></Td>
                    <Td>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-primary/25 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15 disabled:pointer-events-none disabled:opacity-50 dark:text-accent-foreground"
                          disabled={isRunning}
                          title={isRunning ? 'Pipeline is currently running' : 'Run this pipeline'}
                          onClick={() => runPipeline(p)}
                        >
                          {isRunning ? <Spinner s={13} /> : <I n="play" s={13} />}
                          {isRunning ? 'Running…' : 'Run Pipeline'}
                        </button>
                        <button type="button" className={ib} title="View" onClick={() => setViewingPipe(p)}><I n="eye" /></button>
                        <button type="button" className={ib} title="Edit" disabled={isRunning} onClick={() => { setEditing(p); setView('form'); }}><I n="edit" /></button>
                        <button type="button" className={ib} title="Delete" disabled={isRunning} onClick={() => setDeleting(p)}><I n="trash" /></button>
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </Table>
          </div>
        </>
      )}

      {viewingPipe && (
        <Modal title={`Pipeline · ${viewingPipe.name}`} onClose={() => setViewingPipe(null)}>
          <div className="space-y-4 text-sm">
            {viewingPipe.description && <p className="text-muted-foreground">{viewingPipe.description}</p>}
            <dl className="grid grid-cols-3 gap-y-2.5">
              <dt className="text-muted-foreground">Status</dt><dd className="col-span-2"><Badge s={viewingPipe.status} /></dd>
              <dt className="text-muted-foreground">Repository</dt><dd className="col-span-2 font-mono text-xs break-all">{viewingPipe.url}</dd>
              <dt className="text-muted-foreground">Branch</dt><dd className="col-span-2 font-mono text-xs">{viewingPipe.branch}</dd>
              <dt className="text-muted-foreground">Folder</dt><dd className="col-span-2">{viewingPipe.folder} (<code className="font-mono text-xs">{viewingPipe.context}</code>)</dd>
              <dt className="text-muted-foreground">Dockerfile</dt><dd className="col-span-2 font-mono text-xs">{viewingPipe.dockerfile}</dd>
              <dt className="text-muted-foreground">Docker Image</dt><dd className="col-span-2 font-mono text-xs">{viewingPipe.image}:{viewingPipe.tag}</dd>
              <dt className="text-muted-foreground">Test Cases</dt>
              <dd className="col-span-2">
                {viewingPipe.testsEnabled ? (
                  <span className="font-mono text-xs">{viewingPipe.testCommand || 'Enabled (no command set)'}</span>
                ) : (
                  <span className="text-muted-foreground">Disabled (Skipped)</span>
                )}
              </dd>
            </dl>
            <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
              {viewingPipe.lastExecutionId && (
                <button type="button" className={bs} onClick={() => { const id = viewingPipe.lastExecutionId; setViewingPipe(null); setExecId(id); setView('execution'); }}>
                  <I n="activity" s={14} /> View Last Execution
                </button>
              )}
              <button type="button" className={bs} onClick={() => { const pid = viewingPipe.id; setViewingPipe(null); setHistoryFilterPid(pid); setTab('history'); }}>
                <I n="hist" s={14} /> Execution History
              </button>
              <button
                type="button"
                className={bp}
                disabled={viewingPipe.status === 'Running'}
                onClick={() => { const p = viewingPipe; setViewingPipe(null); runPipeline(p); }}
              >
                <I n="play" s={14} /> Run Pipeline
              </button>
            </div>
          </div>
        </Modal>
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete pipeline"
          danger
          confirmLabel="Delete"
          onConfirm={removePipeline}
          onCancel={() => setDeleting(null)}
        >
          Delete pipeline <b>{deleting.name}</b>? Saved execution history will remain available.
        </ConfirmDialog>
      )}
    </div>
  );
}
 