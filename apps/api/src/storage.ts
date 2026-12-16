// SITEBID PRO 3.1 — file storage adapters. `local` (default; development and single-server installs) and `s3` (any S3-compatible object store:
// AWS S3, MinIO, Backblaze B2, Wasabi, Cloudflare R2 ...). The S3 adapter signs requests with AWS Signature V4 using node:crypto only.
// STATUS: the signer is checked against a published AWS test vector and the adapter against a local fake S3 server. It has NOT been run
// against a real object store in this build environment (no network access), so treat it as ADAPTER READY, UNVERIFIED against a live service.
// Every key must begin with "<tenant_id>/"; callers pass the tenant they authorised, so one tenant can never address another tenant's object.
import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export interface StorageAdapter { kind: 'local' | 's3'; put(tenantId: string, key: string, data: Buffer): Promise<void>; get(tenantId: string, key: string): Promise<Buffer | null>; delete(tenantId: string, key: string): Promise<void>; exists(tenantId: string, key: string): Promise<boolean>; describe(): Record<string, unknown>; }
const KEY_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.[a-z0-9]{1,8}$/;
export function checkKey(tenantId: string, key: string): void { if (!KEY_RE.test(key) || !key.startsWith(tenantId + '/')) throw new Error('storage key does not belong to this tenant'); }

export function localStorageAdapter(root: string): StorageAdapter {
  const base = resolve(root, 'files'); const path = (tenantId: string, key: string) => { checkKey(tenantId, key); const p = resolve(base, key); if (!p.startsWith(base + sep)) throw new Error('path traversal refused'); return p; };
  return { kind: 'local',
    async put(t, k, d) { const p = path(t, k); await mkdir(join(base, t), { recursive: true, mode: 0o700 }); await writeFile(p, d, { mode: 0o600 }); },
    async get(t, k) { try { return await readFile(path(t, k)); } catch (e) { if ((e as any).code === 'ENOENT') return null; throw e; } },
    async delete(t, k) { await rm(path(t, k), { force: true }); },
    async exists(t, k) { try { await stat(path(t, k)); return true; } catch { return false; } },
    describe: () => ({ kind: 'local', directory: base, note: 'Local disk: single server only. Not suitable for several application instances.' }) };
}

