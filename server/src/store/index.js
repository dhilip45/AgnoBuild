// Storage selector, driven by two settings:
//   ENABLE_DB=false                 -> everything is kept in server memory for the session (lost on restart)
//   ENABLE_DB=true, DB_MODE=mysql    -> everything is saved in MySQL
//   ENABLE_DB=true, DB_MODE=postgres -> everything is saved in PostgreSQL
// Every backend exposes the same methods, so the rest of the server does not know which one is active.
const { NOW } = require('./common');

const env = require('../env');
const enabled = env.enableDb;

let backend;
if (!enabled) backend = require('./memory')();
else if (env.dbMode === 'postgres') backend = require('./postgres')();
else backend = require('./mysql')();

module.exports = Object.assign(backend, { enabled, NOW });
