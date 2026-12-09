// Single source of configuration. Every setting comes from environment variables, with NO built-in defaults.
// If a required variable is missing or invalid the server prints every problem and exits before starting.
//
// Outside Docker, variables are also read from server/.env (dotenv never overrides real environment variables).
require('dotenv').config();

const problems = [];
const raw = (k) => (process.env[k] === undefined ? '' : String(process.env[k]).trim());
const str = (k) => { const v = raw(k); if (!v) problems.push(`${k} is required`); return v; };
const int = (k, min, max) => {
  const v = raw(k);
  if (!v) { problems.push(`${k} is required`); return 0; }
  if (!/^\d+$/.test(v) || +v < min || +v > max) { problems.push(`${k} must be a whole number from ${min} to ${max} (got "${v}")`); return 0; }
  return +v;
};
const bool = (k) => {
  const v = raw(k);
  if (!v) { problems.push(`${k} is required (true or false)`); return false; }
  if (/^(true|1|yes|on)$/i.test(v)) return true;
  if (/^(false|0|no|off)$/i.test(v)) return false;
  problems.push(`${k} must be true or false (got "${v}")`); return false;
};
const oneOf = (k, list) => { const v = str(k).toLowerCase(); if (v && !list.includes(v)) problems.push(`${k} must be one of: ${list.join(', ')} (got "${v}")`); return v; };

// ---- Database (only when ENABLE_DB=true). DB_MODE picks the engine. DB_URL wins over the discrete DB_* values. ----
const DB_ENGINES = {
  mysql:    { protocol: /^mysql2?:$/,        example: 'mysql://',    port: 3306 },
  postgres: { protocol: /^postgres(ql)?:$/,   example: 'postgres://', port: 5432 },
};
function database(engine) {
  const e = DB_ENGINES[engine];
  const url = raw('DB_URL');
  let d = null;
  if (url) {
    let u = null;
    try { u = new URL(url); } catch { problems.push(`DB_URL is not a valid URL (expected ${e.example}user:password@host:${e.port}/database)`); }
    if (u) {
      const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
      if (!e.protocol.test(u.protocol)) problems.push(`DB_URL must start with ${e.example} for DB_MODE=${engine}`);
      if (!u.hostname || !u.username || !database) problems.push(`DB_URL must contain user, host and database: ${e.example}user:password@host:${e.port}/database`);
      d = { host: u.hostname.replace(/^\[|\]$/g, ''), port: +u.port || e.port, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database, source: 'DB_URL' };
    }
  } else {
    d = { host: str('DB_HOST'), port: int('DB_PORT', 1, 65535), user: str('DB_USER'), password: str('DB_PASSWORD'), database: str('DB_NAME'), source: 'DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME' };
  }
  if (d) {
    d.ssl = raw('DB_SSL') ? bool('DB_SSL') : false;                                        // optional: TLS
    d.connectionLimit = raw('DB_CONNECTION_LIMIT') ? int('DB_CONNECTION_LIMIT', 1, 500) : null; // optional: pool size
  }
  return d;
}

const enableDb = bool('ENABLE_DB');
// DB_MODE is validated only when storage is on; when it is off the value is ignored.
const dbMode = enableDb ? oneOf('DB_MODE', Object.keys(DB_ENGINES)) : raw('DB_MODE').toLowerCase();

const cfg = {
  // server
  port: int('PORT', 1, 65535),
  host: str('HOST'),
  clientPort: int('CLIENT_PORT', 1, 65535),
  corsOrigin: str('CORS_ORIGIN'),                    // "*" or a comma-separated list of origins
  logLevel: oneOf('LOG_LEVEL', ['debug', 'info', 'warn', 'error']),
  apiToken: str('API_TOKEN'),                        // required: every API call (except /api/health) needs it
  // security
  credentialKey: str('CREDENTIAL_KEY'),
  // builds
  dockerPath: str('DOCKER_PATH'),
  workspaceDir: str('WORKSPACE_DIR'),
  maxConcurrentBuilds: int('MAX_CONCURRENT_BUILDS', 1, 32),
  keepWorkspace: bool('KEEP_WORKSPACE'),
  allowPreCommands: bool('ALLOW_PRE_COMMANDS'),
  defaultBranch: str('DEFAULT_BRANCH'),
  defaultTag: str('DEFAULT_TAG'),
  // storage
  enableDb,                                          // true: save in the database chosen by dbMode; false: session memory
  dbMode,                                            // mysql | postgres (meaningful when enableDb is true)
  db: enableDb && DB_ENGINES[dbMode] ? database(dbMode) : null,
};
if (cfg.credentialKey && !/^[0-9a-f]{64}$/i.test(cfg.credentialKey)) problems.push('CREDENTIAL_KEY must be exactly 64 hex characters (generate one: openssl rand -hex 32)');
if (cfg.apiToken && /^REPLACE_|^change_me/i.test(cfg.apiToken)) problems.push('API_TOKEN is still the placeholder value (run.sh generates one, or: openssl rand -hex 32)');
else if (cfg.apiToken && cfg.apiToken.length < 32) problems.push('API_TOKEN must be at least 32 characters (generate one: openssl rand -hex 32)');

if (problems.length) {
  process.stderr.write('\nConfiguration error: the server cannot start. Fix these environment variables (there are no built-in defaults):\n'
    + problems.map((p) => `  - ${p}`).join('\n') + '\nSet them in .env (see .env.example) or server/.env (see server/.env.example).\n\n');
  process.exit(1);
}
module.exports = Object.freeze(cfg);
