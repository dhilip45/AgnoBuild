import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, stream, useLoad, usePending } from './api.js';

import {
  PanelLeft, ChevronDown, ChevronLeft, ChevronRight, GitBranch, CloudUpload, Server, Lock, LayoutDashboard, Plus, PlusCircle, History, Container, KeyRound, SlidersHorizontal,
  Settings, Menu, Search, Trash2, Eye, EyeOff, Upload, FileText, Folder, X, Play, Pencil, Plug, Moon, Sun, Terminal, Rocket, Check, CheckCircle2,
  AlertTriangle, XCircle, Loader2, Info, ShieldCheck, ShieldAlert, Activity, FileKey, RefreshCw, Inbox, Gauge, Database, Calendar, Wifi, WifiOff, MemoryStick,
  Workflow, FlaskConical, SkipForward, Clock, ArrowLeft, Square,
} from 'lucide-react';

// One icon set (Lucide), one size and one stroke width everywhere. Names are kept short for use as <I n="..." />.
const ICONS = {
  panel: PanelLeft, chevd: ChevronDown, chevl: ChevronLeft, chevr: ChevronRight, ci: GitBranch, cd: CloudUpload, server: Server, lock: Lock, dash: Gauge, home: LayoutDashboard,
  plus: Plus, create: PlusCircle, hist: History, box: Container, key: KeyRound, sl: SlidersHorizontal, gear: Settings, menu: Menu, search: Search,
  trash: Trash2, eye: Eye, eyeoff: EyeOff, up: Upload, file: FileText, folder: Folder, x: X, play: Play, edit: Pencil, plug: Plug, moon: Moon, sun: Sun,
  term: Terminal, branch: GitBranch, rocket: Rocket, check: Check, ok: CheckCircle2, warn: AlertTriangle, fail: XCircle, spin: Loader2, info: Info,
  shield: ShieldCheck, shieldx: ShieldAlert, activity: Activity, sshkey: FileKey, refresh: RefreshCw, inbox: Inbox, gauge: Gauge,
  db: Database, cal: Calendar, wifi: Wifi, wifioff: WifiOff, mem: MemoryStick,
  pipeline: Workflow, test: FlaskConical, skip: SkipForward, clock: Clock, back: ArrowLeft, stop: Square,
};
export const I = ({ n, s = 16, c = '' }) => { const C = ICONS[n]; return C ? <C size={s} strokeWidth={1.75} className={c} aria-hidden="true" /> : null; };

export const cn = (...a) => a.filter(Boolean).join(' ');
export const card = 'rounded-xl border bg-card text-card-foreground shadow-card';
export const inp = 'flex h-9 w-full rounded-lg border border-input bg-surface/60 px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-50';
export const ta = inp.replace('h-9', 'min-h-[4.5rem]').replace('py-1', 'py-2');
const btn = 'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg h-9 text-sm font-medium transition-all duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0 ';
export const bp = btn + 'px-4 bg-primary text-primary-foreground shadow-sm hover:bg-primary/90';
export const bs = btn + 'px-3.5 border border-input bg-transparent hover:bg-accent hover:text-accent-foreground';
export const bgh = btn + 'px-4 border border-primary/20 bg-primary/10 text-primary hover:bg-primary/15';
export const ib = 'inline-flex items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground';
export const TYPES = ['Docker Hub', 'GitHub Container Registry', 'AWS Elastic Container Registry', 'Custom Private Registry'];

const SC = {
  Success: 'border-healthy/30 bg-healthy/10 text-healthy',
  Passed: 'border-healthy/30 bg-healthy/10 text-healthy',
  Failed: 'border-critical/30 bg-critical/10 text-critical',
  Running: 'border-info/30 bg-info/10 text-info',
  Queued: 'border-info/30 bg-info/10 text-info',
  Ready: 'border-primary/30 bg-primary/10 text-primary dark:text-accent-foreground',
  Draft: 'border-border bg-muted text-muted-foreground',
  Pending: 'border-border bg-muted/60 text-muted-foreground',
  Skipped: 'border-border bg-muted/70 text-muted-foreground',
  Cancelled: 'border-warning/30 bg-warning/10 text-warning',
  Connected: 'border-healthy/30 bg-healthy/10 text-healthy',
  Disconnected: 'border-critical/30 bg-critical/10 text-critical',
  'Authentication Failed': 'border-warning/30 bg-warning/10 text-warning',
  'Not Tested': 'border-border bg-muted text-muted-foreground',
  Default: 'border-transparent bg-primary/15 text-primary dark:text-accent-foreground',
};
const LIVE = new Set(['Running', 'Queued']);
export const Badge = ({ s }) => <span className={'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors ' + (SC[s] || 'text-muted-foreground')}>
  {(LIVE.has(s) || s === 'Connected') && <i className={cn('size-1.5 rounded-full bg-current', LIVE.has(s) && 'animate-pulse')} />}{s}</span>;
