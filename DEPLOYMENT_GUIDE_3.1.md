# Deployment and self-hosting guide — SITEBID PRO 3.1

**Evidence status.** Exercised in the build environment: plain Node on SQLite and on real PostgreSQL 16, backup/restore/verify scripts. **NOT exercised: the Dockerfile and Docker Compose** — the environment had a Docker CLI but no running daemon, so `docker build`/`docker compose up` were never run (only `docker compose config` syntax validation passed). nginx, systemd, logrotate and cron files are templates that were not executed. Treat Docker/nginx/systemd as *unverified starting points* and test them on a staging host first.

## 0. Read first — what this release can and cannot do in production
* **PostgreSQL is reached through the project's own wire-protocol client** (no maintained driver could be installed offline): **one connection per process, no pooling, no TLS, requests serialised**. Keep the database on loopback or a private network. See `KNOWN_LIMITATIONS_3.1.md`.
* **Run exactly one application instance.** Rate limiters, metrics and some counters are in process memory; horizontal scaling is not supported.
* No live payment provider and no verified AI provider (see those docs). No independent security assessment.

## 1. Resources
| | Minimum (trial / small team) | Recommended (starting point, not load-tested) |
|---|---|---|
| CPU | 1 vCPU | 2–4 vCPU (the app is effectively single-threaded per request path) |
| RAM | 1 GB app + 1 GB PostgreSQL | 2 GB app + 4 GB PostgreSQL |
| Disk | 10 GB SSD | 40 GB SSD + separate backup volume |
| OS/Node | Linux, Node ≥ 22.18 (or Docker) | PostgreSQL 16 on the same host or a private network |
Measured on a 2 vCPU / 8 GB container: see `docs/PERFORMANCE.md`. Those numbers are not a capacity guarantee.

## 2. Option A — VPS without Docker (the path that was exercised)
1. Install Node ≥ 22.18, PostgreSQL 16 and `postgresql-client`. Create a database and user: `createuser sitebid -P && createdb -O sitebid sitebid`.
2. Unpack the release to `/opt/sitebid`. The web bundle is prebuilt in `apps/web/dist`; to rebuild: `npm install && npm run build:web`.
3. Create `/etc/sitebid/env` from `.env.example` (chmod 600): at least `NODE_ENV=production`, `SITEBID_ENC_KEY` (32+ random bytes), `DATABASE_URL=postgres://sitebid:<password>@127.0.0.1:5432/sitebid`, `SITEBID_DATA_DIR=/var/lib/sitebid`, `SITEBID_TRUST_PROXY=1` (behind nginx). Never commit this file.
4. `deploy/sitebid.service` → `/etc/systemd/system/`, then `systemctl enable --now sitebid`. Migrations apply automatically at start; `GET /api/v1/ready` returns 200 when they are applied and the database is reachable (`/api/v1/health` is liveness).
5. Reverse proxy + HTTPS: copy `deploy/nginx.conf`, replace the host name, obtain certificates (e.g. `certbot certonly --webroot`), reload nginx. The app sets HSTS and `Secure` cookies in production, so it must be served over HTTPS. Only proxy to `127.0.0.1:8080`.
6. Create the first owner: see `OWNER_ADMIN_GUIDE_3.1.md` §1.
7. Backups: `deploy/backup.cron` → `/etc/cron.d/`; logs: journald (or `deploy/logrotate-sitebid` if you redirect to files).

## 3. Option B — Docker Compose (UNTESTED)
```
cp .env.example .env          # fill POSTGRES_PASSWORD and SITEBID_ENC_KEY (compose refuses to start without them)
docker compose config         # syntax check (passed in the build environment)
docker compose up -d --build  # NOT run in the build environment
docker compose --profile proxy up -d   # optional nginx on 80/443; put certs in deploy/certs/ (never commit them)
docker compose --profile tools run --rm backup   # one-off backup into ./backups
docker compose exec app node apps/api/src/seed-cli.ts --platform-admin you@example.com
```
The database port is not published; the app listens on `127.0.0.1:8080`. Container logs use json-file rotation (10 MB × 5). If any step fails, fix it on staging before relying on this path.

## 4. Backup, restore, verify
`scripts/backup.sh`, `restore.sh`, `backup-verify.sh` (see `docs/BACKUP_RESTORE.md`). Tested: backup → verify (identical row counts in every table) → restore into a fresh database → application login works; a tampered dump is refused. Store backups off-host and encrypted; back up `SITEBID_ENC_KEY` separately; S3 objects need provider-side versioning.

## 5. Monitoring
Built in: `/api/v1/health`, `/api/v1/ready`, the owner console's Platform screen (in-process API metrics, job/integration status, security alerts) and structured JSON logs on stdout (`SITEBID_ACCESS_LOG=1` adds request lines). **Not provided:** Prometheus exporter, alerting, error-tracking integration — wire your own uptime monitor to `/ready` and ship logs to your log system.

## 6. Upgrade and rollback
Upgrade: `scripts/backup.sh` → stop → deploy new code → start (migrations run forward automatically, recorded in `schema_migrations`) → check `/ready`. **There are no down-migrations**: rollback = stop, deploy the previous code and `scripts/restore.sh` the backup taken before the upgrade (data written after the backup is lost).

## 7. Object storage (optional)
`SITEBID_STORAGE=s3` plus `SITEBID_S3_*` (see `.env.example`). ADAPTER READY: tested only against a local fake S3 and the AWS SigV4 test vector, never against a live service — run a staging upload/download/cross-tenant-access test first. Tenant exports/restores include file bytes only for local storage.

## 8. Secrets
The release ZIP contains no credentials, keys or databases; `.env.example` has empty values. A scan of the ZIP for secret patterns is recorded in `FINAL_QA_REPORT_3.1.md`.
