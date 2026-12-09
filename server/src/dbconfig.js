// Connection options for each database engine, built from env.db (DB_URL or DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME).
const env = require('./env');

const need = () => { if (!env.db) throw new Error('Database storage is disabled (ENABLE_DB=false)'); return env.db; };

// MySQL (mysql2). database: false connects without selecting a database (used once to create it).
function mysqlOptions({ database = true, multipleStatements = false } = {}) {
  const d = need();
  return {
    host: d.host, port: d.port, user: d.user, password: d.password,
    ...(database ? { database: d.database } : {}),
    ...(multipleStatements ? { multipleStatements: true } : {}),
    ...(d.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
    ...(d.connectionLimit ? { connectionLimit: d.connectionLimit } : {}),
    // MySQL 8.4 uses caching_sha2_password
    allowPublicKeyRetrieval: true,
  };
}

// PostgreSQL (pg). database: false connects to the maintenance database "postgres" (used to create the database).
function postgresOptions({ database = true } = {}) {
  const d = need();
  return {
    host: d.host, port: d.port, user: d.user, password: d.password,
    database: database ? d.database : 'postgres',
    ...(d.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
  };
}

const describe = () => `${env.db.host}:${env.db.port}/${env.db.database} (from ${env.db.source})`;
module.exports = { mysqlOptions, postgresOptions, describe };