export const Td = ({ children, c = '' }) => <td className={'px-4 py-3 whitespace-nowrap text-foreground/80 ' + c}>{children}</td>;

// ---------- skeletons ----------
export const Skel = ({ c = 'h-4 w-full' }) => <div className={'skel rounded-md ' + c} aria-hidden="true" />;
const W = ['w-16', 'w-28', 'w-20', 'w-32', 'w-24', 'w-14', 'w-36'];
// Table-shaped placeholder: same column count as the real table so nothing jumps when data arrives.
export const SkelRows = ({ cols = 5, rows = 5 }) => Array.from({ length: rows }, (_, r) => (
  <tr key={r} aria-hidden="true">{Array.from({ length: cols }, (_, c) => <td key={c} className="px-4 py-3.5"><Skel c={'h-4 ' + W[(r * 3 + c * 2) % W.length]} /></td>)}</tr>));
export const SkelStat = () => <div className={card + ' p-4'} aria-hidden="true"><div className="flex items-center justify-between"><Skel c="h-3.5 w-24" /><Skel c="size-4 rounded" /></div><Skel c="mt-3 h-7 w-14" /><Skel c="mt-2.5 h-3 w-20" /></div>;
export const SkelList = ({ rows = 4 }) => <div className="space-y-3.5" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <div key={i} className="flex items-center gap-3"><Skel c="size-7 shrink-0 rounded-md" /><Skel c={'h-4 flex-1 ' + (i % 2 ? 'max-w-[70%]' : '')} /><Skel c="h-5 w-16" /></div>)}</div>;
export const SkelForm = ({ fields = 4 }) => <div className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-hidden="true">{Array.from({ length: fields }, (_, i) => <div key={i}><Skel c="mb-2 h-3.5 w-24" /><Skel c="h-9 w-full rounded-lg" /></div>)}</div>;

export const Table = ({ head, children, empty, stickyLast, loading, rows = 5 }) => (
  <div className="overflow-x-auto rounded-xl"><table className={'w-full text-sm' + (stickyLast ? ' [&_th:last-child]:sticky [&_th:last-child]:right-0 [&_td:last-child]:sticky [&_td:last-child]:right-0 [&_td:last-child]:bg-card [&_th:last-child]:bg-surface-raised' : '')} aria-busy={loading || undefined}>
    <thead><tr className="border-b">{head.map((h) => <th key={h} scope="col" className="h-10 whitespace-nowrap bg-surface-raised/95 px-4 text-left align-middle text-xs font-medium text-muted-foreground">{h}</th>)}</tr></thead>
    <tbody className={'divide-y divide-border ' + (loading ? '' : '[&>tr]:animate-fade-in [&>tr]:transition-colors [&>tr:hover]:bg-muted/40')}>{loading ? <SkelRows cols={head.length} rows={rows} /> : children}</tbody>
  </table>{!loading && empty && <div className="p-8 text-center text-sm text-muted-foreground">{empty}</div>}</div>
);
export const Section = ({ title, desc, icon, right, children }) => (
  <section className={card}>
    <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
      <div className="flex min-w-0 items-center gap-3">
        {icon && <div className="grid size-9 shrink-0 place-items-center rounded-lg border bg-muted/50 text-muted-foreground"><I n={icon} s={17} /></div>}
        <div className="min-w-0"><h2 className="text-base font-semibold leading-tight tracking-tight">{title}</h2>{desc && <p className="mt-0.5 text-[13px] text-muted-foreground">{desc}</p>}</div>
      </div>{right}
    </div>
    <div className="p-5">{children}</div>
  </section>
);
export const Field = ({ label, err, hint, children }) => (
  <label className="block"><span className="mb-1.5 block text-[13px] font-medium">{label}</span>{children}
    {hint && !err && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
    {err && <span className="mt-1 block text-xs text-critical">{err}</span>}</label>
);
export const PageHeader = ({ title, description, actions }) => (
  <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div className="min-w-0"><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}</div>
    {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
  </div>
);
export const ErrBox = ({ err }) => err ? <div className="animate-drop rounded-lg border border-critical/30 bg-critical/10 px-3 py-2 text-sm text-critical">{err}. Check that the backend is running and the API token in Settings is correct.</div> : null;

export const Modal = ({ title, onClose, children, size = 'max-w-2xl' }) => {
  const ref = useRef();
  useEffect(() => {
    const prev = document.activeElement;
    ref.current && ref.current.focus();
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); prev && prev.focus && prev.focus(); };
  }, []); // eslint-disable-line
  // Portaled to <body>: the page wrapper uses a CSS transform for its entry animation, which would otherwise
  // make position:fixed relative to that wrapper (dialog clipped at the top, backdrop not covering the header).
  return createPortal(<div className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]" onClick={onClose}>
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={card + ' flex max-h-[85vh] w-full animate-pop-in flex-col outline-none ' + size} onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between border-b px-5 py-3"><h3 className="font-semibold">{title}</h3><button className={ib} onClick={onClose} aria-label="Close dialog"><I n="x" /></button></div>
      <div className="overflow-y-auto p-5">{children}</div>
    </div>
  </div>, document.body);
};

