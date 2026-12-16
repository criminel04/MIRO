// Runs inside a worker thread: owns the PostgreSQL connection and answers requests from the main thread (see sync.ts).
import { parentPort, workerData } from 'node:worker_threads';
import { PgClient } from './wire.ts';

const { flag, port, cfg } = workerData as { flag: SharedArrayBuffer; port: import('node:worker_threads').MessagePort; cfg: any };
const f = new Int32Array(flag);
const client = new PgClient(cfg);
const reply = (m: unknown) => { port.postMessage(m); Atomics.store(f, 0, 1); Atomics.notify(f, 0); };
port.on('message', async (m: { op: string; sql?: string; params?: unknown[]; sp?: boolean }) => {
  try {
    if (m.op === 'connect') { await client.connect(); reply({ ok: true }); }
    else if (m.op === 'query') { const r = await client.query(m.sql!, m.params ?? [], !!m.sp); reply({ ok: true, r }); }
    else if (m.op === 'exec') { const r = await client.exec(m.sql!); reply({ ok: true, r }); }
    else if (m.op === 'close') { client.end(); reply({ ok: true }); }
  } catch (e: any) { reply({ ok: false, err: { message: String(e?.message ?? e), code: e?.code, detail: e?.detail, constraint: e?.constraint, table: e?.table, name: e?.name } }); }
});
parentPort?.postMessage('ready');
