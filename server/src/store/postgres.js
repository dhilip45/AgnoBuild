// PostgreSQL storage: used when ENABLE_DB=true and DB_MODE=postgres. Same methods as mysql.js; schema_postgres.sql is applied on startup.
const fs = require('fs');
const path = require('path');
const { Pool, Client, types } = require('pg');
const env = require('../env');
const dbconfig = require('../dbconfig');
const { NOW } = require('./common');

// BIGINT (COUNT(*) and friends) comes back as a string by default; return numbers, as the MySQL driver does for these values.
types.setTypeParser(20, (v) => parseInt(v, 10));

// Shared SQL uses "?" placeholders; PostgreSQL wants $1, $2, ...
const numbered = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
// Quoted identifier. Table and column names are internal constants, never user input.
const q = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function applySchema() {
  const name = env.db.database;
  const admin = new Client(dbconfig.postgresOptions({ database: false }));
  try { await admin.connect(); }
  catch (e) { throw new Error(`Cannot connect to PostgreSQL: ${e.message}`); }
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!exists.rowCount) await admin.query(`CREATE DATABASE ${q(name)}`);
  } finally { await admin.end(); }

  const c = new Client(dbconfig.postgresOptions());
  await c.connect();
  try {
    await c.query(fs.readFileSync(path.join(__dirname, '..', '..', 'schema_postgres.sql'), 'utf8'));
  } finally { await c.end(); }
  return name;
}

