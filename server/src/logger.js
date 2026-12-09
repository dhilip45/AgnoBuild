// One-line structured logger.
//   [section] [module] [LEVEL] [action] message
// Sections: app | storage | http | ci | cd.   LOG_LEVEL=debug|info|warn|error (set in .env, no default).
const LV = { debug: 10, info: 20, warn: 30, error: 40 };
const env = require('./env');
const min = () => LV[env.logLevel];
const one = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 400);

function write(section, mod, level, action, msg) {
  if (LV[level] < min()) return;
  const line = `[${section}] [${mod}] [${level.toUpperCase()}] [${action}] ${one(msg)}\n`;
  (LV[level] >= LV.warn ? process.stderr : process.stdout).write(line);
}

const logger = (section, mod) => Object.fromEntries(Object.keys(LV).map((l) => [l, (action, msg) => write(section, mod, l, action, msg)]));

module.exports = logger;
