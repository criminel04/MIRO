export class ApiError extends Error { status: number; code: string; details: any; constructor(status: number, code: string, message: string, details?: any) { super(message); this.status = status; this.code = code; this.details = details; } }
export async function api<T = any>(method: string, path: string, body?: unknown, opts: { raw?: boolean; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-SB-CSRF': '1', ...(opts.headers ?? {}) }; let payload: BodyInit | undefined;
  if (body instanceof Blob || body instanceof ArrayBuffer) payload = body as BodyInit; else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res: Response; try { res = await fetch('/api/v1' + path, { method, headers, body: payload, credentials: 'same-origin' }); } catch { throw new ApiError(0, 'NETWORK', 'You appear to be offline or the server is unreachable.'); }
  if (opts.raw) return res as unknown as T;
  const text = await res.text(); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'ERROR', json?.error?.message ?? `Request failed (${res.status})`, json?.error?.details);
  return json as T;
}
export const get = <T = any>(p: string) => api<T>('GET', p); export const post = <T = any>(p: string, b: unknown = {}) => api<T>('POST', p, b); export const patch = <T = any>(p: string, b: unknown) => api<T>('PATCH', p, b); export const del = <T = any>(p: string) => api<T>('DELETE', p);
export const qs = (o: Record<string, string | number | undefined | null>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); const s = p.toString(); return s ? '?' + s : ''; };