module.exports = function postgresStore() {
  const pool = new Pool({ ...dbconfig.postgresOptions(), max: env.db.connectionLimit || 10 });
  pool.on('error', (e) => console.error(`[storage] PostgreSQL idle client error: ${e.message}`));

  const run = (sql, p = []) => pool.query(numbered(sql), p);
  const one = async (sql, p = []) => (await run(sql, p)).rows[0] || null;
  const all = async (sql, p = []) => (await run(sql, p)).rows;
  const upd = async (table, id, f) => {
    const ks = Object.keys(f); if (!ks.length) return;
    const sets = ks.map((k) => (f[k] === NOW ? `${q(k)}=NOW()` : `${q(k)}=?`)).join(',');
    await run(`UPDATE ${q(table)} SET ${sets} WHERE id=?`, [...ks.filter((k) => f[k] !== NOW).map((k) => f[k]), id]);
  };
  const ins = async (table, row) => {
    const ks = Object.keys(row);
    const r = await run(
      `INSERT INTO ${q(table)} (${ks.map(q).join(',')}) VALUES (${ks.map((k) => (row[k] === NOW ? 'NOW()' : '?')).join(',')}) RETURNING id`,
      ks.filter((k) => row[k] !== NOW).map((k) => row[k]),
    );
    return r.rows[0].id;
  };

  return {
    mode: 'postgres',
    init: applySchema,
    ping: async () => { await run('SELECT 1'); return true; },
    close: () => pool.end(),

    settings: {
      all: async () => Object.fromEntries((await all('SELECT k,v FROM settings')).map((x) => [x.k, x.v])),
      set: (k, v) => run('INSERT INTO settings (k,v) VALUES (?,?) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v', [k, v]),
    },

    creds: {
      list: () => all('SELECT * FROM credentials ORDER BY id'),
      get: (id) => one('SELECT * FROM credentials WHERE id=?', [id]),
      count: async () => (await one('SELECT COUNT(*) AS n FROM credentials')).n,
      add: (row) => ins('credentials', row),
      update: (id, f) => upd('credentials', id, f),
      remove: (id) => run('DELETE FROM credentials WHERE id=?', [id]),
      setDefault: (id) => run('UPDATE credentials SET is_default = CASE WHEN id=? THEN 1 ELSE 0 END', [id]),
    },

    builds: {
      add: ({ files_json, ...row }) => ins('builds', { ...row, files_json: JSON.stringify(files_json) }),
      update: (id, f) => upd('builds', id, f),
      get: (id) => one('SELECT * FROM builds WHERE id=?', [id]),
      list: ({ status, repo, date, q: search } = {}) => {
        const w = [], p = [];
        if (status) { w.push('status=?'); p.push(status); }
        if (repo) { w.push('repo=?'); p.push(repo); }
        if (date) { w.push('created_at::date = ?::date'); p.push(date); }
        if (search) { w.push('(image LIKE ? OR id=?)'); p.push(`%${search}%`, +search || 0); }
        return all(`SELECT id,repo,branch,folder,dockerfile,image,tag,status,duration_s,created_at FROM builds ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT 200`, p);
      },
      stats: () => one(`SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status='Success') AS success,
        COUNT(*) FILTER (WHERE status='Failed') AS failed,
        COUNT(*) FILTER (WHERE status='Running') AS running FROM builds`),
      recent: (n) => all('SELECT id,repo,branch,image,tag,status,created_at FROM builds ORDER BY id DESC LIMIT ?', [n]),
      repos: (n) => all('SELECT repo, MAX(created_at) AS "last" FROM builds GROUP BY repo ORDER BY "last" DESC LIMIT ?', [n]),
      failInterrupted: () => run("UPDATE builds SET status='Failed' WHERE status IN ('Queued','Running')"),
    },

    pushes: {
      add: (row) => ins('pushes', row),
      update: (id, f) => upd('pushes', id, f),
      get: (id) => one('SELECT * FROM pushes WHERE id=?', [id]),
    },

    conns: {
      list: () => all('SELECT * FROM connections ORDER BY id DESC'),
      get: (id) => one('SELECT * FROM connections WHERE id=?', [+id]),
      byName: (name, exceptId = 0) => one('SELECT id FROM connections WHERE name=? AND id<>?', [name, +exceptId]),
      add: (row) => ins('connections', row),
      update: (id, f) => upd('connections', id, f),
      remove: (id) => run('DELETE FROM connections WHERE id=?', [+id]),
    },

    hosts: {
      get: (host, port) => one('SELECT host,port,key_type,fingerprint,trusted_at FROM known_hosts WHERE host=? AND port=?', [host, port]),
      all: () => all('SELECT host,port,key_type,fingerprint,trusted_at FROM known_hosts'),
      put: (host, port, type, fp) => run(
        'INSERT INTO known_hosts (host,port,key_type,fingerprint) VALUES (?,?,?,?) ON CONFLICT (host,port) DO UPDATE SET key_type = EXCLUDED.key_type, fingerprint = EXCLUDED.fingerprint',
        [host, port, type, fp]),
      remove: (host, port) => run('DELETE FROM known_hosts WHERE host=? AND port=?', [host, port]),
    },

    cd: {
      summary: async () => ({
        connections: await one(`SELECT COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status='Connected') AS connected,
          COUNT(*) FILTER (WHERE status IN ('Disconnected','Authentication Failed')) AS disconnected,
          COUNT(*) FILTER (WHERE status='Not Tested') AS "notTested" FROM connections`),
        deployments: await one(`SELECT COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status='Success') AS success,
          COUNT(*) FILTER (WHERE status='Failed') AS failed FROM deployments`),
        servers: await all('SELECT id,name,host,port,status,status_detail,last_tested FROM connections ORDER BY id DESC LIMIT 8'),
        recent: await all('SELECT id,image_ref,status,created_at FROM deployments ORDER BY id DESC LIMIT 8'),
      }),
    },

    deployments: {
      list: () => all('SELECT id,connection_id,image_ref,status,namespace,manifest_path,container_name,created_at,finished_at FROM deployments ORDER BY id DESC LIMIT 100'),
      get: (id) => one('SELECT * FROM deployments WHERE id=?', [+id]),
      add: (row) => ins('deployments', row),
      update: (id, f) => upd('deployments', +id, f),
    },

    activity: () => all(`
      (SELECT 'build' AS kind, CONCAT('Build #', id, ' ', image, ':', tag) AS title, status, created_at AS ts FROM builds ORDER BY id DESC LIMIT 10)
      UNION ALL (SELECT 'pipeline', CONCAT('Pipeline ', pipeline_name, ' #', id), status, started_at FROM ci_pipeline_executions ORDER BY id DESC LIMIT 10)
      UNION ALL (SELECT 'push', CONCAT('Push ', image_ref), status, created_at FROM pushes ORDER BY id DESC LIMIT 10)
      UNION ALL (SELECT 'connection', CONCAT('Tested ', name), status, last_tested FROM connections WHERE last_tested IS NOT NULL ORDER BY last_tested DESC LIMIT 10)
      UNION ALL (SELECT 'deployment', CONCAT('Deployment ', image_ref), status, created_at FROM deployments ORDER BY id DESC LIMIT 10)
      ORDER BY ts DESC LIMIT 15`),

    pipelines: {
      list: () => all('SELECT * FROM ci_pipelines ORDER BY id DESC'),
      get: (id) => one('SELECT * FROM ci_pipelines WHERE id=?', [+id]),
      add: ({ build_args_json, env_keys_json, pre_commands_json, ...row }) => ins('ci_pipelines', {
        ...row,
        build_args_json: JSON.stringify(build_args_json || []),
        env_keys_json: JSON.stringify(env_keys_json || []),
        pre_commands_json: JSON.stringify(pre_commands_json || []),
      }),
      update: (id, { build_args_json, env_keys_json, pre_commands_json, ...f }) => upd('ci_pipelines', +id, {
        ...f,
        ...(build_args_json !== undefined ? { build_args_json: JSON.stringify(build_args_json || []) } : {}),
        ...(env_keys_json !== undefined ? { env_keys_json: JSON.stringify(env_keys_json || []) } : {}),
        ...(pre_commands_json !== undefined ? { pre_commands_json: JSON.stringify(pre_commands_json || []) } : {}),
      }),
      remove: (id) => run('DELETE FROM ci_pipelines WHERE id=?', [+id]),
      runningExecution: (pipelineId) => one("SELECT id FROM ci_pipeline_executions WHERE pipeline_id=? AND status='Running' LIMIT 1", [+pipelineId]),
      failInterrupted: async () => {
        await run("UPDATE ci_pipeline_executions SET status='Failed', finished_at=NOW(), error_message='Server restarted during execution' WHERE status='Running'");
        await run("UPDATE ci_pipeline_stages SET status='Failed', finished_at=NOW(), message='Interrupted by server restart' WHERE status='Running'");
        await run("UPDATE ci_pipelines SET status='Failed' WHERE status='Running'");
      },
    },

    executions: {
      list: ({ pipelineId } = {}) => {
        const w = pipelineId ? 'WHERE e.pipeline_id=?' : '';
        const p = pipelineId ? [+pipelineId] : [];
        return all(`SELECT e.id, e.pipeline_id, e.pipeline_name, e.repo, e.url, e.branch, e.build_type, e.image, e.tag,
          e.status, e.current_stage, e.progress, e.started_at, e.finished_at, e.duration_s, e.error_message,
          t.enabled AS tests_enabled, t.total_tests, t.total_runs, t.passed_tests, t.failed_tests, t.skipped_tests, t.duration_ms AS test_duration_ms, t.status AS test_status
          FROM ci_pipeline_executions e
          LEFT JOIN ci_pipeline_test_results t ON t.execution_id = e.id
          ${w} ORDER BY e.id DESC LIMIT 200`, p);
      },
      get: (id) => one('SELECT * FROM ci_pipeline_executions WHERE id=?', [+id]),
      add: (row) => ins('ci_pipeline_executions', row),
      update: (id, f) => upd('ci_pipeline_executions', +id, f),
      stages: (executionId) => all('SELECT * FROM ci_pipeline_stages WHERE execution_id=? ORDER BY stage_order ASC', [+executionId]),
      addStages: async (executionId, stages) => {
        for (const s of stages) await ins('ci_pipeline_stages', { execution_id: +executionId, ...s });
      },
      updateStage: async (executionId, stageKey, f) => {
        const ks = Object.keys(f); if (!ks.length) return;
        const sets = ks.map((k) => (f[k] === NOW ? `${q(k)}=NOW()` : `${q(k)}=?`)).join(',');
        await run(`UPDATE ci_pipeline_stages SET ${sets} WHERE execution_id=? AND stage_key=?`, [...ks.filter((k) => f[k] !== NOW).map((k) => f[k]), +executionId, stageKey]);
      },
      getTestResult: (executionId) => one('SELECT * FROM ci_pipeline_test_results WHERE execution_id=?', [+executionId]),
      upsertTestResult: async (executionId, f) => {
        const cur = await one('SELECT id FROM ci_pipeline_test_results WHERE execution_id=?', [+executionId]);
        if (cur) return upd('ci_pipeline_test_results', cur.id, f);
        return ins('ci_pipeline_test_results', { execution_id: +executionId, ...f });
      },
      logOf: (id) => one('SELECT status,log FROM ci_pipeline_executions WHERE id=?', [+id]),
    },

    logOf: (kind, id) => one(`SELECT status,log FROM ${kind === 'build' ? 'builds' : kind === 'execution' ? 'ci_pipeline_executions' : 'pushes'} WHERE id=?`, [id]),
  };
};
