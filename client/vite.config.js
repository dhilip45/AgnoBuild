import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// All values come from the environment (client/.env for local dev, see client/.env.example). No defaults.
// The dev-server settings are only required for `npm run dev`; `npm run build` needs just VITE_API_URL.
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const need = (k) => {
    if (!env[k]) throw new Error(`Missing ${k}. Set it in client/.env (see client/.env.example) or the environment.`);
    return env[k];
  };
  const dev = command === 'serve';
  const port = dev ? Number(need('CLIENT_PORT')) : 0;
  if (dev && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error('CLIENT_PORT must be a port number (1-65535)');
  return {
    plugins: [react()],
    ...(dev ? { server: { host: true, allowedHosts: true, port, proxy: { '/api': { target: need('API_PROXY_TARGET'), changeOrigin: true } } } } : {}),
  };
});
