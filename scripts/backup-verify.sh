#!/usr/bin/env bash
# Proves a PostgreSQL backup is restorable WITHOUT touching production: restores into a scratch database and compares per-table row counts.
# Usage: scripts/backup-verify.sh <backup-dir>   Environment: DATABASE_URL (source, read-only use) and ADMIN_URL (a URL that may CREATE/DROP a scratch database)
set -euo pipefail
SRC="${1:?usage: backup-verify.sh <backup-dir>}"; : "${DATABASE_URL:?}"; : "${ADMIN_URL:?}"
( cd "$SRC" && sha256sum --check --quiet SHA256SUMS )
SCRATCH="sitebid_verify_$$"; psql "$ADMIN_URL" -qc "CREATE DATABASE $SCRATCH"; trap 'psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS $SCRATCH" >/dev/null' EXIT
SCRATCH_URL="$(printf '%s' "$ADMIN_URL" | sed -E "s#/[^/?]+(\?|$)#/$SCRATCH\1#")"
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$SCRATCH_URL" "$SRC/db.dump"
counts() { psql "$1" -Atc "SELECT table_name || ':' || (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM \"' || table_name || '\"', false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"; }
diff <(counts "$DATABASE_URL") <(counts "$SCRATCH_URL") && echo "VERIFIED: restored copy has identical row counts in every table"