// Confirmation before anything destructive. onConfirm may be async; the button shows a spinner while it runs.
export function ConfirmDialog({ title, children, confirmLabel = 'Confirm', danger, onConfirm, onCancel }) {
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } };
  return <Modal title={title} onClose={busy ? () => {} : onCancel} size="max-w-md">
    <div className="text-sm text-foreground/80">{children}</div>
    <div className="mt-5 flex justify-end gap-2">
      <button className={bs} onClick={onCancel} disabled={busy}>Cancel</button>
      <button className={(danger ? btn + 'px-4 bg-critical text-white shadow-sm hover:bg-critical/90' : bp)} onClick={go} disabled={busy}>{busy && <I n="spin" c="animate-spin" />}{confirmLabel}</button>
    </div>
  </Modal>;
}

export const Spinner = ({ s = 16 }) => <I n="spin" s={s} c="animate-spin" />;
export const Empty = ({ icon = 'inbox', title, children }) => (
  <div className="flex animate-fade-in flex-col items-center gap-2 px-6 py-10 text-center">
    <div className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><I n={icon} s={20} /></div>
    <p className="text-sm font-medium">{title}</p>{children && <p className="max-w-sm text-[13px] text-muted-foreground">{children}</p>}
  </div>
);

// Tooltip for icon-only controls (collapsed sidebar). Fixed-positioned so scrolling/overflow containers cannot clip it.
export const Tip = ({ label, show = true, children }) => {
  const [pos, setPos] = useState(null);
  if (!show) return children;
  const open = (e) => { const r = e.currentTarget.getBoundingClientRect(); setPos({ x: r.right + 8, y: r.top + r.height / 2 }); };
  return <div onMouseEnter={open} onMouseLeave={() => setPos(null)} onFocus={open} onBlur={() => setPos(null)}>
    {children}
    {pos && <span role="tooltip" style={{ left: pos.x, top: pos.y }} className="pointer-events-none fixed z-[70] -translate-y-1/2 animate-fade-in whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-lg">{label}</span>}
  </div>;
};

// ---------- popover plumbing shared by Select and DatePicker ----------
// The panel is rendered in a portal with fixed coordinates, so modals and scroll containers never clip it.
function usePopover(maxH = 264) {
  const [open, setOpen] = useState(false), [pos, setPos] = useState(null);
  const btn = useRef(), panel = useRef();
  const place = useCallback((h) => {
    const r = btn.current.getBoundingClientRect(), room = window.innerHeight - r.bottom, up = room < Math.min(h, maxH) + 16 && r.top > room;
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 8 - Math.max(r.width, 0))), width: r.width, up, ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }), maxH: Math.max(120, Math.min(maxH, (up ? r.top : room) - 16)) });
  }, [maxH]);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (!btn.current?.contains(e.target) && !panel.current?.contains(e.target)) setOpen(false); };
    const away = (e) => { if (!panel.current?.contains(e.target)) setOpen(false); };
    const close = () => setOpen(false);
    document.addEventListener('mousedown', down); window.addEventListener('resize', close); window.addEventListener('scroll', away, true);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('resize', close); window.removeEventListener('scroll', away, true); };
  }, [open]);
  return { open, setOpen, pos, place, btn, panel };
}
const panelCls = 'fixed z-[90] overflow-auto rounded-lg border bg-card p-1 text-card-foreground shadow-window ';
const popStyle = (pos, minW) => ({ left: pos.left, minWidth: Math.max(pos.width, minW || 0), maxHeight: pos.maxH, ...(pos.up ? { bottom: pos.bottom } : { top: pos.top }) });
const popAnim = (pos) => (pos.up ? 'origin-bottom animate-pop-in' : 'origin-top animate-pop-in');

