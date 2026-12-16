# Deployment guide

**Scope:** single-node deployment (one process, one SQLite database file, local-disk uploads). This has not been load-tested, security-audited, or run in Docker. Treat it as a pilot-grade deployment until the items in `SECURITY.md` ("Not done") are addressed.

## Option A — plain Node (the path that was exercised)
1. Node >= 22.18 on a Linux host. `npm install && npm run build:web`.
2. Create a service user and a data directory on an **encrypted** volume (the app does not encrypt files at rest): `/var/lib/sitebid`.
3. Environment (see `.env.example`): `NODE_ENV=production`, `PORT=8080`, `SITEBID_DATA_DIR=/var/lib/sitebid`, `SITEBID_ENC_KEY=<32 random bytes, stored in your secret manager>`, `SITEBID_ALLOW_REGISTER=0` once the first workspace exists (invite users instead), AI variables only if you intend to connect a provider.
4. Run under systemd (restart on failure) — `ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning apps/api/src/server.ts`.
5. Put a TLS-terminating reverse proxy (nginx/Caddy) in front; forward `X-Forwarded-For`; proxy only to `127.0.0.1:8080`. The app sets HSTS and Secure cookies in production, so plain HTTP will not keep a session.
6. Create the first platform administrator: `SITEBID_SEED_PASSWORD=… node apps/api/src/seed-cli.ts --platform-admin you@example.com` (use a long password, then remove it from the environment).
7. Health check: `GET /api/v1/health`. Back up the data directory (see `BACKUP_RESTORE.md`).

## Option B — Docker (UNTESTED)
`docker compose up --build` with a populated `.env`. The Dockerfile builds the web bundle, runs as the unprivileged `node` user and stores data in the `sitebid-data` volume. Verify it builds and starts before relying on it.

## Operational notes
* Single instance only: SQLite has one writer and the queue worker runs in-process. Do not run two instances on the same data directory.
* Upgrades: stop, back up the data directory, deploy the new code; migrations run at start-up and are recorded in `schema_migrations`. There is no automatic rollback — restore the backup to roll back.
* Logs go to stdout; `SITEBID_ACCESS_LOG=1` adds request lines. No metrics/monitoring/error-reporting integration is bundled; platform admins have an in-app error/usage view only.
* Domain scans (overdue invoices, renewals, low stock, margin erosion) run when `POST /api/v1/system/tick` is called for a tenant; schedule it with cron using an API key.
* Custom domains/white-label hostnames: the field is stored; routing is not implemented — configure the proxy yourself.
* Moving to PostgreSQL would require porting `db.ts` to a driver, replacing the SQLite triggers with PostgreSQL ones and re-running the full test-suite; not done.
