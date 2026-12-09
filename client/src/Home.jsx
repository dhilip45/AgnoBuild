import React, { useEffect } from 'react';
import { api, useApi, useLoad, fmtDate } from './api.js';
import { I, card, Badge, Td, Table, Section, Empty, ErrBox, Skel, SkelList, cn } from './ui.jsx';

const short = (u) => String(u).replace(/^(https:\/\/|git@)[^/:]+[/:]/, '').replace(/\.git$/, '');
const ago = (s) => {
  if (!s) return '—';
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : fmtDate(s);
};

const Stat = ({ icon, label, value, note, tone, loading }) => (
  <div className={card + ' p-4 transition-shadow duration-200 hover:shadow-md'}>
    <div className="flex items-center justify-between text-sm text-muted-foreground"><span>{label}</span><I n={icon} s={16} c={tone} /></div>
    <div className="mt-2 text-[26px] font-semibold leading-none">{loading ? <Skel c="h-7 w-12" /> : value}</div>
    {note && <div className="mt-1.5 text-xs text-muted-foreground">{loading ? <Skel c="h-3 w-20" /> : note}</div>}
  </div>
);
const Group = ({ title, children, cols }) => <div><h2 className="mb-3 text-sm font-semibold text-muted-foreground">{title}</h2><div className={cn('grid gap-4', cols)}>{children}</div></div>;

const KIND = { build: ['ci', 'Build'], pipeline: ['pipeline', 'Pipeline'], push: ['up', 'Push'], connection: ['server', 'Connection'], deployment: ['rocket', 'Deployment'] };

// Global dashboard: every number comes from the backend. Nothing is simulated, and a server is only
// shown as Connected if its last real SSH test succeeded.
export default function Home({ go }) {
  const ci = useApi('/dashboard');
  const im = useLoad(() => api('/images').catch(() => 'unreachable'), [], 'home:/images');
  const cd = useApi('/cd/summary');
  const ac = useApi('/activity');
  useEffect(() => { const t = setInterval(() => { ci.reload(); cd.reload(); ac.reload(); }, 10000); return () => clearInterval(t); }, []); // eslint-disable-line

  const n = (k) => Number(ci.data?.[k] || 0);
  const c = cd.data?.connections, d = cd.data?.deployments;
  const lc = !ci.data && !ci.err, ld = !cd.data && !cd.err;

  return <div className="space-y-6">
    <ErrBox err={ci.err || cd.err || ac.err} />

    <Group title="CI overview" cols="grid-cols-2 xl:grid-cols-4">
      <Stat icon="hist" label="Total builds" value={n('total')} loading={lc} />
      <Stat icon="ok" tone="text-healthy" label="Successful builds" value={n('success')} loading={lc} />
      <Stat icon="fail" tone="text-critical" label="Failed builds" value={n('failed')} loading={lc} />
      <Stat icon="box" label="Docker images" value={Array.isArray(im.data) ? im.data.length : '–'} note={im.data === 'unreachable' ? 'Docker unreachable' : 'on this host'} loading={im.data == null} />
    </Group>

    <Group title="CD overview" cols="grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
      <Stat icon="server" label="Connections" value={c?.total} loading={ld} />
      <Stat icon="ok" tone="text-healthy" label="Connected servers" value={c?.connected} note="last test succeeded" loading={ld} />
      <Stat icon="fail" tone="text-critical" label="Disconnected servers" value={c?.disconnected} note={c ? `${c.notTested} not tested` : ''} loading={ld} />
      <Stat icon="rocket" label="Total deployments" value={d?.total} loading={ld} />
      <Stat icon="ok" tone="text-healthy" label="Successful deployments" value={d?.success} loading={ld} />
      <Stat icon="fail" tone="text-critical" label="Failed deployments" value={d?.failed} loading={ld} />
    </Group>

    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Recent CI builds" icon="hist" right={<button className="text-xs font-medium text-primary hover:underline" onClick={() => go('hist')}>View all</button>}>
        <div className="-m-5">
          {lc ? <Table head={['Build', 'Repository', 'Image', 'Status']} loading rows={4} />
            : !(ci.data?.recent || []).length ? <Empty icon="hist" title="No builds yet">Run a pipeline from the CI Pipeline page.</Empty>
            : <Table head={['Build', 'Repository', 'Image', 'Status']}>{ci.data.recent.slice(0, 6).map((b) => <tr key={b.id}><Td c="font-mono text-xs">#{b.id}</Td><Td><span title={b.repo}>{short(b.repo)}</span></Td><Td c="font-mono text-xs">{b.image}:{b.tag}</Td><Td><Badge s={b.status} /></Td></tr>)}</Table>}
        </div>
      </Section>

      <Section title="Recent CD deployments" icon="rocket" right={<button className="text-xs font-medium text-primary hover:underline" onClick={() => go('dhist')}>View all</button>}>
        <div className="-m-5">
          {ld ? <Table head={['ID', 'Image', 'Status', 'Started']} loading rows={3} />
            : !(cd.data?.recent || []).length ? <Empty icon="rocket" title="No deployments yet">Deploying to connected servers is not available yet.</Empty>
            : <Table head={['ID', 'Image', 'Status', 'Started']}>{cd.data.recent.slice(0, 6).map((x) => <tr key={x.id}><Td c="font-mono text-xs">#{x.id}</Td><Td c="font-mono text-xs">{x.image_ref}</Td><Td><Badge s={x.status} /></Td><Td c="text-muted-foreground">{ago(x.created_at)}</Td></tr>)}</Table>}
        </div>
      </Section>

      <Section title="Server connection status" icon="server" right={<button className="text-xs font-medium text-primary hover:underline" onClick={() => go('connections')}>Manage</button>}>
        <div className="-m-5">
          {ld ? <Table head={['Server', 'Address', 'Status', 'Last tested']} loading rows={3} />
            : !(cd.data?.servers || []).length ? <Empty icon="server" title="No servers yet">Add an SSH connection on the Connections page.</Empty>
            : <Table head={['Server', 'Address', 'Status', 'Last tested']}>{cd.data.servers.map((s) => <tr key={s.id}><Td>{s.name}</Td><Td c="font-mono text-xs">{s.host}:{s.port}</Td><Td><Badge s={s.status} /></Td><Td c="text-muted-foreground">{s.last_tested ? ago(s.last_tested) : 'Never'}</Td></tr>)}</Table>}
        </div>
      </Section>

      <Section title="Latest activities" icon="activity">
        {ac.loading ? <SkelList rows={4} />
          : !(ac.data || []).length ? <Empty icon="activity" title="Nothing yet">Builds, pushes and connection tests will show up here.</Empty>
          : <ul className="-my-2 divide-y">{ac.data.slice(0, 8).map((a, i) => { const [ic, label] = KIND[a.kind] || ['info', a.kind]; return (
            <li key={i} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground" title={label}><I n={ic} s={14} /></span>
              <span className="min-w-0 flex-1 truncate">{a.title}</span><Badge s={a.status} /><span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground sm:block">{ago(a.ts)}</span>
            </li>); })}</ul>}
      </Section>
    </div>
  </div>;
}
