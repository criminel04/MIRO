import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso } from './util.ts';
import { parseUrl } from './pg/wire.ts';
import { SyncPg } from './pg/sync.ts';

export type Row = Record<string, any>;
export type Dialect = 'sqlite' | 'postgres';
export interface RunResult { changes: number; }
export interface FkInfo { table: string; from: string; }

/** Rewrites the (small) SQLite-flavoured SQL dialect used by the application into PostgreSQL: ? -> $n, LIKE -> ILIKE (SQLite LIKE is ASCII case-insensitive), IS ? -> IS NOT DISTINCT FROM $n. */
export function toPg(sql: string): string {
  let out = '', n = 0, i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === "'") { let j = i + 1; while (j < sql.length) { if (sql[j] === "'" && sql[j + 1] === "'") j += 2; else if (sql[j] === "'") break; else j++; } out += sql.slice(i, j + 1); i = j + 1; continue; }
    if (ch === '?') { out += '$' + (++n); i++; continue; }
    out += ch; i++;
  }
  return out.replace(/\bIS\s+(\$\d+)/g, 'IS NOT DISTINCT FROM $1').replace(/\bIS\s+NOT\s+NOT\s+DISTINCT/g, 'IS NOT DISTINCT').replace(/\bLIKE\b/g, 'ILIKE').replace(/\bNOT\s+ILIKE\b/g, 'NOT ILIKE');
}

/**
 * Database facade. `new Db(':memory:' | '/path/file.db')` uses node:sqlite (EXPERIMENTAL in Node 22); `new Db('postgres://user:pw@host:5432/db?schema=name')`
 * uses the in-repo PostgreSQL client through a synchronous worker bridge (single connection, no pooling; see docs/POSTGRES.md).
 */
