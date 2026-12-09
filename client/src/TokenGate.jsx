import React, { useState } from 'react';
import { setToken, checkAuth } from './api.js';

// Shown when the server rejects the stored API token (or none is stored yet).
export default function TokenGate({ onUnlock }) {
  const [t, setT] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    const token = t.trim();
    if (!token || busy) return;
    setBusy(true); setErr('');
    setToken(token);
    const ok = await checkAuth();
    setBusy(false);
    if (ok) return onUnlock();
    setToken('');
    setErr('That token was not accepted. Copy API_TOKEN from the .env file on the server.');
  };

  return (
    <div className="grid min-h-screen place-items-center bg-background p-6 text-foreground">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 shadow-card">
        <div>
          <h1 className="text-lg font-semibold">Enter the API token</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            This server requires a token. Find it in the <code>API_TOKEN</code> line of the server's <code>.env</code> file.
          </p>
        </div>
        <input
          type="password"
          autoComplete="off"
          autoFocus
          aria-label="API token"
          value={t}
          onChange={(e) => setT(e.target.value)}
          className="h-9 w-full rounded-lg border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
        />
        {err && <p role="alert" className="text-sm text-critical">{err}</p>}
        <button
          type="submit"
          disabled={busy || !t.trim()}
          className="h-9 w-full rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </div>
  );
}
