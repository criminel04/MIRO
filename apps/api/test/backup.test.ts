// Runs scripts/backup.sh + restore.sh + backup-verify.sh for real. SQLite always; PostgreSQL when SITEBID_TEST_PG is set and pg_dump exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db } from '../src/db.ts';

const sh = (script: string, args: string[], env: Record<string, string | undefined>) => spawnSync('bash', [join(process.cwd(), 'scripts', script), ...args], { env: { ...process.env, PATH: process.env.PATH + ':/usr/lib/postgresql/16/bin', ...env } as any, encoding: 'utf8' });

test('BACKUP/RESTORE (SQLite): consistent copy, checksums, restore recreates data and files, tampering is refused, backup is private', () => {
  const root = mkdtempSync(join(tmpdir(), 'sbbk-')); const data = join(root, 'data'); mkdirSync(join(data, 'files', 't1'), { recursive: true }); writeFileSync(join(data, 'files', 't1', 'a.txt'), 'file-bytes');
  const db = new Db(join(data, 'sitebid.db')); db.migrate(); db.run(`INSERT INTO tenants (id,name,slug,created_at,updated_at) VALUES ('t1','Bk','bk-co','x','x')`); db.close();
  const env = { SITEBID_DATA_DIR: data, DATABASE_URL: '' }; const b = sh('backup.sh', [join(root, 'out')], env); assert.equal(b.status, 0, b.stderr); const dir = join(root, 'out', readdirSync(join(root, 'out'))[0]!);
  assert.equal((statSync(dir).mode & 0o777).toString(8), '700'); for (const f of ['db.sqlite', 'files.tar.gz', 'SHA256SUMS', 'manifest.json']) assert.ok(existsSync(join(dir, f)), f); assert.equal((statSync(join(dir, 'db.sqlite')).mode & 0o077), 0, 'no group/other access');
  assert.ok(!readFileSync(join(dir, 'manifest.json'), 'utf8').includes('ENC_KEY'));
  rmSync(join(data, 'sitebid.db')); rmSync(join(data, 'files'), { recursive: true }); const r = sh('restore.sh', [dir, '--yes'], env); assert.equal(r.status, 0, r.stderr);
  const back = new Db(join(data, 'sitebid.db')); assert.equal(back.get('SELECT name FROM tenants WHERE id = ?', ['t1'])!.name, 'Bk'); back.close(); assert.equal(readFileSync(join(data, 'files', 't1', 'a.txt'), 'utf8'), 'file-bytes');
  appendFileSync(join(dir, 'db.sqlite'), 'tamper'); const t = sh('restore.sh', [dir, '--yes'], env); assert.equal(t.status, 3); assert.match(t.stderr, /CHECKSUM MISMATCH/);
  assert.equal(sh('restore.sh', [join(root, 'nope'), '--yes'], env).status, 2);
});

const PG = process.env.SITEBID_TEST_PG;
test('BACKUP/RESTORE (PostgreSQL): pg_dump backup restores into a scratch database with identical row counts', { skip: !PG ? 'set SITEBID_TEST_PG to run' : false }, () => {
  const admin = PG!.replace(/\/[^/?]+(\?|$)/, '/postgres$1'); const url = (n: string) => PG!.replace(/\/[^/?]+(\?|$)/, `/${n}$1`); const name = 'sbbk_' + process.pid; const psql = (u: string, q: string) => spawnSync('psql', [u, '-Atqc', q], { encoding: 'utf8', env: { ...process.env, PATH: process.env.PATH + ':/usr/lib/postgresql/16/bin' } });
  assert.equal(psql(admin, `CREATE DATABASE ${name}`).status, 0);
  try {
    const db = new Db(url(name)); db.migrate(); db.run(`INSERT INTO tenants (id,name,slug,created_at,updated_at) VALUES ('t1','Bk','bk-co','x','x')`); db.close();
    const root = mkdtempSync(join(tmpdir(), 'sbbkpg-')); const env = { DATABASE_URL: url(name), SITEBID_DATA_DIR: join(root, 'data') }; const b = sh('backup.sh', [join(root, 'out')], env); assert.equal(b.status, 0, b.stderr); const dir = join(root, 'out', readdirSync(join(root, 'out'))[0]!);
    const v = sh('backup-verify.sh', [dir], { ...env, ADMIN_URL: admin }); assert.equal(v.status, 0, v.stderr + v.stdout); assert.match(v.stdout, /VERIFIED/);
    appendFileSync(join(dir, 'db.dump'), 'x'); assert.equal(sh('restore.sh', [dir, '--yes'], env).status, 3);
  } finally { psql(admin, `DROP DATABASE IF EXISTS ${name}`); }
});
