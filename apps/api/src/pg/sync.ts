/**
 * Synchronous facade over the async PostgreSQL client. The existing code base is synchronous end-to-end (it was written against
 * node:sqlite), so the connection lives in a worker thread and the calling thread blocks with Atomics.wait until the reply arrives.
 *
 * Consequences (documented in docs/POSTGRES.md): ONE connection per process, so no pooling and no parallel queries; a slow query
 * blocks the event loop exactly like a SQLite call did. Multiple application instances can share one PostgreSQL server (each has its
 * own connection), but this adapter is not a connection pool.
 */
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import type { PgConfig, PgResult } from './wire.ts';
import { PgError } from './wire.ts';

export class SyncPg {
  private worker: Worker; private port: import('node:worker_threads').MessagePort; private f: Int32Array; private closed = false; private timeoutMs: number;
  constructor(cfg: PgConfig, timeoutMs = 30000) {
    this.timeoutMs = timeoutMs;
    const sab = new SharedArrayBuffer(4); this.f = new Int32Array(sab); const ch = new MessageChannel(); this.port = ch.port1;
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { flag: sab, port: ch.port2, cfg }, transferList: [ch.port2] });
    this.worker.unref();
    // wait for the worker to boot (it posts 'ready' on the worker's own port; we poll via the first request instead)
    this.call({ op: 'connect' }, 20000);
  }
  private call(m: Record<string, unknown>, timeout = this.timeoutMs): any {
    if (this.closed) throw new Error('postgres connection closed');
    Atomics.store(this.f, 0, 0); this.port.postMessage(m);
    const r = Atomics.wait(this.f, 0, 0, timeout); if (r === 'timed-out') throw new Error('postgres query timed out');
    const got = receiveMessageOnPort(this.port); if (!got) throw new Error('postgres bridge: no reply');
    const v = got.message as any;
    if (!v.ok) { const e = new PgError({ M: v.err.message, C: v.err.code ?? '', D: v.err.detail ?? '', n: v.err.constraint ?? '', t: v.err.table ?? '' }); throw e; }
    return v;
  }
  query(sql: string, params: unknown[] = [], savepoint = false): PgResult { return this.call({ op: 'query', sql, params, sp: savepoint }).r; }
  exec(sql: string): PgResult[] { return this.call({ op: 'exec', sql }).r; }
  close() { if (this.closed) return; try { this.call({ op: 'close' }, 2000); } catch { /* ignore */ } this.closed = true; this.port.close(); void this.worker.terminate(); }
}
