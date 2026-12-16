# Backup, export, restore and deletion

## Tenant export (application level)
`GET /api/v1/admin/export` (permission `data:export`, owner/admin roles) or Admin → Data. Produces a versioned JSON bundle: every tenant table (topologically ordered), uploaded files (base64 with SHA-256), row counts, and a checksum. **Excluded on purpose:** sessions, login history, password resets, API keys, memberships, webhook subscriptions/deliveries (they hold secrets), sync queue, feature-flag overrides. The audit log is exported separately. Export is itself audited.
Bundles contain business data — store them encrypted; they are not encrypted by the application.

## Verify and restore
1. `POST /api/v1/admin/restore/verify` — checks format and migration version, checksum, column compatibility, foreign-key closure and file hashes; **any tampering is reported and refused** (tested).
2. `POST /api/v1/admin/restore?name=…` (permission `data:restore`, owner only) — restores into a **new** workspace: ids are remapped, foreign keys deferred and then checked, files restored, the requester becomes its owner, a fresh audit chain starts. It never overwrites or merges into an existing tenant. Response includes per-table counts and `counts_match`.
3. After restore: re-create API keys and webhook subscriptions, re-invite users, re-enrol MFA.
Tested (Scenario 10): counts equal, relationships intact, estimate input hash re-verifies, restored file is readable, other tenants untouched.

## Whole-instance backup (operations level)
Scripts in `scripts/` (tested on SQLite and on real PostgreSQL 16 — see `FINAL_QA_REPORT_3.1.md`):
* `scripts/backup.sh [dir]` — PostgreSQL (`DATABASE_URL`): `pg_dump -Fc`; SQLite: `VACUUM INTO` consistent copy. Plus uploaded files (tar.gz), `SHA256SUMS`, `manifest.json`. Directory 0700, files 0600.
* `scripts/restore.sh <backup-dir> --yes` — verifies checksums first (a tampered dump is refused with exit 3), then `pg_restore --clean --if-exists` or copies the SQLite file (keeping a `.before-restore` copy).
* `scripts/backup-verify.sh <backup-dir>` — restores into a scratch database and compares per-table row counts (needs `DATABASE_URL` and `ADMIN_URL`).
Not covered: `SITEBID_ENC_KEY` (store separately — without it MFA seeds and integration secrets cannot be decrypted), objects in S3-compatible storage (use bucket versioning/replication), off-host copies and encryption of backups at rest (your responsibility), point-in-time recovery (use PostgreSQL WAL archiving if you need it). Schedule with `deploy/backup.cron` and test a restore regularly.

## Deletion
* Owner: `POST /api/v1/admin/deletion-request` with the workspace slug and `export_acknowledged: true` → workspace is **closed** (users lose access).
* Platform admin: `POST /api/v1/platform/tenants/:id/purge` — only for closed tenants, confirmation by slug; removes all of that tenant's rows and files, leaves a tombstone and a platform audit entry (tested: other tenants untouched).
* Backups and copies you made elsewhere are not touched; retention periods and legal holds are your policy decisions — no retention scheduler exists.
