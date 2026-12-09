import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import TokenGate from './TokenGate.jsx';
import { envProblem, checkAuth } from './api.js';

// Required configuration comes from environment variables only; show what is missing instead of starting half-configured.
const ConfigError = ({ text }) => (
  <div className="grid min-h-screen place-items-center bg-background p-6 text-foreground">
    <div className="w-full max-w-lg rounded-xl border bg-card p-6 shadow-card">
      <h1 className="text-lg font-semibold">Configuration error</h1>
      <p className="mt-2 text-sm text-muted-foreground">{text}</p>
    </div>
  </div>
);

// Token check before the app: a missing or rejected API_TOKEN shows the token screen; any later 401 locks again.
function Root() {
  const [phase, setPhase] = useState('checking');   // checking | locked | open
  useEffect(() => {
    let live = true;
    checkAuth().then((ok) => { if (live) setPhase(ok ? 'open' : 'locked'); });
    const lock = () => setPhase('locked');
    window.addEventListener('dbm-auth-required', lock);
    return () => { live = false; window.removeEventListener('dbm-auth-required', lock); };
  }, []);
  if (phase === 'checking') return <div className="min-h-screen bg-background" />;
  if (phase === 'locked') return <TokenGate onUnlock={() => setPhase('open')} />;
  return <App />;
}

createRoot(document.getElementById('root')).render(envProblem ? <ConfigError text={envProblem} /> : <Root />);
