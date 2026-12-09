const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const env = require('./env');
const dbconfig = require('./dbconfig');

// Applies schema.sql on startup (idempotent: every statement uses IF NOT EXISTS).
module.exports = async function migrate() {
  const base = dbconfig.mysqlOptions({ database: false, multipleStatements: true });
  const name = env.db.database;
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8')
    .replace(/^\s*CREATE DATABASE[^;]*;/im, '').replace(/^\s*USE [^;]*;/im, '');

  let conn;
  try {
    conn = await mysql.createConnection({ ...base, database: name });
  } catch (e) {
    if (e.code !== 'ER_BAD_DB_ERROR') throw new Error(`Cannot connect to MySQL: ${e.message}`);
    const root = await mysql.createConnection(base);
    await root.query(`CREATE DATABASE IF NOT EXISTS \`${name.replace(/`/g, '')}\` CHARACTER SET utf8mb4`);
    await root.end();
    conn = await mysql.createConnection({ ...base, database: name });
  }
  await conn.query(sql);
  await conn.end();
  return name;
};