// Themed dropdown that replaces the native <select> (whose popup the browser draws and CSS cannot style).
// options: strings or { value, label, hint?, disabled? }.  onChange receives the new value, not an event.
export function Select({ value, onChange, options = [], placeholder = 'Select…', disabled, id, label, className = '', emptyText = 'No options' }) {
  const opts = options.map((o) => (typeof o === 'object' ? o : { value: o, label: o }));
  const { open, setOpen, pos, place, btn, panel } = usePopover();
  const [act, setAct] = useState(-1);
  const type = useRef({ s: '', t: 0 });
  const uid = useRef('sel' + Math.random().toString(36).slice(2, 8)).current;
  const cur = opts.find((o) => String(o.value) === String(value));
  const idx = () => opts.findIndex((o) => String(o.value) === String(value));

  const show = () => { if (disabled || !btn.current) return; place(opts.length * 36 + 8); setAct(Math.max(0, idx())); setOpen(true); };
  const close = (refocus) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const pick = (o) => { if (!o || o.disabled) return; onChange(o.value); close(true); };
  const move = (d) => setAct((a) => { let n = a; for (let i = 0; i < opts.length; i++) { n = (n + d + opts.length) % opts.length; if (!opts[n].disabled) return n; } return a; });
  useLayoutEffect(() => { if (open) panel.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [act, open, panel]);

  const key = (e) => {
    const k = e.key;
    if (k === 'Escape' && open) { e.stopPropagation(); close(true); return; }   // do not also close a parent dialog
    if (k === 'Tab') { open && setOpen(false); return; }
    if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Home', 'End'].includes(k)) {
      e.preventDefault();
      if (!open) return show();
      if (k === 'ArrowDown') move(1); else if (k === 'ArrowUp') move(-1);
      else if (k === 'Home') setAct(0); else if (k === 'End') setAct(opts.length - 1);
      else pick(opts[act]);
      return;
    }
    if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {   // type-ahead
      const t = type.current, now = Date.now();
      t.s = now - t.t > 700 ? k.toLowerCase() : t.s + k.toLowerCase(); t.t = now;
      const i = opts.findIndex((o) => !o.disabled && String(o.label).toLowerCase().startsWith(t.s));
      if (i >= 0) { open ? setAct(i) : onChange(opts[i].value); }
    }
  };

  return <>
    <button ref={btn} id={id} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? uid : undefined} aria-label={label} aria-activedescendant={open && act >= 0 ? `${uid}-${act}` : undefined}
      disabled={disabled} onClick={() => (open ? close() : show())} onKeyDown={key}
      className={cn(inp, 'cursor-pointer items-center justify-between gap-2 pr-2.5 text-left hover:border-primary/40', open && 'border-ring ring-2 ring-ring/30', className)}>
      <span className={cn('min-w-0 flex-1 truncate', !cur && 'text-muted-foreground')}>{cur ? cur.label : placeholder}</span>
      <I n="chevd" s={15} c={cn('shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')} />
    </button>
    {open && pos && createPortal(
      <div ref={panel} id={uid} role="listbox" aria-label={label} style={popStyle(pos)} className={panelCls + popAnim(pos)}>
        {!opts.length && <div className="px-3 py-2 text-sm text-muted-foreground">{emptyText}</div>}
        {opts.map((o, i) => { const sel = String(o.value) === String(value); return (
          <div key={String(o.value)} id={`${uid}-${i}`} role="option" aria-selected={sel} aria-disabled={o.disabled || undefined} data-active={act === i}
            onMouseEnter={() => setAct(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}
            className={cn('flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors', act === i && 'bg-accent text-accent-foreground', sel && 'font-medium', o.disabled && 'cursor-not-allowed opacity-50')}>
            <span className="min-w-0 flex-1 truncate">{o.label}{o.hint && <span className="ml-2 text-xs font-normal text-muted-foreground">{o.hint}</span>}</span>
            {sel && <I n="check" s={15} c="shrink-0 text-primary" />}
          </div>); })}
      </div>, document.body)}
  </>;
}

