#!/usr/bin/env bash
# SITEBID PRO backup: database + uploaded files + checksummed manifest.
#   PostgreSQL (DATABASE_URL set):  pg_dump custom format (needs the postgresql-client package: pg_dump)
#   SQLite (default):               consistent copy through `VACUUM INTO` (Node 22)
# Usage: scripts/backup.sh [output-dir]       Environment: DATABASE_URL | SITEBID_DB, SITEBID_DATA_DIR
# Backups contain customer data: the directory is created 0700 and files 0600. Store them off the server and encrypt them at rest.
# NOT included: SITEBID_ENC_KEY (keep it in your secret manager; without it MFA seeds and stored integration secrets cannot be decrypted).
# Object storage (SITEBID_STORAGE=s3) is NOT backed up by this script: use your provider's bucket versioning / replication.
set -euo pipefail
umask 077
OUT="${1:-./backups}"; DATA_DIR="${SITEBID_DATA_DIR:-./data}"; STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; DIR="$OUT/sitebid-$STAMP"
mkdir -p "$DIR"; chmod 700 "$DIR"
if [ -n "${DATABASE_URL:-}" ]; then
  command -v pg_dump >/dev/null || { echo "pg_dump not found (install postgresql-client)" >&2; exit 2; }
  pg_dump --format=custom --no-owner --no-privileges --file "$DIR/db.dump" "$DATABASE_URL"
  KIND=postgres; DBFILE=db.dump
else
  DB="${SITEBID_DB:-$DATA_DIR/sitebid.db}"; [ -f "$DB" ] || { echo "SQLite database not found: $DB" >&2; exit 2; }
  node -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1],{readOnly:true}); db.exec(\"VACUUM INTO '\"+process.argv[2].replace(/'/g,\"''\")+\"'\"); db.close();" "$DB" "$DIR/db.sqlite"
  KIND=sqlite; DBFILE=db.sqlite
fi
if [ -d "$DATA_DIR/files" ]; then tar -C "$DATA_DIR" -czf "$DIR/files.tar.gz" files; else tar -czf "$DIR/files.tar.gz" --files-from /dev/null; fi
( cd "$DIR" && sha256sum "$DBFILE" files.tar.gz > SHA256SUMS )
printf '{"format":"sitebid-backup-1","kind":"%s","created_at":"%s","database":"%s","files":"files.tar.gz"}\n' "$KIND" "$(date -u +%FT%TZ)" "$DBFILE" > "$DIR/manifest.json"
echo "backup written to $DIR"
