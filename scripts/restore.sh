#!/usr/bin/env bash
# SITEBID PRO restore. STOP THE APPLICATION FIRST. Verifies checksums before touching anything.
# Usage: scripts/restore.sh <backup-dir> [--yes]
#   PostgreSQL: restores into the database named by DATABASE_URL with pg_restore --clean --if-exists (objects of that database are replaced).
#   SQLite:     replaces $SITEBID_DB (default $SITEBID_DATA_DIR/sitebid.db); the previous file is kept as .before-restore.
# Uploaded files are extracted into $SITEBID_DATA_DIR/files (existing files with the same names are overwritten; others are left).
set -euo pipefail
umask 077
SRC="${1:?usage: restore.sh <backup-dir> [--yes]}"; YES="${2:-}"; DATA_DIR="${SITEBID_DATA_DIR:-./data}"
[ -f "$SRC/manifest.json" ] && [ -f "$SRC/SHA256SUMS" ] || { echo "not a SITEBID backup directory: $SRC" >&2; exit 2; }
( cd "$SRC" && sha256sum --check --quiet SHA256SUMS ) || { echo "CHECKSUM MISMATCH - refusing to restore" >&2; exit 3; }
KIND="$(sed -n 's/.*"kind":"\([a-z]*\)".*/\1/p' "$SRC/manifest.json")"
if [ "$YES" != "--yes" ]; then read -r -p "This REPLACES the current $KIND database and files. Type 'restore' to continue: " a; [ "$a" = "restore" ] || { echo aborted; exit 1; }; fi
if [ "$KIND" = "postgres" ]; then
  [ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL is required" >&2; exit 2; }; command -v pg_restore >/dev/null || { echo "pg_restore not found" >&2; exit 2; }
  pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname "$DATABASE_URL" "$SRC/db.dump"
else
  DB="${SITEBID_DB:-$DATA_DIR/sitebid.db}"; mkdir -p "$(dirname "$DB")"; [ -f "$DB" ] && cp -p "$DB" "$DB.before-restore"; rm -f "$DB-wal" "$DB-shm"; cp "$SRC/db.sqlite" "$DB"
fi
mkdir -p "$DATA_DIR"; tar -C "$DATA_DIR" -xzf "$SRC/files.tar.gz"
echo "restore complete ($KIND). Start the application: pending migrations are applied automatically at start-up."