// Themed date picker (replaces <input type="date">). value / onChange use "YYYY-MM-DD" strings; '' means no date.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
export function DatePicker({ value, onChange, placeholder = 'Any date', className = '', label = 'Date' }) {
  const { open, setOpen, pos, place, btn, panel } = usePopover(330);
  const today = new Date(), parsed = /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? new Date(value + 'T00:00:00') : null;
  const [view, setView] = useState({ y: (parsed || today).getFullYear(), m: (parsed || today).getMonth() });
  const show = () => { const b = parsed || today; setView({ y: b.getFullYear(), m: b.getMonth() }); place(320); setOpen(true); };
  const step = (d) => setView(({ y, m }) => { const n = m + d; return { y: y + Math.floor(n / 12), m: ((n % 12) + 12) % 12 }; });
  const lead = new Date(view.y, view.m, 1).getDay(), days = new Date(view.y, view.m + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const pickDay = (d) => { onChange(iso(view.y, view.m, d)); setOpen(false); btn.current?.focus(); };
  const key = (e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } };
  return <>
    <div className={cn('relative', className)} onKeyDown={key}>
      <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={label} onClick={() => (open ? setOpen(false) : show())}
        className={cn(inp, 'cursor-pointer items-center gap-2 pr-8 text-left hover:border-primary/40', open && 'border-ring ring-2 ring-ring/30')}>
        <I n="cal" s={15} c="shrink-0 text-muted-foreground" /><span className={cn('min-w-0 flex-1 truncate', !parsed && 'text-muted-foreground')}>{parsed ? parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : placeholder}</span>
      </button>
      {value && <button type="button" className={ib + ' absolute right-1 top-1/2 -translate-y-1/2 !p-1'} aria-label="Clear date" onClick={() => onChange('')}><I n="x" s={14} /></button>}
    </div>
    {open && pos && createPortal(
      <div ref={panel} role="dialog" aria-label="Choose a date" style={popStyle(pos, 288)} className={panelCls + 'p-3 ' + popAnim(pos)}>
        <div className="mb-2 flex items-center justify-between">
          <button type="button" className={ib} aria-label="Previous month" onClick={() => step(-1)}><I n="chevl" /></button>
          <span className="text-sm font-medium">{MONTHS[view.m]} {view.y}</span>
          <button type="button" className={ib} aria-label="Next month" onClick={() => step(1)}><I n="chevr" /></button>
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] text-muted-foreground" style={{ gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>{['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => <span key={d} className="py-1">{d}</span>)}</div>
        <div className="grid gap-0.5" style={{ gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>
          {cells.map((d, i) => { if (!d) return <span key={i} />; const v = iso(view.y, view.m, d), sel = v === value, now = v === iso(today.getFullYear(), today.getMonth(), today.getDate());
            return <button key={i} type="button" onClick={() => pickDay(d)} aria-pressed={sel} className={cn('h-8 rounded-md text-sm transition-colors hover:bg-accent hover:text-accent-foreground', now && !sel && 'border border-primary/40 text-primary', sel && 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground')}>{d}</button>; })}
        </div>
        <div className="mt-2 flex justify-between border-t pt-2"><button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => { onChange(iso(today.getFullYear(), today.getMonth(), today.getDate())); setOpen(false); }}>Today</button>
          <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => { onChange(''); setOpen(false); }}>Clear</button></div>
      </div>, document.body)}
  </>;
}

export const Switch = ({ checked, onChange, label }) => <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
  className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-transparent transition-colors duration-200', checked ? 'bg-primary' : 'bg-input')}>
  <span className={cn('inline-block size-5 rounded-full bg-white shadow transition-transform duration-200', checked ? 'translate-x-[22px]' : 'translate-x-0.5')} /></button>;

// ---------- toasts ----------
// toast(msg, type?, { title, duration, action: { label, onClick } }) returns an id.
// toast.loading(msg) shows a spinner until toast.update(id, msg, type) resolves it. Each toast has a countdown bar that pauses on hover.
const TOAST = {
  success: ['ok', 'text-healthy', 'bg-healthy', 3800], error: ['fail', 'text-critical', 'bg-critical', 7000], warning: ['warn', 'text-warning', 'bg-warning', 6000],
  info: ['info', 'text-info', 'bg-info', 4500], loading: ['spin', 'text-primary', 'bg-primary', 0],
};
export const toastDuration = (type) => (TOAST[type] || TOAST.info)[3];
function ToastItem({ t, dismiss }) {
  const [ic, col, bar, ms] = TOAST[t.type] || TOAST.info;
  const dur = t.duration ?? ms;

  // A timeout guarantees dismissal even if CSS animations are throttled or skipped.
  useEffect(() => {
    if (dur <= 0 || t.leaving) return undefined;
    const timer = window.setTimeout(() => dismiss(t.id), dur);
    return () => window.clearTimeout(timer);
  }, [t.id, t.rev, dur, t.leaving, dismiss]);

  return <div role={t.type === 'error' ? 'alert' : 'status'}
    className={cn('group pointer-events-auto relative overflow-hidden rounded-xl border bg-card/95 text-card-foreground shadow-[0_12px_36px_-12px_rgba(0,0,0,.28)] backdrop-blur-md transition-all duration-200',
      'border-l-[3px]', t.type === 'error' ? 'border-l-critical' : t.type === 'warning' ? 'border-l-warning' : t.type === 'loading' ? 'border-l-primary' : 'border-l-healthy',
      t.leaving ? 'animate-toast-out' : 'animate-toast-in')}>
    <div className="flex items-start gap-3 px-4 py-3">
      <span className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full', col)}
        style={{ backgroundColor: 'color-mix(in srgb, currentColor 12%, transparent)' }}>
        <I n={ic} s={17} c={t.type === 'loading' ? 'animate-spin' : 'animate-pop-in'} />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        {t.title && <p className="font-semibold leading-snug tracking-tight">{t.title}</p>}
        <p className={cn('break-words leading-relaxed', t.title ? 'mt-0.5 text-[13px] text-muted-foreground' : 'font-medium')}>{t.msg}</p>
        {t.action && <button className="mt-1.5 text-[13px] font-semibold text-primary hover:underline" onClick={() => { t.action.onClick(); dismiss(t.id); }}>{t.action.label}</button>}
      </div>
      <button className={ib + ' -mr-1 -mt-1 rounded-full opacity-60 hover:bg-muted hover:opacity-100'} onClick={() => dismiss(t.id)} aria-label="Dismiss notification"><I n="x" s={14} /></button>
    </div>
    {dur > 0 && !t.leaving && <div className="h-1 w-full bg-muted/50"><div className={cn('h-full origin-left', bar)} style={{ width: '100%', animation: `toast-shrink ${dur}ms linear forwards` }} /></div>}
  </div>;
}
export const Toasts = ({ items, dismiss }) => (
  <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(25rem,calc(100vw-2rem))] flex-col gap-2.5" role="region" aria-label="Notifications" aria-live="polite">
    {items.map((t) => <ToastItem key={t.id} t={t} dismiss={dismiss} />)}
  </div>
);

// ---------- progress / loading chrome ----------
// Thin indeterminate bar at the very top whenever the app is waiting on the server (appears after 200 ms so quick calls never flash it).
export function TopBar() {
  const n = usePending(), [show, setShow] = useState(false);
  useEffect(() => { if (n > 0) { const t = setTimeout(() => setShow(true), 200); return () => clearTimeout(t); } setShow(false); return undefined; }, [n]);
  return <div aria-hidden="true" className={cn('pointer-events-none fixed inset-x-0 top-0 z-[95] h-0.5 overflow-hidden transition-opacity duration-300', show ? 'opacity-100' : 'opacity-0')}><div className="h-full w-1/4 animate-indeterminate rounded-full bg-primary" /></div>;
}

export const Progress = ({ v, s }) => <div className="h-2 overflow-hidden rounded-full bg-muted"><div className={'h-full rounded-full transition-all duration-500 ease-out ' + (s === 'Failed' ? 'bg-critical' : s === 'Success' ? 'bg-healthy' : 'bg-primary') + (v == null ? ' animate-pulse' : '')} style={{ width: (v ?? 100) + '%' }} /></div>;

const dots = <span aria-hidden="true" className="ml-0.5 inline-flex"><i className="dot-1 not-italic">.</i><i className="dot-2 not-italic">.</i><i className="dot-3 not-italic">.</i></span>;
export const Dots = () => dots;

// Animated link between this app and a server. state: connecting | ok | fail | warn
const STAGES = ['Resolving host', 'Opening SSH', 'Verifying host key', 'Signing in', 'Checking Docker'];
export function ConnectViz({ state, target, title, detail }) {
  const [stage, setStage] = useState(0);
  useEffect(() => {
    if (state !== 'connecting') return undefined;
    setStage(0); const t = setInterval(() => setStage((s) => Math.min(s + 1, STAGES.length - 1)), 1400); return () => clearInterval(t);
  }, [state]);
  const done = state !== 'connecting', tone = state === 'ok' ? 'healthy' : state === 'fail' ? 'critical' : state === 'warn' ? 'warning' : 'primary';
  const T = { healthy: ['text-healthy', 'bg-healthy', 'border-healthy/40'], critical: ['text-critical', 'bg-critical', 'border-critical/40'], warning: ['text-warning', 'bg-warning', 'border-warning/40'], primary: ['text-primary', 'bg-primary', 'border-primary/40'] }[tone];
  return <div className="animate-drop" role="status" aria-live="polite">
    <div className="flex items-center gap-0">
      <div className="relative grid size-12 shrink-0 place-items-center rounded-xl border bg-card shadow-card"><I n="box" s={22} c="text-primary" /></div>
      <div className="relative mx-2 h-12 min-w-[3rem] flex-1">
        <div className={cn('absolute inset-x-0 top-1/2 h-px -translate-y-1/2 transition-colors duration-500', done ? T[1] : 'bg-border')} />
        {!done && [0, 0.5, 1].map((d) => <i key={d} className="absolute top-1/2 size-1.5 -translate-y-1/2 animate-flow rounded-full bg-primary" style={{ animationDelay: d + 's' }} />)}
        {done && <span className={cn('absolute left-1/2 top-1/2 grid size-6 -translate-x-1/2 -translate-y-1/2 animate-pop-in place-items-center rounded-full border bg-card', T[2], T[0])}><I n={state === 'ok' ? 'check' : state === 'warn' ? 'warn' : 'x'} s={14} /></span>}
      </div>
      <div className={cn('relative grid size-12 shrink-0 place-items-center rounded-xl border bg-card shadow-card transition-colors duration-500', done && T[2])}>
        {!done && <span className="absolute inset-0 animate-ping-slow rounded-xl bg-primary/30" />}
        <I n="server" s={22} c={cn('relative transition-colors duration-500', done ? T[0] : 'text-muted-foreground')} />
      </div>
    </div>
    <div className="mt-3 min-h-[2.5rem]">
      {!done ? <>
        <p className="text-sm font-medium">Connecting to <span className="font-mono text-[13px]">{target || 'server'}</span>{dots}</p>
        <ol className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">{STAGES.map((s, i) => <li key={s} className={cn('flex items-center gap-1.5 transition-colors', i < stage ? 'text-healthy' : i === stage ? 'font-medium text-foreground' : 'text-muted-foreground')}>
          {i < stage ? <I n="check" s={12} /> : i === stage ? <Spinner s={12} /> : <i className="size-1.5 rounded-full bg-current opacity-40" />}{s}</li>)}</ol>
      </> : <>
        <p className={cn('text-sm font-medium', T[0])}>{title}</p>
        {detail && <p className="mt-0.5 text-sm text-foreground/80">{detail}</p>}
      </>}
    </div>
  </div>;
}

// First-load screen: reaches the server, then storage, then Docker, with a live status for each step.
const STEP_ICON = { wait: <i className="size-2 rounded-full bg-muted-foreground/40" />, run: <Spinner s={16} />, ok: <I n="check" s={16} c="text-healthy" />, warn: <I n="warn" s={16} c="text-warning" />, fail: <I n="x" s={16} c="text-critical" /> };
export function BootScreen({ steps, failed, hiding, onRetry, onSkip, canSkip }) {
  return <div className={cn('fixed inset-0 z-[110] grid place-items-center bg-background px-4 transition-opacity duration-500', hiding && 'pointer-events-none opacity-0')} role="status" aria-live="polite" aria-label="Starting AgnoBuild">
    <div className="w-full max-w-sm text-center">
      <div className="relative mx-auto grid size-16 animate-float place-items-center">
        {!failed && <span className="absolute inset-0 animate-ping-slow rounded-2xl bg-primary/30" />}
        <div className="relative grid size-16 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-window"><I n="box" s={30} /></div>
      </div>
      <h1 className="mt-5 text-xl font-semibold tracking-tight">AgnoBuild</h1>
      <p className="mt-1 text-sm text-muted-foreground">{failed ? 'The server is not answering yet' : <>Getting everything ready{dots}</>}</p>
      <ul className={cn(card, 'mt-6 divide-y text-left')}>
        {steps.map((s) => <li key={s.label} className="flex items-center gap-3 px-4 py-3 text-sm animate-fade-in">
          <span className="grid size-5 shrink-0 place-items-center">{STEP_ICON[s.state]}</span>
          <span className={cn('flex-1', s.state === 'wait' && 'text-muted-foreground')}>{s.label}</span>
          {s.note && <span className={cn('text-xs', s.state === 'fail' ? 'text-critical' : s.state === 'warn' ? 'text-warning' : 'text-muted-foreground')}>{s.note}</span>}
        </li>)}
      </ul>
      <div className="mt-4 h-1 overflow-hidden rounded-full bg-muted"><div className={cn('h-full rounded-full', failed ? 'w-full bg-critical/60' : 'w-1/4 animate-indeterminate bg-primary')} /></div>
      <div className="mt-4 flex min-h-9 justify-center gap-2">
        {failed && <button className={bp} onClick={onRetry}><I n="refresh" />Retry now</button>}
        {canSkip && <button className={bs} onClick={onSkip}>Continue anyway</button>}
      </div>
    </div>
  </div>;
}

// Shown under the header when the server stops answering after the app has loaded.
export const OfflineBanner = ({ onRetry }) => <div role="alert" className="flex animate-drop items-center justify-center gap-2.5 border-b border-warning/30 bg-warning/10 px-4 py-2 text-[13px]">
  <I n="wifioff" s={15} c="text-warning" /><span>Connection to the server was lost. Reconnecting{dots}</span><button className="font-medium text-primary hover:underline" onClick={onRetry}>Retry now</button></div>;

// Where data is saved: the database (MySQL or PostgreSQL), or session memory when ENABLE_DB=false.
export const StorageBadge = ({ storage }) => {
  if (!storage) return null;
  const dbOn = storage.enabled, engine = storage.mode === 'postgres' ? 'PostgreSQL' : 'MySQL', starting = dbOn && !storage.ready;
  return <span className="hidden h-8 items-center gap-2 rounded-lg border bg-card px-2.5 text-xs text-muted-foreground md:inline-flex" title={dbOn ? (starting ? `${engine} is starting` : `All data is saved in ${engine}`) : 'Database is disabled (ENABLE_DB=false). Data is kept for this server session only and is lost on restart.'}>
    <I n={dbOn ? 'db' : 'mem'} s={14} c={starting ? 'animate-pulse text-warning' : dbOn ? 'text-healthy' : 'text-warning'} />{dbOn ? (starting ? `${engine} starting` : engine) : 'Session storage'}</span>;
};

export const Term = ({ lines, h = 'h-56' }) => {
  const r = useRef();
  useEffect(() => { if (r.current) r.current.scrollTop = r.current.scrollHeight; }, [lines]);
  return <div ref={r} className={'overflow-y-auto whitespace-pre-wrap break-all rounded-lg border bg-[#0a1526] p-3 font-mono text-xs leading-5 text-slate-300 ' + h}>
    {lines.length ? lines.map((l, i) => <div key={i} className={/^ERROR|failed/i.test(l) ? 'text-red-400' : /^Successfully|^Pushed/.test(l) ? 'text-emerald-400' : ''}>{l}</div>) : <div className="flex items-center gap-2 text-muted-foreground"><Spinner s={12} />Waiting for output{dots}</div>}
  </div>;
};

export function LogModal({ id, title, onClose, streamPath }) {
  const [lines, setLines] = useState([]); const [st, setSt] = useState('Running');
  useEffect(() => { const es = stream(streamPath || `/builds/${id}/logs`, (l) => setLines((x) => [...x, l]), setSt); return () => es.close(); }, [id, streamPath]);
  return <Modal title={title} onClose={onClose}><div className="mb-3"><Badge s={st} /></div><Term lines={lines} h="h-72" /></Modal>;
}

// Manual push: choose registry + saved credential, then push. Never runs automatically.
export function PushPanel({ image, tag, enabled = true, toast }) {
  const { data: creds, err } = useLoad(() => api('/credentials'), [], '/credentials');
  const [reg, setReg] = useState(''); const [cid, setCid] = useState('');
  const [st, setSt] = useState('Idle'); const [lines, setLines] = useState([]);
  const es = useRef(); useEffect(() => () => es.current && es.current.close(), []);
  useEffect(() => {
    if (!creds || cid) return;
    const d = creds.find((c) => c.isDefault) || creds[0];
    if (d) { setReg(d.type); setCid(String(d.id)); }
  }, [creds]); // eslint-disable-line
  const list = (creds || []).filter((c) => c.type === reg);
  const c = (creds || []).find((x) => String(x.id) === String(cid));
  const hub = c && (c.type === 'Docker Hub' || c.type === 'GitHub Container Registry');
  const ref = c ? `${c.type === 'Docker Hub' ? 'docker.io' : c.url}/${hub ? c.username.toLowerCase() + '/' : ''}${image}:${tag}` : `${image}:${tag}`;
  const push = async () => {
    setLines([]); setSt('Running');
    const tid = toast && toast.loading(`Pushing ${image}:${tag}`, { title: 'Push started' });
    try {
      const r = await api('/push', { method: 'POST', body: { image, tag, credentialId: +cid } });
      es.current = stream(`/push/${r.id}/logs`, (l) => setLines((x) => [...x, l]), (s) => {
        setSt(s);
        if (toast) s === 'Success' ? toast.update(tid, `${r.ref} is in the registry.`, 'success', { title: 'Push complete' }) : toast.update(tid, 'Check the push log for details.', 'error', { title: 'Push failed' });
      });
    } catch (e) { setSt('Failed'); setLines(['ERROR: ' + e.message]); toast && toast.update(tid, e.message, 'error', { title: 'Push failed' }); }
  };
  return <div className="space-y-3">
    <ErrBox err={err} />
    {creds && !creds.length && <p className="text-sm text-muted-foreground">No saved credentials yet. Add one on the Registry Credentials page.</p>}
    <div className="grid grid-cols-2 gap-3">
      <Field label="Registry"><Select value={reg} placeholder="Choose registry" options={TYPES} onChange={(v) => { setReg(v); const n = (creds || []).find((x) => x.type === v); setCid(n ? String(n.id) : ''); }} /></Field>
      <Field label="Saved credential"><Select value={cid} placeholder={list.length ? 'Choose credential' : 'None for this registry'} options={list.map((x) => ({ value: String(x.id), label: x.name + (x.isDefault ? ' (default)' : '') }))} onChange={setCid} /></Field>
    </div>
    <div className="break-all rounded bg-muted px-2 py-1.5 font-mono text-xs">{ref}</div>
    <div className="flex items-center gap-3">
      <button className={enabled ? bp : bs} disabled={!enabled || !cid || st === 'Running'} onClick={push}>{st === 'Running' ? <Spinner s={14} /> : <I n="up" s={14} />}Push image</button>
      {!enabled && <span className="text-xs text-muted-foreground">Build the image first.</span>}{st !== 'Idle' && <Badge s={st} />}
    </div>
    {st !== 'Idle' && <div className="animate-fade-in space-y-3"><Progress v={st === 'Running' ? null : 100} s={st} /><Term lines={lines} h="h-32" /></div>}
  </div>;
}