// ---- AWS Signature Version 4
const sha = (d: string | Buffer) => createHash('sha256').update(d).digest('hex'); const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
export interface SignInput { method: string; path: string; query?: Record<string, string>; headers: Record<string, string>; payloadHash: string; region: string; service: string; accessKeyId: string; secretAccessKey: string; amzDate: string; sessionToken?: string }
/** Returns the Authorization header value. `headers` must already contain host and x-amz-date (and x-amz-content-sha256 for S3). */
export function sigV4Authorization(i: SignInput): string {
  const hdrs: Record<string, string> = {}; for (const [k, v] of Object.entries(i.headers)) hdrs[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' '); if (i.sessionToken) hdrs['x-amz-security-token'] = i.sessionToken;
  const names = Object.keys(hdrs).sort(); const canonHeaders = names.map((n) => `${n}:${hdrs[n]}\n`).join(''); const signed = names.join(';');
  const canonQuery = Object.entries(i.query ?? {}).map(([k, v]) => [enc(k), enc(v)] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonPath = i.path.split('/').map((s) => enc(decodeURIComponent(s))).join('/') || '/';
  const canonical = [i.method, canonPath, canonQuery, canonHeaders, signed, i.payloadHash].join('\n'); const day = i.amzDate.slice(0, 8); const scope = `${day}/${i.region}/${i.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', i.amzDate, scope, sha(canonical)].join('\n'); const kSigning = hmac(hmac(hmac(hmac('AWS4' + i.secretAccessKey, day), i.region), i.service), 'aws4_request');
  return `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${createHmac('sha256', kSigning).update(toSign).digest('hex')}`;
}

export interface S3Config { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; pathStyle: boolean; sse: string | null; timeoutMs: number }
export function s3ConfigFromEnv(): S3Config | null {
  const e = process.env; if (e.SITEBID_STORAGE !== 's3') return null; const need = ['SITEBID_S3_ENDPOINT', 'SITEBID_S3_BUCKET', 'SITEBID_S3_REGION', 'SITEBID_S3_ACCESS_KEY_ID', 'SITEBID_S3_SECRET_ACCESS_KEY'].filter((k) => !e[k]); if (need.length) throw new Error(`SITEBID_STORAGE=s3 needs ${need.join(', ')}`);
  const u = new URL(e.SITEBID_S3_ENDPOINT!); if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && e.SITEBID_S3_ALLOW_INSECURE_LOCAL === '1')) throw new Error('SITEBID_S3_ENDPOINT must be https (http only for loopback with SITEBID_S3_ALLOW_INSECURE_LOCAL=1)');
  return { endpoint: e.SITEBID_S3_ENDPOINT!.replace(/\/$/, ''), bucket: e.SITEBID_S3_BUCKET!, region: e.SITEBID_S3_REGION!, accessKeyId: e.SITEBID_S3_ACCESS_KEY_ID!, secretAccessKey: e.SITEBID_S3_SECRET_ACCESS_KEY!, pathStyle: e.SITEBID_S3_PATH_STYLE !== '0', sse: e.SITEBID_S3_SSE ?? null, timeoutMs: 30000 };
}
export function s3StorageAdapter(cfg: S3Config): StorageAdapter {
  const ep = new URL(cfg.endpoint);
  const call = async (method: string, tenantId: string, key: string, body?: Buffer): Promise<Response> => {
    checkKey(tenantId, key); const host = cfg.pathStyle ? ep.host : `${cfg.bucket}.${ep.host}`; const path = (cfg.pathStyle ? `${ep.pathname.replace(/\/$/, '')}/${cfg.bucket}/` : `${ep.pathname.replace(/\/$/, '')}/`) + key;
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''); const payloadHash = sha(body ?? ''); const headers: Record<string, string> = { host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash }; if (cfg.sse && method === 'PUT') headers['x-amz-server-side-encryption'] = cfg.sse;
    const authorization = sigV4Authorization({ method, path, headers, payloadHash, region: cfg.region, service: 's3', accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, amzDate });
    const { host: _h, ...send } = headers; void _h; return fetch(`${ep.protocol}//${host}${path}`, { method, headers: { ...send, authorization, ...(body ? { 'content-length': String(body.length) } : {}) }, body: body as unknown as BodyInit | undefined, signal: AbortSignal.timeout(cfg.timeoutMs), redirect: 'error' });
  };
  const fail = async (what: string, r: Response) => { throw new Error(`object store ${what} failed: HTTP ${r.status}`); };
  return { kind: 's3',
    async put(t, k, d) { const r = await call('PUT', t, k, d); if (!r.ok) await fail('PUT', r); },
    async get(t, k) { const r = await call('GET', t, k); if (r.status === 404) return null; if (!r.ok) await fail('GET', r); return Buffer.from(await r.arrayBuffer()); },
    async delete(t, k) { const r = await call('DELETE', t, k); if (!r.ok && r.status !== 404) await fail('DELETE', r); },
    async exists(t, k) { const r = await call('HEAD', t, k); if (r.status === 404) return false; if (!r.ok) await fail('HEAD', r); return true; },
    describe: () => ({ kind: 's3', endpoint_host: ep.host, bucket: cfg.bucket, region: cfg.region, path_style: cfg.pathStyle, server_side_encryption: cfg.sse, verified_against_live_service: false }) };
}
let cached: { sig: string; a: StorageAdapter } | null = null;
export function storage(dataDir: string): StorageAdapter {
  const s3 = s3ConfigFromEnv(); const sig = s3 ? `s3|${s3.endpoint}|${s3.bucket}` : `local|${dataDir}`; if (cached?.sig === sig) return cached.a; const a = s3 ? s3StorageAdapter(s3) : localStorageAdapter(dataDir); cached = { sig, a }; return a;
}
