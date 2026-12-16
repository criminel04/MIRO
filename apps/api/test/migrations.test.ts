import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/db.ts';
import { RESOURCES } from '../src/schema.ts';
import { testDbTarget } from './helpers.ts';

test('migrations apply cleanly, are idempotent, and match the resource definitions (SQLite, or PostgreSQL when SITEBID_TEST_PG is set)', () => {
  const db = new Db(testDbTarget()); const ran = db.migrate();
  assert.deepEqual(ran, db.dialect === 'sqlite' ? ['000_core.sql', '001_tenant_tables.sql', '002_sqlite_triggers.sql', '003_v31_platform.sql', '004_ai_controls.sql', '005_perf_indexes.sql'] : ['000_core.sql', '001_tenant_tables.sql', '002_postgres_triggers.sql', '003_v31_platform.sql', '004_ai_controls.sql', '005_perf_indexes.sql']);
  assert.deepEqual(db.migrate(), [], 'second run applies nothing');
  const tables = new Set(db.tables());
  for (const r of RESOURCES) { assert.ok(tables.has(r.table), `table ${r.table}`); const cols = new Set(db.columns(r.table)); for (const c of r.cols) assert.ok(cols.has(c.name), `${r.table}.${c.name}`); for (const k of ['id', 'tenant_id', 'version', 'created_at', 'updated_at']) assert.ok(cols.has(k), `${r.table}.${k}`); if (r.soft) assert.ok(cols.has('deleted_at')); }
  assert.ok(RESOURCES.length >= 100);
  // every tenant table carries tenant_id and a composite unique (tenant_id, id) so child tables can use composite foreign keys
  for (const t of tables) { const cols = db.columns(t); if (!cols.includes('tenant_id') || ['audit_logs', 'tenants', 'tenant_feature_flags', 'role_permissions', 'memberships', 'sessions', 'api_keys', 'subscriptions', 'platform_payments', 'platform_tickets', 'security_alerts', 'billing_events'].includes(t)) continue; if (!cols.includes('id')) continue; const idx = db.uniqueKeys(t); assert.ok(idx.includes('tenant_id,id'), `${t} lacks UNIQUE(tenant_id,id): ${idx.join('|')}`); }
  assert.ok(db.triggerNames().length >= 130);
  assert.equal(db.foreignKeysEnabled(), true);
  db.close();
});
