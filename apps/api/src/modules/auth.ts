import { assessFailures, assessLogin, consumeRecoveryCode, newRecoveryCodes, raiseAlert, applyRetention } from '../security.ts';
import { featureEnabled } from '../plans.ts';
import type { App, Ctx } from '../core.ts';
import { need } from '../core.ts';
import { HttpError, addDays, bad, conflict, forbidden, notFound, nowIso, sha256, token, unauth, uuid } from '../util.ts';
import { decrypt, encrypt, hashPassword, newTotpSecret, passwordPolicy, verifyPassword, verifyTotp } from '../crypto.ts';
import { ALL_PERMISSIONS, SYSTEM_ROLES, describePermissions } from '../rbac.ts';
import { actorOf, audit, verifyAuditChain } from '../audit.ts';
import { RESOURCES } from '../schema.ts';

export interface NewTenant { name: string; slug?: string; country?: string; currency?: string; locale?: string; timezone?: string; unitSystem?: 'imperial' | 'metric'; isDemo?: boolean; plan?: string; trialDays?: number; }

export function slugify(s: string): string { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workspace'; }

/** Creates a tenant with system roles, a default branch and default pipeline. Must run inside a transaction. */
export function createTenant(app: App, t: NewTenant): { tenantId: string; roleIds: Record<string, string>; branchId: string } {
  const id = uuid(), now = nowIso();
  let slug = t.slug ?? slugify(t.name); if (app.db.get('SELECT 1 FROM tenants WHERE slug = ?', [slug])) slug = `${slug}-${token(3).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
  const metric = (t.unitSystem ?? ((t.country ?? 'US') === 'US' ? 'imperial' : 'metric')) === 'metric';
  app.db.run('INSERT INTO tenants (id,name,slug,status,plan_key,country,currency,locale,timezone,unit_system,is_demo,trial_ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [id, t.name, slug, 'trial', t.plan ?? 'starter', t.country ?? 'US', t.currency ?? 'USD', t.locale ?? 'en-US', t.timezone ?? 'UTC', metric ? 'metric' : 'imperial', t.isDemo ? 1 : 0, addDays(now, t.trialDays ?? 30), now, now]);
  const roleIds: Record<string, string> = {};
  for (const r of SYSTEM_ROLES) {
    const rid = uuid(); roleIds[r.key] = rid;
    app.db.run('INSERT INTO roles (id,tenant_id,key,name,is_system,description,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)', [rid, id, r.key, r.name, r.description, now, now]);
    for (const p of new Set(r.perms)) app.db.run('INSERT INTO role_permissions (tenant_id,role_id,permission) VALUES (?,?,?)', [id, rid, p]);
  }
  const branchId = uuid();
  app.db.run('INSERT INTO branches (id,tenant_id,name,code,country,currency,timezone,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [branchId, id, 'Main branch', 'MAIN', t.country ?? 'US', t.currency ?? 'USD', t.timezone ?? 'UTC', now, now]);
  const stages: [string, number, number, number, number][] = [['Lead', 1, 10, 0, 0], ['Site visit', 2, 25, 0, 0], ['Bid sent', 3, 50, 0, 0], ['Negotiation', 4, 75, 0, 0], ['Won', 5, 100, 1, 0], ['Lost', 6, 0, 0, 1]];
  for (const [n, pos, prob, won, lost] of stages) app.db.run('INSERT INTO pipeline_stages (id,tenant_id,name,position,probability_pct,is_won,is_lost,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [uuid(), id, n, pos, prob, won, lost, now, now]);
  audit(app, { tenantId: id, userId: null, kind: 'system' }, 'tenant.create', 'tenants', id, t.name);
  return { tenantId: id, roleIds, branchId };
}
export function createUser(app: App, email: string, name: string, password: string): string {
  const id = uuid(), now = nowIso();
  app.db.run('INSERT INTO users (id,email,name,password_hash,created_at,updated_at) VALUES (?,?,?,?,?,?)', [id, email.toLowerCase(), name, hashPassword(password), now, now]);
  return id;
}
export function addMembership(app: App, tenantId: string, userId: string, roleId: string, branchId: string | null = null, customerId: string | null = null) {
  if (!customerId) { const lim = app.db.get('SELECT p.max_users FROM tenants t JOIN subscription_plans p ON p.key = t.plan_key WHERE t.id = ?', [tenantId]); const n = app.db.get('SELECT COUNT(*) n FROM memberships WHERE tenant_id = ? AND customer_id IS NULL', [tenantId])!.n; if (lim?.max_users != null && n >= lim.max_users) throw new HttpError(402, 'PLAN_LIMIT', `The workspace plan allows ${lim.max_users} staff users`); }
  app.db.run('INSERT INTO memberships (tenant_id,user_id,role_id,branch_id,customer_id,created_at) VALUES (?,?,?,?,?,?)', [tenantId, userId, roleId, branchId, customerId, nowIso()]);
}

function newSession(c: Ctx, userId: string, tenantId: string | null, mfaVerified: boolean): string {
  const tok = token(32), id = uuid(), now = nowIso();
  c.app.db.run('INSERT INTO sessions (id,token_hash,user_id,tenant_id,created_at,expires_at,last_seen_at,ip,user_agent,mfa_verified) VALUES (?,?,?,?,?,?,?,?,?,?)', [id, sha256(tok), userId, tenantId, now, addDays(now, 7), now, c.ip, String(c.headers['user-agent'] ?? '').slice(0, 200), mfaVerified ? 1 : 0]);
  c.setCookie.push(`sb_session=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 86400}${c.app.production ? '; Secure' : ''}`);
  return tok;
}
function tenantsOf(app: App, userId: string) {
  return app.db.all(`SELECT t.id, t.name, t.slug, t.status, t.is_demo, r.key AS role, r.name AS role_name FROM memberships m JOIN tenants t ON t.id = m.tenant_id JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id WHERE m.user_id = ? AND m.status = 'active' ORDER BY t.name`, [userId]);
}

export function registerAuth(app: App) {
  app.post('/api/v1/auth/register', 'none', (c) => {
    if (process.env.SITEBID_ALLOW_REGISTER === '0') throw forbidden('Self-registration is disabled');
    { const reg = app.db.get(`SELECT value FROM platform_settings WHERE key = 'registration_open'`); if (reg && JSON.parse(reg.value) === false) throw forbidden('Self-registration is currently closed by the platform operator'); }
    const { company, name, email, password, country, currency } = c.body as Record<string, string>;
    if (!company || !name || !email || !password) throw bad('company, name, email and password are required');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Invalid email address');
    const pp = passwordPolicy(password); if (pp) throw bad(pp);
    return app.db.tx(() => {
      if (app.db.get('SELECT 1 FROM users WHERE email = ?', [email.toLowerCase()])) throw conflict('An account with this email already exists');
      const t = createTenant(app, { name: company, country, currency });
      const uid = createUser(app, email, name, password);
      addMembership(app, t.tenantId, uid, t.roleIds.owner!);
      audit(app, { tenantId: t.tenantId, userId: uid, kind: 'user', ip: c.ip }, 'user.register', 'users', uid, email);
      return { status: 201, body: { tenant_id: t.tenantId, user_id: uid } };
    });
  }, { rate: 'login' });

  app.post('/api/v1/auth/login', 'none', (c) => {
    const { email, password, totp, tenant_id, recovery_code } = c.body as Record<string, string>;
    if (!email || !password) throw bad('email and password are required');
    if (app.limited(`login:${email.toLowerCase()}`, 10, 60_000)) throw new HttpError(429, 'RATE_LIMITED', 'Too many attempts');
    const fail = (userId: string | null, reason: string): never => {
      app.db.run('INSERT INTO login_history (id,user_id,email,ok,reason,ip,user_agent,at) VALUES (?,?,?,?,?,?,?,?)', [uuid(), userId, email.toLowerCase(), 0, reason, c.ip, String(c.headers['user-agent'] ?? '').slice(0, 200), nowIso()]);
      assessFailures(app, c.ip);
      throw unauth('Invalid credentials');
    };
    const u = app.db.get('SELECT * FROM users WHERE email = ?', [email.toLowerCase()]);
    if (!u) { verifyPassword(password, hashPassword('x')); return fail(null, 'unknown_user'); }
    if (u.locked_until && u.locked_until > nowIso()) return fail(u.id, 'locked');
    if (u.status !== 'active') return fail(u.id, 'disabled');
    if (!verifyPassword(password, u.password_hash)) {
      const n = u.failed_logins + 1;
      app.db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', [n, n >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null, u.id]);
      if (n >= 5) audit(app, { tenantId: null, userId: u.id, kind: 'system', ip: c.ip }, 'security.account_locked', 'users', u.id, 'too many failed logins');
      return fail(u.id, 'bad_password');
    }
    let mfa = false;
    if (u.mfa_enabled) {
      if (!totp && !recovery_code) throw new HttpError(401, 'MFA_REQUIRED', 'A one-time code (or a recovery code) is required');
      if (recovery_code) {
        const left = consumeRecoveryCode(app, u.id, String(recovery_code)); if (left === null) return fail(u.id, 'bad_recovery_code');
        raiseAlert(app, { userId: u.id, kind: 'recovery_code_used', severity: 'warning', detail: `A recovery code was used to sign in as ${u.email}; ${left} left`, ip: c.ip }); audit(app, { tenantId: null, userId: u.id, kind: 'user', ip: c.ip }, 'security.recovery_code_used', 'users', u.id, `${left} codes left`);
      } else if (!verifyTotp(decrypt(u.mfa_secret_enc), totp!)) return fail(u.id, 'bad_totp');
      mfa = true;
    }
    app.db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', [u.id]);
    const tenants = tenantsOf(app, u.id);
    const chosen = tenant_id ? tenants.find((t) => t.id === tenant_id) : tenants.find((t) => t.status !== 'closed');
    if (tenant_id && !chosen) throw forbidden('Not a member of that workspace');
    const assessed = assessLogin(app, { id: u.id as string, email: u.email as string }, c.ip, String(c.headers['user-agent'] ?? '').slice(0, 200), chosen?.id ?? null);
    const sessionToken = newSession(c, u.id, chosen?.id ?? null, mfa || !u.mfa_enabled);
    app.db.run('INSERT INTO login_history (id,user_id,email,ok,reason,ip,user_agent,at) VALUES (?,?,?,?,?,?,?,?)', [uuid(), u.id, u.email, 1, null, c.ip, String(c.headers['user-agent'] ?? '').slice(0, 200), nowIso()]);
    audit(app, { tenantId: chosen?.id ?? null, userId: u.id, kind: 'user', ip: c.ip }, 'user.login', 'users', u.id);
    return { token: sessionToken, user: { id: u.id, email: u.email, name: u.name, mfa_enabled: !!u.mfa_enabled, is_platform_admin: !!u.is_platform_admin }, tenants, active_tenant: chosen?.id ?? null, new_device: assessed.new_device };
  }, { rate: 'login' });

  app.post('/api/v1/auth/logout', 'user', (c) => { app.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', [nowIso(), c.principal!.sessionId]); c.setCookie.push('sb_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); return { ok: true }; });
  app.get('/api/v1/auth/me', 'user', (c) => {
    const p = c.principal!; const u = app.db.get('SELECT id,email,name,mfa_enabled,is_platform_admin,locale FROM users WHERE id = ?', [p.userId])!;
    const tenant = p.tenantId ? app.db.get('SELECT id,name,slug,status,country,currency,locale,timezone,unit_system,brand_color,brand_name,is_demo,plan_key,tax_display_mode FROM tenants WHERE id = ?', [p.tenantId]) : null;
    return { user: { ...u, mfa_enabled: !!u.mfa_enabled, is_platform_admin: !!u.is_platform_admin }, tenant, role: p.roleKey, branch_id: p.branchId, customer_id: p.customerId, permissions: [...p.permissions].sort(), tenants: tenantsOf(app, p.userId!) };
  });
  app.get('/api/v1/auth/tenants', 'user', (c) => ({ data: tenantsOf(app, c.principal!.userId!) }));
  app.post('/api/v1/auth/switch-tenant', 'user', (c) => {
    const tid = String(c.body.tenant_id ?? ''); const p = c.principal!;
    const m = app.db.get(`SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'`, [tid, p.userId]);
    if (!m) throw forbidden('Not a member of that workspace');
    app.db.run('UPDATE sessions SET tenant_id = ? WHERE id = ?', [tid, p.sessionId]);
    audit(app, { tenantId: tid, userId: p.userId, kind: 'user', ip: c.ip }, 'user.switch_tenant', 'tenants', tid);
    return { ok: true, active_tenant: tid };
  });
  app.get('/api/v1/auth/sessions', 'user', (c) => ({ data: app.db.all('SELECT id, created_at, last_seen_at, ip, user_agent, expires_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC', [c.principal!.userId, nowIso()]) }));
  app.del('/api/v1/auth/sessions/:id', 'user', (c) => { const r = app.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ?', [nowIso(), c.params.id!, c.principal!.userId]); if (!Number(r.changes)) throw notFound(); return { ok: true }; });
  app.get('/api/v1/auth/login-history', 'user', (c) => ({ data: app.db.all('SELECT ok, reason, ip, user_agent, at FROM login_history WHERE user_id = ? ORDER BY at DESC LIMIT 50', [c.principal!.userId]) }));
  app.post('/api/v1/auth/password/change', 'user', (c) => {
    const { current, next } = c.body as Record<string, string>; const u = app.db.get('SELECT * FROM users WHERE id = ?', [c.principal!.userId])!;
    if (!verifyPassword(String(current ?? ''), u.password_hash)) throw forbidden('Current password is wrong');
    const pp = passwordPolicy(String(next ?? '')); if (pp) throw bad(pp);
    app.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [hashPassword(next!), nowIso(), u.id]);
    app.db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ?', [nowIso(), u.id, c.principal!.sessionId]);
    audit(app, actorOf(c.principal, c.ip), 'user.password_change', 'users', u.id);
    return { ok: true };
  });
  app.post('/api/v1/auth/password/forgot', 'none', (c) => {
    const email = String(c.body.email ?? '').toLowerCase(); const u = app.db.get('SELECT id FROM users WHERE email = ?', [email]);
    const out: Record<string, unknown> = { ok: true, message: 'If the account exists, reset instructions are sent by the configured email provider (not connected in this build).' };
    if (u) { const tok = token(32); app.db.run('INSERT INTO password_resets (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)', [uuid(), u.id, sha256(tok), addDays(nowIso(), 1)]); if (process.env.SITEBID_DEV_EXPOSE_TOKENS === '1') out.dev_token = tok; }
    return out;
  }, { rate: 'login' });
  app.post('/api/v1/auth/password/reset', 'none', (c) => {
    const { token: tk, password } = c.body as Record<string, string>; const pp = passwordPolicy(String(password ?? '')); if (pp) throw bad(pp);
    const r = app.db.get('SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL', [sha256(String(tk ?? ''))]);
    if (!r || r.expires_at < nowIso()) throw bad('Invalid or expired reset token');
    return app.db.tx(() => { app.db.run('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?', [hashPassword(password!), nowIso(), r.user_id]); app.db.run('UPDATE password_resets SET used_at = ? WHERE id = ?', [nowIso(), r.id]); app.db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ?', [nowIso(), r.user_id]); return { ok: true }; });
  }, { rate: 'login' });
  // MFA (TOTP)
  app.post('/api/v1/auth/mfa/setup', 'user', (c) => {
    const secret = newTotpSecret(); const u = app.db.get('SELECT email FROM users WHERE id = ?', [c.principal!.userId])!;
    app.db.run('UPDATE users SET mfa_secret_enc = ? WHERE id = ?', [encrypt(secret), c.principal!.userId]);
    return { secret, otpauth_uri: `otpauth://totp/SITEBID%20PRO:${encodeURIComponent(u.email)}?secret=${secret}&issuer=SITEBID%20PRO` };
  });
  app.post('/api/v1/auth/mfa/enable', 'user', (c) => {
    const u = app.db.get('SELECT * FROM users WHERE id = ?', [c.principal!.userId])!; if (!u.mfa_secret_enc) throw bad('Run MFA setup first');
    if (!verifyTotp(decrypt(u.mfa_secret_enc), String(c.body.code ?? ''))) throw bad('Invalid code');
    const rc = newRecoveryCodes(); app.db.run('UPDATE users SET mfa_enabled = 1, mfa_recovery_hashes = ? WHERE id = ?', [rc.hashes, u.id]); app.db.run('UPDATE sessions SET mfa_verified = 1 WHERE id = ?', [c.principal!.sessionId]);
    audit(app, actorOf(c.principal, c.ip), 'user.mfa_enable', 'users', u.id); return { ok: true, recovery_codes: rc.codes, recovery_note: 'Store these 10 single-use codes somewhere safe. They are shown only once. Each one can replace an authenticator code at sign-in.' };
  });
  app.post('/api/v1/auth/mfa/disable', 'user', (c) => {
    const u = app.db.get('SELECT * FROM users WHERE id = ?', [c.principal!.userId])!;
    if (!verifyPassword(String(c.body.password ?? ''), u.password_hash) || !u.mfa_secret_enc || !verifyTotp(decrypt(u.mfa_secret_enc), String(c.body.code ?? ''))) throw forbidden('Password or code is wrong');
    if (u.is_platform_admin) throw forbidden('Platform administrator accounts cannot disable MFA');
    app.db.run('UPDATE users SET mfa_enabled = 0, mfa_secret_enc = NULL, mfa_recovery_hashes = NULL WHERE id = ?', [u.id]); audit(app, actorOf(c.principal, c.ip), 'user.mfa_disable', 'users', u.id); return { ok: true };
  });
  app.post('/api/v1/auth/mfa/recovery-codes', 'user', (c) => {
    const u = app.db.get('SELECT * FROM users WHERE id = ?', [c.principal!.userId])!; if (!u.mfa_enabled) throw bad('MFA is not enabled');
    if (!verifyPassword(String(c.body.password ?? ''), u.password_hash) || !verifyTotp(decrypt(u.mfa_secret_enc), String(c.body.code ?? ''))) throw forbidden('Password or code is wrong');
    const rc = newRecoveryCodes(); app.db.run('UPDATE users SET mfa_recovery_hashes = ? WHERE id = ?', [rc.hashes, u.id]); audit(app, actorOf(c.principal, c.ip), 'user.mfa_recovery_regenerated', 'users', u.id); return { recovery_codes: rc.codes, note: 'Previous recovery codes no longer work.' };
  });
}

export function registerAdmin(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  app.get('/api/v1/admin/permissions', 'tenant', () => describePermissions(), { perm: 'admin:roles' });
  app.get('/api/v1/admin/roles', 'tenant', (c) => {
    const roles = app.db.all('SELECT id,key,name,is_system,description,version FROM roles WHERE tenant_id = ? ORDER BY is_system DESC, name', [c.principal!.tenantId]);
    return { data: roles.map((r) => ({ ...r, is_system: !!r.is_system, permissions: app.db.all('SELECT permission FROM role_permissions WHERE tenant_id = ? AND role_id = ? ORDER BY permission', [c.principal!.tenantId, r.id]).map((x) => x.permission) })) };
  }, { perm: ['admin:roles', 'admin:users'] });
  const checkPerms = (c: Ctx, perms: unknown): string[] => {
    if (!Array.isArray(perms) || !perms.every((x) => typeof x === 'string')) throw bad('permissions must be an array of strings');
    const bad2 = perms.filter((x) => !ALL_PERMISSIONS.includes(x)); if (bad2.length) throw bad(`Unknown permissions: ${bad2.join(', ')}`);
    const esc = perms.filter((x) => !c.principal!.permissions.has(x)); if (esc.length) throw forbidden(`You cannot grant permissions you do not hold: ${esc.slice(0, 5).join(', ')}`);
    return [...new Set(perms)];
  };
  app.post('/api/v1/admin/roles', 'tenant', (c) => app.db.tx(() => {
    const name = String(c.body.name ?? '').trim(); if (!name) throw bad('name is required');
    const perms = checkPerms(c, c.body.permissions ?? []); const id = uuid(), now = nowIso(), key = `custom_${slugify(name)}_${token(3).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
    app.db.run('INSERT INTO roles (id,tenant_id,key,name,is_system,description,created_at,updated_at) VALUES (?,?,?,?,0,?,?,?)', [id, c.principal!.tenantId, key, name, String(c.body.description ?? ''), now, now]);
    for (const p of perms) app.db.run('INSERT INTO role_permissions (tenant_id,role_id,permission) VALUES (?,?,?)', [c.principal!.tenantId, id, p]);
    audit(app, A(c), 'role.create', 'roles', id, name); return { status: 201, body: { id, key, name, permissions: perms } };
  }), { perm: 'admin:roles' });
  app.patch('/api/v1/admin/roles/:id', 'tenant', (c) => app.db.tx(() => {
    const r = app.db.get('SELECT * FROM roles WHERE tenant_id = ? AND id = ?', [c.principal!.tenantId, c.params.id!]); if (!r) throw notFound();
    if (r.is_system) throw forbidden('System roles are read-only; clone it as a custom role instead');
    if (c.body.name) app.db.run('UPDATE roles SET name = ?, updated_at = ?, version = version + 1 WHERE tenant_id = ? AND id = ?', [String(c.body.name), nowIso(), r.tenant_id, r.id]);
    if (c.body.permissions) { const perms = checkPerms(c, c.body.permissions); app.db.run('DELETE FROM role_permissions WHERE tenant_id = ? AND role_id = ?', [r.tenant_id, r.id]); for (const p of perms) app.db.run('INSERT INTO role_permissions (tenant_id,role_id,permission) VALUES (?,?,?)', [r.tenant_id, r.id, p]); }
    audit(app, A(c), 'role.update', 'roles', r.id, r.name); return { ok: true };
  }), { perm: 'admin:roles' });
  app.del('/api/v1/admin/roles/:id', 'tenant', (c) => app.db.tx(() => {
    const r = app.db.get('SELECT * FROM roles WHERE tenant_id = ? AND id = ?', [c.principal!.tenantId, c.params.id!]); if (!r) throw notFound();
    if (r.is_system) throw forbidden('System roles cannot be deleted');
    if (app.db.get('SELECT 1 FROM memberships WHERE tenant_id = ? AND role_id = ?', [r.tenant_id, r.id])) throw conflict('Role is assigned to users');
    app.db.run('DELETE FROM role_permissions WHERE tenant_id = ? AND role_id = ?', [r.tenant_id, r.id]); app.db.run('DELETE FROM roles WHERE tenant_id = ? AND id = ?', [r.tenant_id, r.id]);
    audit(app, A(c), 'role.delete', 'roles', r.id, r.name); return { ok: true };
  }), { perm: 'admin:roles' });

  app.get('/api/v1/admin/users', 'tenant', (c) => ({ data: app.db.all(`SELECT u.id, u.email, u.name, u.mfa_enabled, m.status, m.branch_id, m.customer_id, r.id AS role_id, r.key AS role_key, r.name AS role_name FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id WHERE m.tenant_id = ? ORDER BY u.name`, [c.principal!.tenantId]) }), { perm: 'admin:users' });
  app.post('/api/v1/admin/users/invite', 'tenant', (c) => app.db.tx(() => {
    const { email, name, role_id, branch_id, customer_id } = c.body as Record<string, string>; const tid = c.principal!.tenantId;
    if (!email || !name || !role_id) throw bad('email, name and role_id are required');
    const role = app.db.get('SELECT * FROM roles WHERE tenant_id = ? AND id = ?', [tid, role_id]); if (!role) throw bad('Unknown role');
    // no privilege escalation: you may only assign roles whose permissions you hold
    const rp = app.db.all('SELECT permission FROM role_permissions WHERE tenant_id = ? AND role_id = ?', [tid, role_id]).map((x) => x.permission as string);
    if (rp.some((x) => !c.principal!.permissions.has(x))) throw forbidden('You cannot assign a role more powerful than your own');
    if (role.key === 'customer_portal' && !customer_id) throw bad('customer_id is required for portal users');
    let u = app.db.get('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]); let tmp: string | null = null; let uid = u?.id as string | undefined;
    if (!uid) { tmp = token(12) + 'Aa1'; uid = createUser(app, email, name, tmp); }
    if (app.db.get('SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ?', [tid, uid])) throw conflict('User is already a member');
    addMembership(app, tid, uid, role_id, branch_id ?? null, customer_id ?? null);
    const rt = token(32); app.db.run('INSERT INTO password_resets (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)', [uuid(), uid, sha256(rt), addDays(nowIso(), 7)]);
    audit(app, A(c), 'user.invite', 'users', uid, `${email} as ${role.key}`);
    return { status: 201, body: { user_id: uid, note: 'Invitation email delivery requires a connected email provider; share the setup link manually.', ...(process.env.SITEBID_DEV_EXPOSE_TOKENS === '1' ? { dev_reset_token: rt } : {}) } };
  }), { perm: 'admin:users' });
  app.patch('/api/v1/admin/users/:userId', 'tenant', (c) => app.db.tx(() => {
    const tid = c.principal!.tenantId; const m = app.db.get('SELECT * FROM memberships WHERE tenant_id = ? AND user_id = ?', [tid, c.params.userId!]); if (!m) throw notFound();
    const { role_id, branch_id, status } = c.body as Record<string, string>;
    const owner = app.db.get(`SELECT id FROM roles WHERE tenant_id = ? AND key = 'owner'`, [tid])!;
    if (m.role_id === owner.id && ((role_id && role_id !== owner.id) || (status && status !== 'active'))) {
      const n = app.db.get(`SELECT COUNT(*) n FROM memberships WHERE tenant_id = ? AND role_id = ? AND status = 'active'`, [tid, owner.id])!.n; if (n <= 1) throw conflict('Cannot demote or disable the last owner');
    }
    if (role_id) { const rp = app.db.all('SELECT permission FROM role_permissions WHERE tenant_id = ? AND role_id = ?', [tid, role_id]).map((x) => x.permission as string); if (!app.db.get('SELECT 1 FROM roles WHERE tenant_id = ? AND id = ?', [tid, role_id])) throw bad('Unknown role'); if (rp.some((x) => !c.principal!.permissions.has(x))) throw forbidden('You cannot assign a role more powerful than your own'); }
    app.db.run('UPDATE memberships SET role_id = COALESCE(?, role_id), branch_id = COALESCE(?, branch_id), status = COALESCE(?, status) WHERE tenant_id = ? AND user_id = ?', [role_id ?? null, branch_id ?? null, status ?? null, tid, m.user_id]);
    if (status && status !== 'active') app.db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND tenant_id = ?', [nowIso(), m.user_id, tid]);
    audit(app, A(c), 'user.update', 'users', m.user_id, JSON.stringify(c.body).slice(0, 200)); return { ok: true };
  }), { perm: 'admin:users' });

  app.get('/api/v1/admin/tenant', 'tenant', (c) => ({ data: app.db.get('SELECT id,name,slug,status,plan_key,country,currency,locale,timezone,unit_system,brand_color,brand_name,custom_domain,data_region,retention_days,idle_timeout_minutes,tax_display_mode,is_demo,trial_ends_at FROM tenants WHERE id = ?', [c.principal!.tenantId]) }), { perm: 'admin:settings' });
  app.get('/api/v1/admin/security/alerts', 'tenant', (c) => ({ data: app.db.all('SELECT id, kind, severity, detail, ip, created_at, acked_at FROM security_alerts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200', [c.principal!.tenantId]) }), { perm: 'admin:audit' });
  app.post('/api/v1/admin/security/alerts/:id/ack', 'tenant', (c) => { const r = app.db.run('UPDATE security_alerts SET acked_at = ?, acked_by = ? WHERE id = ? AND tenant_id = ? AND acked_at IS NULL', [nowIso(), c.principal!.userId, c.params.id!, c.principal!.tenantId]); if (!r.changes) throw notFound('Alert not found'); return { ok: true }; }, { perm: 'admin:audit' });
  app.post('/api/v1/admin/retention/run', 'tenant', (c) => { const deleted = applyRetention(app, c.principal!.tenantId); audit(app, A(c), 'tenant.retention_run', 'tenants', c.principal!.tenantId, JSON.stringify(deleted)); return { deleted, note: 'Audit logs and business records are never removed by retention.' }; }, { perm: 'admin:settings' });
  app.patch('/api/v1/admin/tenant', 'tenant', (c) => {
    const allowed: Record<string, (v: any) => any> = { name: String, country: String, idle_timeout_minutes: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 5 || n > 43200) throw bad('idle_timeout_minutes must be a whole number between 5 and 43200'); return n; }, currency: (v) => { if (!/^[A-Z]{3}$/.test(String(v))) throw bad('currency must be a 3-letter ISO 4217 code, e.g. USD, GBP, EUR'); return v; }, locale: (v) => { if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(String(v))) throw bad('locale must look like en-US'); return v; }, timezone: (v) => { try { new Intl.DateTimeFormat('en', { timeZone: String(v) }); } catch { throw bad('Unknown IANA time zone'); } return v; }, unit_system: (v) => { if (!['imperial', 'metric'].includes(v)) throw bad('unit_system'); return v; }, brand_color: (v) => { if (v && !/^#[0-9a-fA-F]{6}$/.test(v)) throw bad('brand_color must be #RRGGBB'); return v; }, brand_name: String, custom_domain: String, data_region: String, retention_days: (v) => { if (!Number.isInteger(v) || v < 30) throw bad('retention_days must be an integer >= 30'); return v; }, tax_display_mode: (v) => { if (!['excl', 'incl', 'none'].includes(v)) throw bad('tax_display_mode'); return v; } };
    const sets: string[] = [], vals: any[] = [];
    if (['brand_name', 'brand_color', 'custom_domain'].some((k) => k in c.body) && !featureEnabled(app.db, c.principal!.tenantId, 'white_label')) throw new HttpError(402, 'PLAN_FEATURE', 'White-label branding is not enabled for this workspace plan');
    for (const [k, v] of Object.entries(c.body)) { if (!allowed[k]) throw bad(`Cannot change "${k}"`); sets.push(`${k} = ?`); vals.push(allowed[k]!(v)); }
    if (!sets.length) return { ok: true };
    app.db.run(`UPDATE tenants SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...vals, nowIso(), c.principal!.tenantId]); audit(app, A(c), 'tenant.update', 'tenants', c.principal!.tenantId, Object.keys(c.body).join(',')); return { ok: true };
  }, { perm: 'admin:settings' });

  app.get('/api/v1/admin/audit', 'tenant', (c) => {
    const w = ['tenant_id = ?']; const p: any[] = [c.principal!.tenantId];
    for (const k of ['entity', 'action', 'entity_id', 'actor_user_id']) { const v = c.query.get(k); if (v) { w.push(`${k} = ?`); p.push(v); } }
    const limit = Math.min(Number(c.query.get('limit') ?? 100), 500);
    return { data: app.db.all(`SELECT id, actor_user_id, actor_kind, action, entity, entity_id, summary, ip, at FROM audit_logs WHERE ${w.join(' AND ')} ORDER BY rowid DESC LIMIT ?`, [...p, limit]) };
  }, { perm: 'admin:audit' });
  app.get('/api/v1/admin/audit/verify', 'tenant', (c) => verifyAuditChain(app, c.principal!.tenantId), { perm: 'admin:audit' });

  app.get('/api/v1/admin/api-keys', 'tenant', (c) => ({ data: app.db.all('SELECT id,name,prefix,scopes,created_at,expires_at,last_used_at,revoked_at FROM api_keys WHERE tenant_id = ? ORDER BY created_at DESC', [c.principal!.tenantId]) }), { perm: 'admin:api_keys' });
  const mint = (c: Ctx, name: string, scopes: string[], expires: string | null, rotatedFrom: string | null) => {
    const bad2 = scopes.filter((s) => !ALL_PERMISSIONS.includes(s)); if (bad2.length) throw bad(`Unknown scopes: ${bad2.join(', ')}`);
    const esc = scopes.filter((s) => !c.principal!.permissions.has(s)); if (esc.length) throw forbidden('API key scopes cannot exceed your own permissions');
    const raw = 'sbk_' + token(32), id = uuid();
    app.db.run('INSERT INTO api_keys (id,tenant_id,name,prefix,key_hash,scopes,created_by,created_at,expires_at,rotated_from) VALUES (?,?,?,?,?,?,?,?,?,?)', [id, c.principal!.tenantId, name, raw.slice(0, 10), sha256(raw), scopes.join(','), c.principal!.userId, nowIso(), expires, rotatedFrom]);
    audit(app, A(c), rotatedFrom ? 'api_key.rotate' : 'api_key.create', 'api_keys', id, name);
    return { id, key: raw, note: 'Store this key now; it cannot be shown again.', scopes };
  };
  app.post('/api/v1/admin/api-keys', 'tenant', (c) => app.db.tx(() => ({ status: 201, body: mint(c, String(c.body.name ?? 'API key'), Array.isArray(c.body.scopes) ? c.body.scopes : [], c.body.expires_at ?? null, null) })), { perm: 'admin:api_keys' });
  app.post('/api/v1/admin/api-keys/:id/rotate', 'tenant', (c) => app.db.tx(() => {
    const k = app.db.get('SELECT * FROM api_keys WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL', [c.principal!.tenantId, c.params.id!]); if (!k) throw notFound();
    app.db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', [nowIso(), k.id]);
    return { status: 201, body: mint(c, k.name, String(k.scopes).split(',').filter(Boolean), k.expires_at, k.id) };
  }), { perm: 'admin:api_keys' });
  app.del('/api/v1/admin/api-keys/:id', 'tenant', (c) => { const r = app.db.run('UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND id = ?', [nowIso(), c.principal!.tenantId, c.params.id!]); if (!Number(r.changes)) throw notFound(); audit(app, A(c), 'api_key.revoke', 'api_keys', c.params.id!); return { ok: true }; }, { perm: 'admin:api_keys' });
}
