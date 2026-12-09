import { useEffect, useState, useSyncExternalStore } from 'react';

// The API base URL (including /api) comes from the VITE_API_URL environment variable. There is no fallback:
// when it is missing the app shows a configuration error instead of guessing (see main.jsx).
const RAW = import.meta.env.VITE_API_URL;
export const API_BASE = typeof RAW === 'string' ? RAW.trim().replace(/\/+$/, '') : '';
export const envProblem = API_BASE ? null : 'VITE_API_URL is not set. Add it to .env (see .env.example), then rebuild the client (./run.sh).';
export const getToken = () => localStorage.getItem('dbm_token') || '';
export const setToken = (t) => (t ? localStorage.setItem('dbm_token', t) : localStorage.removeItem('dbm_token'));

// Asks the server whether the stored token is accepted. If the server cannot be reached, answer true so the
// normal start-up screen can show the outage instead of the token screen.
export async function checkAuth() {
  try {
    const t = getToken();
    const res = await fetch(`${API_BASE}/health`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
    const d = await res.json().catch(() => ({}));
    return d.authenticated !== false;
  } catch { return true; }
}

// ---- in-flight request counter (drives the thin progress bar under the header) ----
let pending = 0;
const subs = new Set();
const bump = (d) => { pending += d; subs.forEach((f) => f()); };
export const usePending = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => pending);

// quiet: true keeps background polling (health checks) from flashing the progress bar
export async function api(path, { method = 'GET', body, quiet } = {}) {
  const t = getToken();
  if (!quiet) bump(1);
  try {
    if (!API_BASE) throw new Error(envProblem);
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error('Cannot reach the backend');
    }
    if (res.status === 401) window.dispatchEvent(new Event('dbm-auth-required'));   // main.jsx shows the token screen
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  } finally { if (!quiet) bump(-1); }
}

// Live logs via Server-Sent Events. Returns the EventSource so callers can close it.
export function stream(path, onLine, onEnd) {
  const t = getToken();
  const es = new EventSource(`${API_BASE}${path}${t ? `?token=${encodeURIComponent(t)}` : ''}`);
  let ended = false;
  es.onmessage = (e) => onLine(JSON.parse(e.data).line);
  es.addEventListener('end', (e) => { ended = true; es.close(); onEnd(JSON.parse(e.data).status); });
  es.onerror = () => { es.close(); if (!ended) onEnd('Failed'); };
  return es;
}

// ---- stale-while-revalidate cache: revisiting a page shows its last data instantly, then refreshes ----
const cache = new Map();   // key -> { d: data, t: time }
const FRESH = 4000;
export const prefetch = (path) => {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.t < FRESH) return;
  api(path, { quiet: true }).then((d) => cache.set(path, { d, t: Date.now() })).catch(() => {});
};

// useLoad(fn, deps, key): pass a unique `key` to opt into the cache. `loading` is true only when there is nothing to show yet.
export function useLoad(fn, deps = [], key) {
  const [data, setData] = useState(() => (key && cache.has(key) ? cache.get(key).d : null));
  const [err, setErr] = useState('');
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (key && cache.has(key)) setData(cache.get(key).d);
    setBusy(true);
    fn().then((x) => { if (!live) return; if (key) cache.set(key, { d: x, t: Date.now() }); setData(x); setErr(''); })
      .catch((x) => live && setErr(x.message))
      .finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [...deps, n]); // eslint-disable-line
  return { data, err, busy, loading: data == null && !err, reload: () => setN((x) => x + 1) };
}
// Shorthand for a plain GET. The path is both the cache key and the dependency.
export const useApi = (path) => useLoad(() => api(path), [path], path);

export const fmtDate = (s) => (s ? new Date(s).toLocaleString() : '—');
export const fmtDur = (s) => (s == null ? '—' : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);
