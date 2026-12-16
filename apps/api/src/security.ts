import { createHash, randomBytes } from 'node:crypto';
import type { App } from './core.ts';
import { nowIso, uuid } from './util.ts';

export type Severity = 'info' | 'warning' | 'critical';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function raiseAlert(app: App, a: { tenantId?: string | null; userId?: string | null; kind: string; severity: Severity; detail: string; ip?: string }): void {
  app.db.run('INSERT INTO security_alerts (id,tenant_id,user_id,kind,severity,detail,ip,created_at) VALUES (?,?,?,?,?,?,?,?)', [uuid(), a.tenantId ?? null, a.userId ?? null, a.kind, a.severity, a.detail.slice(0, 500), a.ip ?? null, nowIso()]);
}

/** 10 single-use recovery codes shown once; only SHA-256 hashes are stored. */
export function newRecoveryCodes(): { codes: string[]; hashes: string } {
  const codes = Array.from({ length: 10 }, () => { const b = randomBytes(8).toString('hex'); return `${b.slice(0, 4)}-${b.slice(4, 8)}-${b.slice(8, 12)}-${b.slice(12)}`; });
  return { codes, hashes: JSON.stringify(codes.map((c) => sha(c))) };
}
/** Consumes a recovery code if valid. Returns the number of codes left, or null when invalid. */
export function consumeRecoveryCode(app: App, userId: string, code: string): number | null {
  const u = app.db.get('SELECT mfa_recovery_hashes FROM users WHERE id = ?', [userId]); if (!u?.mfa_recovery_hashes) return null;
  const list: string[] = JSON.parse(u.mfa_recovery_hashes); const h = sha(code.trim().toLowerCase()); const i = list.indexOf(h); if (i < 0) return null;
  list.splice(i, 1); app.db.run('UPDATE users SET mfa_recovery_hashes = ? WHERE id = ?', [JSON.stringify(list), userId]); return list.length;
}

/** Called after a successful login. A login from an IP never seen before for this user (when the user has history) raises a warning; many failures from one IP raise a critical alert. */
export function assessLogin(app: App, user: { id: string; email: string }, ip: string, ua: string, tenantId: string | null): { new_device: boolean } {
  const prior = app.db.all('SELECT ip, user_agent FROM login_history WHERE user_id = ? AND ok = 1', [user.id]);
  const newIp = prior.length > 0 && !prior.some((r) => r.ip === ip);
  if (newIp) raiseAlert(app, { tenantId, userId: user.id, kind: 'new_ip_login', severity: prior.some((r) => r.user_agent === ua) ? 'info' : 'warning', detail: `Sign-in for ${user.email} from an IP address not seen before`, ip });
  return { new_device: newIp };
}
export function assessFailures(app: App, ip: string): void {
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const n = app.db.get('SELECT COUNT(*) AS n FROM login_history WHERE ok = 0 AND ip = ? AND at > ?', [ip, since])!.n as number;
  if (n >= 8) { const recent = app.db.get(`SELECT 1 AS x FROM security_alerts WHERE kind = 'credential_stuffing' AND ip = ? AND created_at > ?`, [ip, new Date(Date.now() - 3600_000).toISOString()]); if (!recent) raiseAlert(app, { kind: 'credential_stuffing', severity: 'critical', detail: `${n} failed sign-ins from one IP address in 10 minutes`, ip }); }
}

/**
 * Retention: removes operational records older than the tenant's retention_days (never the audit log, never business records).
 * Security/session tables use the platform setting `security_retention_days` (default 365).
 */
export function applyRetention(app: App, tenantId: string): Record<string, number> {
  const t = app.db.get('SELECT retention_days FROM tenants WHERE id = ?', [tenantId]); if (!t) return {};
  const cut = new Date(Date.now() - Number(t.retention_days) * 86400_000).toISOString(); const out: Record<string, number> = {};
  const del = (name: string, sql: string, params: unknown[]) => { out[name] = app.db.run(sql, params).changes; };
  del('notifications', `DELETE FROM notifications WHERE tenant_id = ? AND created_at < ?`, [tenantId, cut]);
  del('webhook_deliveries', `DELETE FROM webhook_deliveries WHERE tenant_id = ? AND status IN ('delivered','dead') AND created_at < ?`, [tenantId, cut]);
  del('sync_operations', `DELETE FROM sync_operations WHERE tenant_id = ? AND status = 'applied' AND created_at < ?`, [tenantId, cut]);
  del('security_alerts', `DELETE FROM security_alerts WHERE tenant_id = ? AND created_at < ?`, [tenantId, cut]);
  return out;
}
export function applyPlatformRetention(app: App): Record<string, number> {
  const r = app.db.get(`SELECT value FROM platform_settings WHERE key = 'security_retention_days'`); const days = Number(r?.value ?? 365);
  const cut = new Date(Date.now() - days * 86400_000).toISOString();
  return { login_history: app.db.run('DELETE FROM login_history WHERE at < ?', [cut]).changes, sessions: app.db.run('DELETE FROM sessions WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?', [cut, cut]).changes, password_resets: app.db.run('DELETE FROM password_resets WHERE expires_at < ?', [cut]).changes };
}
