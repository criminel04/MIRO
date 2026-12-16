/** Offline queue (IndexedDB) + sync client. Operations are idempotent (op_id) and conflicts come back from the server for explicit resolution. */
import { api } from './api.ts';
export interface QueuedOp { op_id: string; entity: string; entity_id: string; action: 'create' | 'update'; payload: Record<string, unknown>; base_version?: number | null; queued_at: string; label: string; status: 'queued' | 'rejected' | 'conflict'; reason?: string; }
const DB = 'sitebid-offline', VER = 1;
function open(): Promise<IDBDatabase> { return new Promise((res, rej) => { const r = indexedDB.open(DB, VER); r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'op_id' }); if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> { const d = await open(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => { d.close(); res(r ? (r as IDBRequest<T>).result : undefined); }; t.onerror = () => rej(t.error); }); }
export const newId = (): string => crypto.randomUUID();
export async function enqueue(op: Omit<QueuedOp, 'op_id' | 'queued_at' | 'status'> & { op_id?: string }): Promise<QueuedOp> { const full: QueuedOp = { op_id: op.op_id ?? newId(), queued_at: new Date().toISOString(), status: 'queued', ...op } as QueuedOp; await tx('ops', 'readwrite', (s) => s.put(full)); window.dispatchEvent(new Event('sb-queue')); return full; }
export async function listOps(): Promise<QueuedOp[]> { return ((await tx<QueuedOp[]>('ops', 'readonly', (s) => s.getAll())) ?? []).sort((a, b) => a.queued_at.localeCompare(b.queued_at)); }
export async function removeOp(id: string) { await tx('ops', 'readwrite', (s) => s.delete(id)); window.dispatchEvent(new Event('sb-queue')); }
export const kvGet = async <T = unknown>(k: string) => (await tx<T>('kv', 'readonly', (s) => s.get(k))) as T | undefined;
export const kvSet = async (k: string, v: unknown) => { await tx('kv', 'readwrite', (s) => s.put(v, k)); };
export function deviceId(): string { let d = localStorage.getItem('sb_device'); if (!d) { d = 'web-' + newId().slice(0, 8); try { localStorage.setItem('sb_device', d); } catch { /* private mode */ } } return d; }
let syncing = false;
export async function syncNow(): Promise<{ sent: number; applied: number; conflicts: number; rejected: number; offline: boolean }> {
  if (syncing) return { sent: 0, applied: 0, conflicts: 0, rejected: 0, offline: false }; syncing = true;
  try {
    const ops = (await listOps()).filter((o) => o.status === 'queued'); if (!ops.length) return { sent: 0, applied: 0, conflicts: 0, rejected: 0, offline: false };
    let r: any; try { r = await api('POST', '/sync/push', { device_id: deviceId(), operations: ops.map(({ op_id, entity, entity_id, action, payload, base_version }) => ({ op_id, entity, entity_id, action, payload, base_version })) }); } catch (e: any) { if (e.status === 0) return { sent: 0, applied: 0, conflicts: 0, rejected: 0, offline: true }; throw e; }
    let applied = 0, conflicts = 0, rejected = 0;
    for (const x of r.results) { if (x.status === 'applied') { applied++; await removeOp(x.op_id); } else if (x.status === 'conflict') { conflicts++; await removeOp(x.op_id); } else { rejected++; const o = ops.find((q) => q.op_id === x.op_id); if (o) await tx('ops', 'readwrite', (s) => s.put({ ...o, status: 'rejected', reason: x.reason })); } }
    window.dispatchEvent(new Event('sb-queue')); window.dispatchEvent(new CustomEvent('sb-synced', { detail: { applied, conflicts, rejected } })); return { sent: ops.length, applied, conflicts, rejected, offline: false };
  } finally { syncing = false; }
}
export async function pullJobs(): Promise<any> { const d = await api('GET', '/sync/pull'); await kvSet('pull', { at: new Date().toISOString(), data: d }); return d; }
export const cachedPull = async (): Promise<{ at: string; data: any } | undefined> => kvGet('pull');
