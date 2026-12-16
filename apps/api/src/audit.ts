import type { App, Principal } from './core.ts';
import { nowIso, sha256, uuid } from './util.ts';

export interface Actor { tenantId: string | null; userId: string | null; kind: 'user' | 'api_key' | 'system' | 'ai' | 'platform'; ip?: string; }
export function actorOf(p: Principal | null, ip = ''): Actor {
  if (!p) return { tenantId: null, userId: null, kind: 'system', ip };
  return { tenantId: p.tenantId || null, userId: p.userId ?? p.apiKeyId, kind: p.kind === 'api_key' ? 'api_key' : 'user', ip };
}
/** Append-only, hash-chained audit entry (per tenant chain). */
export function audit(app: App, a: Actor, action: string, entity?: string, entityId?: string, summary?: string): void {
  const prev = app.db.get('SELECT hash FROM audit_logs WHERE tenant_id IS ? ORDER BY rowid DESC LIMIT 1', [a.tenantId]);
  const id = uuid(), at = nowIso();
  const hash = sha256([prev?.hash ?? '', id, a.tenantId, a.userId, a.kind, action, entity, entityId, summary, at].join('|'));
  app.db.run('INSERT INTO audit_logs (id, tenant_id, actor_user_id, actor_kind, action, entity, entity_id, summary, ip, at, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [id, a.tenantId, a.userId, a.kind, action, entity ?? null, entityId ?? null, summary?.slice(0, 500) ?? null, a.ip ?? null, at, prev?.hash ?? null, hash]);
}
export function verifyAuditChain(app: App, tenantId: string | null): { ok: boolean; checked: number; brokenAt?: string } {
  const rows = app.db.all('SELECT * FROM audit_logs WHERE tenant_id IS ? ORDER BY rowid', [tenantId]);
  let prev: string | null = null;
  for (const r of rows) {
    const h = sha256([prev ?? '', r.id, r.tenant_id, r.actor_user_id, r.actor_kind, r.action, r.entity, r.entity_id, r.summary, r.at].join('|'));
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, checked: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}
