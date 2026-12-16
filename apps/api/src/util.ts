import { randomUUID, randomBytes, createHash } from 'node:crypto';
export const uuid = (): string => randomUUID();
export const nowIso = (): string => new Date().toISOString();
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const token = (bytes = 32): string => randomBytes(bytes).toString('base64url');
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export class HttpError extends Error {
  status: number; code: string; details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}
export const bad = (m: string, d?: unknown) => new HttpError(422, 'VALIDATION', m, d);
export const forbidden = (m = 'Not permitted') => new HttpError(403, 'FORBIDDEN', m);
export const notFound = (m = 'Not found') => new HttpError(404, 'NOT_FOUND', m);
export const conflict = (m: string, d?: unknown) => new HttpError(409, 'CONFLICT', m, d);
export const unauth = (m = 'Authentication required') => new HttpError(401, 'UNAUTHENTICATED', m);
export function addDays(iso: string, days: number): string { const d = new Date(iso); d.setUTCDate(d.getUTCDate() + days); return d.toISOString(); }

/** True for a unique-constraint violation from either SQLite (message) or PostgreSQL (SQLSTATE 23505). */
export const isUniqueViolation = (e: unknown): boolean => /UNIQUE/.test((e as Error)?.message ?? '') || (e as { code?: string })?.code === '23505';
