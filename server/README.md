# AgnoBuild – Backend (Phase 2)

Node.js + Express. Storage: memory, MySQL or PostgreSQL. Runs directly on the host and drives the host's `git` and `docker` CLIs (no shell, arguments are passed as arrays).

## Setup

```bash
cd server
npm install
cp .env.example .env                    # set DB_URL or DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME, CREDENTIAL_KEY, ...
# Storage: ENABLE_DB=false keeps data in memory. ENABLE_DB=true saves it in the database chosen by DB_MODE (mysql or postgres).
# The schema is applied on startup (schema.sql for MySQL, schema_postgres.sql for PostgreSQL).
sudo mkdir -p /var/lib/dockerbuild/workspaces && sudo chown $USER /var/lib/dockerbuild/workspaces
npm start
```

Requirements: Node 18+, `git`, Docker installed on the host, and the service user able to run `docker` (docker group). Docker group access is effectively root on the host, so run this on a trusted, private machine.

## Storage and logging

- `src/store/` is the only place that touches data. `mysql.js`, `postgres.js` and `memory.js` expose the same methods; `index.js` picks one from `ENABLE_DB` and `DB_MODE`.
- `src/logger.js` writes one-line logs: `[section] [module] [LEVEL] [action] message`. Control verbosity with `LOG_LEVEL`.
- `GET /api/health` also returns `storage: { mode, enabled, ready }` (`mode` is `mysql`, `postgres` or `session`). While MySQL is starting, data routes answer `503`.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | /api/health | Docker connection status |
| GET / PUT | /api/config | Ports, Docker path, workspace |
| POST | /api/git/inspect | Connect to a repo: branches, Dockerfile folders, `.env.example` files |
| POST | /api/preview/files | Generated Dockerfile, .env.example, compose preview |
| POST | /api/builds | Start a build (returns 202 + id) |
| GET | /api/builds | List with `status`, `repo`, `date`, `q` filters |
| GET | /api/builds/:id | Build detail |
| GET | /api/builds/:id/logs | Live logs (Server-Sent Events) |
| GET | /api/dashboard | Totals, recent builds, recent repos |
| GET | /api/images | Local Docker images |
| DELETE | /api/images/:id | Remove a local image |
| GET / POST | /api/credentials | List (masked) / add |
| PUT / DELETE | /api/credentials/:id | Edit (blank secret keeps old) / delete |
| PUT | /api/credentials/:id/default | Set default |
| POST | /api/credentials/:id/test | Test registry login |
| POST | /api/push | Manual push `{image, tag, credentialId}` |
| GET | /api/push/:id/logs | Live push logs (SSE) |

Build body example:

```json
{ "url": "git@github.com:agnoshin-it/AgnoCon-Admin.git", "branch": "main", "folder": "Client",
  "dockerfile": "client/Dockerfile", "context": "client", "image": "agnocon-admin-client", "tag": "1.4.2",
  "buildArgs": ["NODE_ENV=production"], "envKeys": ["DB_HOST", "JWT_SECRET"] }
```

A build never pushes. Pushing only happens through `POST /api/push`.

## Security notes

- Registry secrets are encrypted with AES-256-GCM (`CREDENTIAL_KEY`) and never returned by the API. Losing the key makes saved credentials unrecoverable.
- Push and login use a throwaway `--config` directory, so the host's own Docker credentials are untouched.
- HTTPS Git tokens (optional `token` field on build/test) are held in memory only and redacted from logs.
- SSH Git access uses the service user's own keys/agent on the host.
- Dockerfile and context paths are checked to stay inside the cloned repo (including symlinks).
- All inputs (URL, branch, image, tag, keys) are validated; commands run without a shell.
- Binds to the interface in `HOST` (no default). Set `API_TOKEN` and put it behind HTTPS before exposing it.
- Build args are visible in image history. Do not pass secrets as build args.

## Notes

- The React UI in `../client` is wired to this API.

## Configuration

All settings come from environment variables and are validated at start-up by `src/env.js` (no defaults; a missing or invalid value stops the server and lists every problem). The database is configured with `DB_URL` or `DB_HOST`/`DB_PORT`/`DB_USER`/`DB_PASSWORD`/`DB_NAME` (`src/dbconfig.js`), and `DB_MODE` picks MySQL or PostgreSQL. See the root README for the full table.