export class Db {
  dialect: Dialect;
  raw!: DatabaseSync;               // sqlite only
  private pg?: SyncPg; private schema?: string; private ownsSchema = false;
  private txDepth = 0;
  constructor(target = ':memory:') {
    if (/^postgres(ql)?:/.test(target)) {
      this.dialect = 'postgres';
      const u = new URL(target); const schema = u.searchParams.get('schema'); u.searchParams.delete('schema');
      this.pg = new SyncPg(parseUrl(u.toString()));
      if (schema) { if (!/^[a-z_][a-z0-9_]{0,40}$/.test(schema)) throw new Error('invalid schema name'); this.schema = schema; this.pg.exec(`CREATE SCHEMA IF NOT EXISTS ${schema}; SET search_path TO ${schema}`); this.ownsSchema = u.searchParams.get('drop') === '1' || target.includes('drop=1'); }
    } else {
      this.dialect = 'sqlite';
      this.raw = new DatabaseSync(target);
      this.raw.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    }
  }
  private pgQuery(sql: string, params: unknown[]) {
    try { return this.pg!.query(toPg(sql), params, this.txDepth > 0); } catch (e) { (e as { sql?: string }).sql = sql; throw e; }
  }
  private stripRowid(sql: string, rows: Row[]): Row[] {
    if (!rows.length || !('rowid' in rows[0]!)) return rows;
    const sel = /^\s*select\s+([\s\S]*?)\s+from\b/i.exec(sql)?.[1] ?? ''; if (/\browid\b/i.test(sel)) return rows;
    for (const r of rows) delete r.rowid; return rows;
  }
  /** Executes one or more statements without parameters (DDL, migrations). */
  exec(sql: string): void { if (this.pg) this.pg.exec(sql); else this.raw.exec(sql); }
  migrate(): string[] {
    const base = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
    const common = readdirSync(base).filter((f) => f.endsWith('.sql') && !/sqlite/.test(f)).map((f) => ({ f, p: join(base, f) }));
    const mine = this.dialect === 'sqlite' ? readdirSync(base).filter((f) => f.endsWith('.sql') && /sqlite/.test(f)).map((f) => ({ f, p: join(base, f) })) : (existsSync(join(base, 'pg')) ? readdirSync(join(base, 'pg')).filter((f) => f.endsWith('.sql')).map((f) => ({ f, p: join(base, 'pg', f) })) : []);
    const files = [...common, ...mine].sort((a, b) => a.f.localeCompare(b.f));
    this.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(this.all('SELECT name FROM schema_migrations').map((r) => r.name));
    const ran: string[] = [];
    for (const { f, p } of files) {
      if (applied.has(f)) continue;
      this.exec('BEGIN');
      try { this.exec(readFileSync(p, 'utf8')); this.run('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', [f, nowIso()]); this.exec('COMMIT'); ran.push(f); }
      catch (e) { try { this.exec('ROLLBACK'); } catch { /* ignore */ } throw new Error(`migration ${f} failed: ${(e as Error).message}`); }
    }
    return ran;
  }
  run(sql: string, params: unknown[] = []): RunResult {
    if (this.pg) { const r = this.pgQuery(sql, params); return { changes: r.rowCount }; }
    const r = this.raw.prepare(sql).run(...(params as SQLInputValue[])); return { changes: Number(r.changes) };
  }
  all(sql: string, params: unknown[] = []): Row[] {
    if (this.pg) return this.stripRowid(sql, this.pgQuery(sql, params).rows);
    return this.raw.prepare(sql).all(...(params as SQLInputValue[])) as Row[];
  }
  get(sql: string, params: unknown[] = []): Row | undefined { return this.all(sql, params)[0]; }
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) { this.txDepth++; try { return fn(); } finally { this.txDepth--; } }
    this.exec(this.pg ? 'BEGIN' : 'BEGIN IMMEDIATE'); this.txDepth = 1;
    try { const r = fn(); this.exec('COMMIT'); return r; } catch (e) { try { this.exec('ROLLBACK'); } catch { /* connection lost */ } throw e; } finally { this.txDepth = 0; }
  }
  close() { if (this.pg) { if (this.ownsSchema && this.schema) { try { this.pg.exec(`DROP SCHEMA ${this.schema} CASCADE`); } catch { /* ignore */ } } this.pg.close(); } else this.raw.close(); }

  // ---- dialect-neutral introspection and maintenance helpers (used by export/restore/purge and the migration test) ----
  tables(): string[] {
    return this.pg ? this.all(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`).map((r) => r.name)
      : this.all(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).map((r) => r.name);
  }
  columns(t: string): string[] {
    if (!/^[a-z_0-9]+$/.test(t)) throw new Error('bad table name');
    return this.pg ? this.all(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name <> 'rowid' ORDER BY ordinal_position`, [t]).map((r) => r.name)
      : this.all(`PRAGMA table_info(${t})`).map((c) => c.name);
  }
  foreignKeys(t: string): FkInfo[] {
    if (!/^[a-z_0-9]+$/.test(t)) throw new Error('bad table name');
    if (!this.pg) return this.all(`PRAGMA foreign_key_list(${t})`).map((f) => ({ table: f.table, from: f.from }));
    return this.all(`SELECT DISTINCT ccu.table_name AS "table", kcu.column_name AS "from" FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = current_schema() AND tc.table_name = ?`, [t]) as FkInfo[];
  }
  /** column lists of UNIQUE constraints/indexes, e.g. ['tenant_id,id'] */
  uniqueKeys(t: string): string[] {
    if (!this.pg) return this.all(`PRAGMA index_list(${t})`).filter((i) => i.unique).map((i) => this.all(`PRAGMA index_info(${i.name})`).map((c) => c.name).join(','));
    return this.all(`SELECT string_agg(a.attname, ',' ORDER BY k.ord) AS cols FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE i.indisunique AND n.nspname = current_schema() AND c.relname = ? GROUP BY i.indexrelid`, [t]).map((r) => r.cols);
  }
  triggerNames(): string[] {
    return this.pg ? this.all(`SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND n.nspname = current_schema()`).map((r) => r.name)
      : this.all(`SELECT name FROM sqlite_master WHERE type='trigger'`).map((r) => r.name);
  }
  foreignKeysEnabled(): boolean { return this.pg ? true : this.get('PRAGMA foreign_keys')!.foreign_keys === 1; }
  /** Postpone foreign-key checks to the end of the current transaction. */
  deferForeignKeys() { if (this.pg) this.exec('SET CONSTRAINTS ALL DEFERRED'); else this.exec('PRAGMA defer_foreign_keys = ON'); }
  /** Returns violated relationships now (and leaves constraints immediate on PostgreSQL). */
  checkForeignKeys(): { table: string; detail?: string }[] {
    if (!this.pg) return this.all('PRAGMA foreign_key_check').map((r) => ({ table: r.table as string }));
    try { this.exec('SET CONSTRAINTS ALL IMMEDIATE'); return []; } catch (e) { return [{ table: (e as any).table || '', detail: (e as Error).message }]; }
  }
  /** Runs `fn` with append-only DELETE protection lifted. SQLite: triggers are dropped and re-created; PostgreSQL: a transaction-local setting honoured by the trigger function. Call inside tx(). */
  withPurgeMode<T>(fn: () => T): T {
    if (this.pg) { this.exec(`SET LOCAL sitebid.purge = 'on'`); try { return fn(); } finally { this.exec(`SET LOCAL sitebid.purge = 'off'`); } }
    const trig = this.all(`SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE '%no_delete%'`); for (const t of trig) this.exec(`DROP TRIGGER ${t.name}`);
    try { return fn(); } finally { for (const t of trig) this.exec(t.sql); }
  }
  /** TEST HELPER ONLY: disables one protective trigger so tests can simulate tampering by a database administrator. */
  testDisableTrigger(table: string, name: string) { if (this.pg) this.exec(`ALTER TABLE ${table} DISABLE TRIGGER ${name}`); else this.exec(`DROP TRIGGER ${name}`); }
}
