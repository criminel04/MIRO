/**
 * Owner (platform operator) console API. Every route here is auth:'platform': the caller must be a platform administrator, must have MFA
 * enrolled and verified in this session (enforced in core.ts), and every mutation writes a platform audit entry. Customer-workspace
 * business records are never returned: only metadata, counts and the operator's own billing/support data.
 */
import type { App, Ctx } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { audit, verifyAuditChain } from '../audit.ts';
import { HttpError, bad, conflict, forbidden, notFound, nowIso, uuid } from '../util.ts';
import { moduleRegistrars } from '../app.ts';
import { DEFAULT_FLAGS, featureEnabled } from '../plans.ts';
import { PROVIDERS, SANDBOX_SECRET_ENV, liveBillingConnected, processBillingEvent, providerStatus, revenueMetrics, sandboxProvider, signSandbox } from '../billing.ts';
import type { BillingEvent } from '../billing.ts';
import { applyPlatformRetention, raiseAlert } from '../security.ts';
import { providerState, runHealthCheck } from '../aiprovider.ts';

const csvCell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows: Row[], cols: string[]) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n');
const PLAN_KEY = /^[a-z][a-z0-9_]{1,30}$/;
const SETTINGS: Record<string, (v: any) => any> = {
  maintenance: (v) => { if (typeof v?.on !== 'boolean') throw bad('maintenance needs { on: boolean, message?: string }'); return { on: v.on, message: String(v.message ?? '').slice(0, 300) }; },
  security_retention_days: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 30 || n > 3650) throw bad('security_retention_days must be 30-3650'); return n; },
  registration_open: (v) => { if (typeof v !== 'boolean') throw bad('registration_open must be true or false'); return v; },
};

function registerOwner(app: App) {
  const A = (c: Ctx) => ({ tenantId: null as string | null, userId: c.principal!.userId, kind: 'platform' as const, ip: c.ip });
  const tenantOr404 = (id: string | undefined) => { const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [id]); if (!t) throw notFound('Tenant not found'); return t; };
  const days = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();

  // ---------------- A. executive overview ----------------
  app.get('/api/v1/platform/overview', 'platform', () => {
    const real = `is_demo = 0`; const n = (sql: string, p: unknown[] = []) => Number(app.db.get(sql, p)!.n);
    const byStatus = Object.fromEntries(app.db.all(`SELECT status, COUNT(*) AS n FROM tenants WHERE ${real} GROUP BY status`).map((r) => [r.status, Number(r.n)]));
    const subs = Object.fromEntries(app.db.all(`SELECT status, COUNT(*) AS n FROM subscriptions WHERE is_sandbox = 0 GROUP BY status`).map((r) => [r.status, Number(r.n)]));
    const subsSandbox = n(`SELECT COUNT(*) AS n FROM subscriptions WHERE is_sandbox = 1`);
    const startActive = n(`SELECT COUNT(*) AS n FROM subscriptions WHERE is_sandbox = 0 AND provider <> 'none' AND created_at < ? AND (canceled_at IS NULL OR canceled_at > ?)`, [days(30), days(30)]);
    const churned = n(`SELECT COUNT(*) AS n FROM subscriptions WHERE is_sandbox = 0 AND provider <> 'none' AND canceled_at IS NOT NULL AND canceled_at > ? AND created_at < ?`, [days(30), days(30)]);
    const cohort = n(`SELECT COUNT(*) AS n FROM tenants WHERE ${real} AND status <> 'trial'`) + n(`SELECT COUNT(*) AS n FROM tenants WHERE ${real} AND status = 'trial' AND trial_ends_at < ?`, [nowIso()]);
    const converted = n(`SELECT COUNT(DISTINCT s.tenant_id) AS n FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id WHERE t.is_demo = 0 AND s.status IN ('active','past_due','canceled') AND s.provider <> 'none'`);
    const queue = Object.fromEntries(app.db.all(`SELECT status, COUNT(*) AS n FROM webhook_deliveries GROUP BY status`).map((r) => [r.status, Number(r.n)]));
    const t0 = Date.now(); app.db.get('SELECT 1');
    return {
      tenants: { total: Object.values(byStatus).reduce((a: number, b) => a + (b as number), 0), by_status: byStatus, demo_workspaces_excluded: n(`SELECT COUNT(*) AS n FROM tenants WHERE is_demo = 1`) },
      registrations: { last_7_days: n(`SELECT COUNT(*) AS n FROM tenants WHERE ${real} AND created_at > ?`, [days(7)]), last_30_days: n(`SELECT COUNT(*) AS n FROM tenants WHERE ${real} AND created_at > ?`, [days(30)]), users_total: n('SELECT COUNT(*) AS n FROM users') },
      subscriptions: { by_status: subs, sandbox_subscriptions_excluded: subsSandbox, manual_assignments: n(`SELECT COUNT(*) AS n FROM subscriptions WHERE provider = 'none' OR provider = 'manual'`) },
      revenue: revenueMetrics(app),
      churn: startActive > 0 ? { value: churned / startActive, canceled: churned, base: startActive, window_days: 30 } : { value: null, reason: 'No provider-backed subscriptions existed 30 days ago, so churn cannot be computed.' },
      retention: startActive > 0 ? { value: 1 - churned / startActive, base: startActive } : { value: null, reason: 'Needs provider-backed subscriptions older than 30 days.' },
      conversion: { value: cohort > 0 ? converted / cohort : null, converted, cohort, definition: 'workspaces with a provider-backed subscription / (workspaces past their trial or no longer in trial); sample size shown' },
      usage: { api_audit_events_24h: n('SELECT COUNT(*) AS n FROM audit_logs WHERE at > ?', [days(1)]), logins_24h: n('SELECT COUNT(*) AS n FROM login_history WHERE ok = 1 AND at > ?', [days(1)]), failed_logins_24h: n('SELECT COUNT(*) AS n FROM login_history WHERE ok = 0 AND at > ?', [days(1)]) },
      health: { db: 'ok', db_ms: Date.now() - t0, dialect: app.db.dialect, queue, maintenance: app.maintenance(), open_security_alerts: n('SELECT COUNT(*) AS n FROM security_alerts WHERE acked_at IS NULL') },
      recent_admin_activity: app.db.all(`SELECT action, entity, entity_id, summary, at FROM audit_logs WHERE actor_kind = 'platform' ORDER BY rowid DESC LIMIT 10`),
      billing_connected: liveBillingConnected(),
    };
  });
  app.get('/api/v1/platform/analytics/growth', 'platform', (c) => {
    const months = Math.min(24, Math.max(1, Number(c.query.get('months') ?? 12)));
    const rows = app.db.all(`SELECT substr(created_at,1,7) AS m, COUNT(*) AS n FROM tenants WHERE is_demo = 0 GROUP BY substr(created_at,1,7) ORDER BY m`); let cum = 0;
    const series = rows.map((r) => ({ month: r.m, new_tenants: Number(r.n), cumulative: (cum += Number(r.n)) })).slice(-months);
    const users = app.db.all(`SELECT substr(created_at,1,7) AS m, COUNT(*) AS n FROM users GROUP BY substr(created_at,1,7) ORDER BY m`).map((r) => ({ month: r.m, new_users: Number(r.n) })).slice(-months);
    const plans = app.db.all(`SELECT plan_key, COUNT(*) AS n FROM tenants WHERE is_demo = 0 GROUP BY plan_key`).map((r) => ({ plan: r.plan_key, tenants: Number(r.n) }));
    const adoption = app.db.all(`SELECT event, COUNT(DISTINCT tenant_id) AS tenants FROM usage_events GROUP BY event ORDER BY tenants DESC LIMIT 15`).map((r) => ({ event: r.event, tenants: Number(r.tenants) }));
    return { tenants: series, users, plan_distribution: plans, feature_adoption: adoption, note: 'Counts from the platform database. Feature adoption only includes workspaces that opted in to usage analytics.' };
  });

  // ---------------- B. tenants ----------------
  app.get('/api/v1/platform/tenants', 'platform', (c) => {
    const q = c.query.get('q')?.trim(), status = c.query.get('status'), plan = c.query.get('plan'); const demo = c.query.get('demo');
    const sortCols: Record<string, string> = { name: 't.name', created: 't.created_at', status: 't.status', plan: 't.plan_key', trial: 't.trial_ends_at' }; const sort = sortCols[c.query.get('sort') ?? 'created'] ?? 't.created_at'; const dir = c.query.get('dir') === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.min(200, Math.max(1, Number(c.query.get('limit') ?? 50))), offset = Math.max(0, Number(c.query.get('offset') ?? 0));
    const w: string[] = ['1=1'], p: unknown[] = [];
    if (q) { w.push('(t.name LIKE ? OR t.slug LIKE ?)'); p.push(`%${q.replace(/[%_]/g, '')}%`, `%${q.replace(/[%_]/g, '')}%`); }
    if (status) { w.push('t.status = ?'); p.push(status); } if (plan) { w.push('t.plan_key = ?'); p.push(plan); } if (demo === '0') w.push('t.is_demo = 0'); if (demo === '1') w.push('t.is_demo = 1');
    const total = Number(app.db.get(`SELECT COUNT(*) AS n FROM tenants t WHERE ${w.join(' AND ')}`, p)!.n);
    const rows = app.db.all(`SELECT t.id,t.name,t.slug,t.status,t.plan_key,t.country,t.is_demo,t.trial_ends_at,t.created_at,
      (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id) AS users, (SELECT COUNT(*) FROM properties pr WHERE pr.tenant_id = t.id) AS properties,
      (SELECT s.status FROM subscriptions s WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) AS subscription_status
      FROM tenants t WHERE ${w.join(' AND ')} ORDER BY ${sort} ${dir}, t.id LIMIT ? OFFSET ?`, [...p, limit, offset]);
    return { data: rows.map((r) => ({ ...r, is_demo: !!r.is_demo, users: Number(r.users), properties: Number(r.properties) })), total, limit, offset };
  });
  app.get('/api/v1/platform/tenants/:id/overview', 'platform', (c) => {
    const t = tenantOr404(c.params.id); const plan = app.db.get('SELECT * FROM subscription_plans WHERE key = ?', [t.plan_key]);
    const count = (tbl: string) => Number(app.db.get(`SELECT COUNT(*) AS n FROM ${tbl} WHERE tenant_id = ?`, [t.id])!.n);
    const storage = Number(app.db.get('SELECT COALESCE(SUM(size),0) AS s FROM documents WHERE tenant_id = ?', [t.id])!.s);
    return {
      tenant: { id: t.id, name: t.name, slug: t.slug, status: t.status, plan_key: t.plan_key, country: t.country, currency: t.currency, is_demo: !!t.is_demo, trial_ends_at: t.trial_ends_at, created_at: t.created_at },
      limits: { users: { used: Number(app.db.get('SELECT COUNT(*) AS n FROM memberships WHERE tenant_id = ? AND customer_id IS NULL', [t.id])!.n), max: plan?.max_users ?? null }, properties: { used: count('properties'), max: plan?.max_properties ?? null }, storage_mb: { used: Math.round(storage / 1048576 * 10) / 10, max: plan?.max_storage_mb ?? null }, ai_requests_this_month: Number(app.db.get('SELECT COUNT(*) AS n FROM ai_requests WHERE tenant_id = ? AND created_at >= ?', [t.id, nowIso().slice(0, 7)])!.n), ai_monthly_cap: plan?.monthly_ai_requests ?? null },
      subscription: app.db.get('SELECT id, plan_key, status, billing_interval, provider, is_sandbox, current_period_end, cancel_at_period_end, trial_ends_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1', [t.id]) ?? null,
      payments: app.db.all('SELECT id, amount_minor, currency, status, receipt_number, is_sandbox, created_at FROM platform_payments WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 20', [t.id]),
      flags: Object.fromEntries(DEFAULT_FLAGS.map((f) => [f.key, featureEnabled(app.db, t.id, f.key)])),
      open_tickets: Number(app.db.get(`SELECT COUNT(*) AS n FROM platform_tickets WHERE tenant_id = ? AND status IN ('open','pending')`, [t.id])!.n),
      audit_chain: verifyAuditChain(app, t.id),
    };
  });
  app.get('/api/v1/platform/tenants/:id/history', 'platform', (c) => { tenantOr404(c.params.id); return { data: app.db.all(`SELECT actor_kind, actor_user_id, action, entity, summary, at FROM audit_logs WHERE tenant_id = ? AND (actor_kind IN ('platform','system') OR action LIKE 'tenant.%' OR action LIKE 'billing.%') ORDER BY rowid DESC LIMIT 200`, [c.params.id]) }; });
  // Safe deletion step 1: close (users lose access). Step 2 (existing): POST /platform/tenants/:id/purge for closed tenants with slug confirmation.
  app.post('/api/v1/platform/tenants/:id/close', 'platform', (c) => {
    const t = tenantOr404(c.params.id); if (c.body?.confirm_slug !== t.slug) throw bad('confirm_slug must equal the workspace slug'); if (!c.body?.reason) throw bad('reason is required'); if (t.status === 'closed') throw conflict('Already closed');
    app.db.tx(() => { app.db.run(`UPDATE tenants SET status = 'closed', updated_at = ? WHERE id = ?`, [nowIso(), t.id]); app.db.run('UPDATE sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL', [nowIso(), t.id]); audit(app, { ...A(c), tenantId: t.id }, 'tenant.closed_by_platform', 'tenants', t.id, String(c.body.reason).slice(0, 300)); });
    return { ok: true, next: 'Export data for the customer if required, then POST /platform/tenants/:id/purge to delete permanently.' };
  });

  // ---------------- C. plans and subscriptions ----------------
  const planFields: Record<string, (v: any) => any> = {
    name: (v) => { if (!String(v).trim()) throw bad('name required'); return String(v).slice(0, 60); },
    max_users: (v) => { if (v === null) return null; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw bad('max_users must be a positive integer or null (unlimited)'); return n; },
    max_properties: (v) => { if (v === null) return null; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw bad('max_properties must be a positive integer or null'); return n; },
    max_storage_mb: (v) => { if (v === null) return null; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw bad('max_storage_mb must be a positive integer or null'); return n; },
    ai_enabled: (v) => (v ? 1 : 0), monthly_ai_requests: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 0) throw bad('monthly_ai_requests must be >= 0'); return n; },
    features: (v) => String(v), trial_days: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 365) throw bad('trial_days must be 0-365'); return n; }, active: (v) => (v ? 1 : 0),
    price_monthly_minor: (v) => { if (v === null) return null; const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw bad('price_monthly_minor must be a non-negative whole number of minor units, or null'); return n; },
    price_annual_minor: (v) => { if (v === null) return null; const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw bad('price_annual_minor must be a non-negative whole number of minor units, or null'); return n; },
    price_currency: (v) => { if (v === null) return null; if (!/^[A-Z]{3}$/.test(String(v))) throw bad('price_currency must be a 3-letter ISO 4217 code'); return v; },
  };
  const applyPlan = (key: string, body: Row, creating: boolean) => {
    const sets: string[] = [], vals: unknown[] = [];
    for (const [k, v] of Object.entries<any>(body)) { if (creating && (k === 'key')) continue; if (!planFields[k]) throw bad(`Cannot change "${k}"`); sets.push(`${k} = ?`); vals.push(planFields[k]!(v)); }
    const merged = { ...(app.db.get('SELECT * FROM subscription_plans WHERE key = ?', [key]) ?? {}), ...Object.fromEntries(sets.map((s, i) => [s.split(' ')[0], vals[i]])) } as Row;
    if ((merged.price_monthly_minor != null || merged.price_annual_minor != null) && !merged.price_currency) throw bad('price_currency is required when a price is set');
    return { sets, vals };
  };
  app.post('/api/v1/platform/plans', 'platform', (c) => {
    const key = String(c.body?.key ?? ''); if (!PLAN_KEY.test(key)) throw bad('key must be lowercase letters, digits or underscores'); if (app.db.get('SELECT 1 FROM subscription_plans WHERE key = ?', [key])) throw conflict('Plan key exists');
    if (!c.body?.name) throw bad('name required'); app.db.run(`INSERT INTO subscription_plans (key,name,max_users,max_properties,ai_enabled,monthly_ai_requests,features) VALUES (?,?,NULL,NULL,0,0,'')`, [key, String(c.body.name).slice(0, 60)]);
    const { sets, vals } = applyPlan(key, Object.fromEntries(Object.entries(c.body).filter(([k]) => k !== 'key' && k !== 'name')), true); if (sets.length) app.db.run(`UPDATE subscription_plans SET ${sets.join(', ')} WHERE key = ?`, [...vals, key]);
    audit(app, A(c), 'plan.created', 'subscription_plans', key, String(c.body.name)); return { status: 201, body: { key } };
  });
  // replaces the 3.0 handler (same path/method are matched first-come, so platform.ts no longer registers it)
  app.patch('/api/v1/platform/plans/:key', 'platform', (c) => {
    if (!app.db.get('SELECT 1 FROM subscription_plans WHERE key = ?', [c.params.key])) throw notFound('Plan not found');
    const { sets, vals } = applyPlan(c.params.key!, c.body ?? {}, false); if (!sets.length) return { ok: true };
    app.db.run(`UPDATE subscription_plans SET ${sets.join(', ')} WHERE key = ?`, [...vals, c.params.key]); audit(app, A(c), 'plan.updated', 'subscription_plans', c.params.key, Object.keys(c.body).join(',')); return { ok: true, note: 'Plan changes apply to limits immediately. Prices are stored for display and invoicing only; no payment is ever taken by this build.' };
  });
  app.get('/api/v1/platform/subscriptions', 'platform', (c) => {
    const w = ['1=1'], p: unknown[] = []; for (const [q, col] of [['status', 's.status'], ['plan', 's.plan_key'], ['provider', 's.provider']] as const) { const v = c.query.get(q); if (v) { w.push(`${col} = ?`); p.push(v); } }
    return { data: app.db.all(`SELECT s.id, s.tenant_id, t.name AS tenant_name, s.plan_key, s.status, s.billing_interval, s.provider, s.is_sandbox, s.current_period_end, s.cancel_at_period_end, s.trial_ends_at, s.canceled_at, s.created_at FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id WHERE ${w.join(' AND ')} ORDER BY s.created_at DESC LIMIT 500`, p) };
  });
  const fits = (tenantId: string, planKey: string) => {
    const plan = app.db.get('SELECT * FROM subscription_plans WHERE key = ?', [planKey]); if (!plan) throw bad('Unknown plan'); const v: string[] = [];
    const users = Number(app.db.get('SELECT COUNT(*) AS n FROM memberships WHERE tenant_id = ? AND customer_id IS NULL', [tenantId])!.n); if (plan.max_users != null && users > plan.max_users) v.push(`${users} staff users exceed the limit of ${plan.max_users}`);
    const props = Number(app.db.get('SELECT COUNT(*) AS n FROM properties WHERE tenant_id = ?', [tenantId])!.n); if (plan.max_properties != null && props > plan.max_properties) v.push(`${props} properties exceed the limit of ${plan.max_properties}`);
    return v;
  };
  // manual (comped / invoiced outside the platform) assignment: never counted as revenue
  app.post('/api/v1/platform/tenants/:id/subscription', 'platform', (c) => {
    const t = tenantOr404(c.params.id); const plan = String(c.body?.plan_key ?? ''); const interval = c.body?.interval === 'year' ? 'year' : 'month'; const status = c.body?.status === 'trialing' ? 'trialing' : 'active';
    if (!c.body?.reason) throw bad('reason is required'); const viol = fits(t.id, plan); if (viol.length && !c.body?.force) throw conflict('Tenant usage exceeds the target plan limits', { violations: viol, hint: 'Pass force:true to downgrade anyway (existing data is kept; creating more is blocked).' });
    return app.db.tx(() => {
      const cur = app.db.get(`SELECT id FROM subscriptions WHERE tenant_id = ? AND status <> 'canceled' AND provider IN ('none','manual') ORDER BY created_at DESC LIMIT 1`, [t.id]); const end = new Date(Date.now() + (interval === 'year' ? 365 : 30) * 86400_000).toISOString();
      if (cur) app.db.run('UPDATE subscriptions SET plan_key = ?, status = ?, billing_interval = ?, current_period_end = ?, updated_at = ? WHERE id = ?', [plan, status, interval, end, nowIso(), cur.id]);
      else app.db.run(`INSERT INTO subscriptions (id,tenant_id,plan_key,status,billing_interval,provider,current_period_start,current_period_end,is_sandbox,created_at,updated_at) VALUES (?,?,?,?,?,'manual',?,?,0,?,?)`, [uuid(), t.id, plan, status, interval, nowIso(), end, nowIso(), nowIso()]);
      app.db.run(`UPDATE tenants SET plan_key = ?, status = CASE WHEN status = 'trial' AND ? = 'active' THEN 'active' ELSE status END, updated_at = ? WHERE id = ?`, [plan, status, nowIso(), t.id]);
      audit(app, { ...A(c), tenantId: t.id }, cur ? 'tenant.plan_changed' : 'billing.manual_subscription', 'tenants', t.id, `${t.plan_key} -> ${plan} (${interval}, ${status}) ${String(c.body.reason).slice(0, 200)}`);
      return { ok: true, kind: cur ? (planRank(plan) >= planRank(t.plan_key) ? 'upgrade' : 'downgrade') : 'new', violations: viol };
    });
  });
  const planRank = (k: string) => { const p = app.db.get('SELECT max_users, price_monthly_minor FROM subscription_plans WHERE key = ?', [k]); return p?.price_monthly_minor != null ? Number(p.price_monthly_minor) : p?.max_users == null ? 1e9 : Number(p.max_users); };
  app.post('/api/v1/platform/subscriptions/:id/cancel', 'platform', (c) => {
    const s = app.db.get('SELECT * FROM subscriptions WHERE id = ?', [c.params.id]); if (!s) throw notFound('Subscription not found'); if (s.status === 'canceled') throw conflict('Already canceled');
    if (!['none', 'manual'].includes(s.provider) && !s.is_sandbox) throw new HttpError(501, 'PROVIDER_NOT_CONNECTED', 'Cancelling a provider-backed subscription must go through the payment provider; no live provider adapter exists in this build.');
    const atEnd = c.body?.at_period_end !== false; if (!c.body?.reason) throw bad('reason is required');
    app.db.run(atEnd ? 'UPDATE subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE id = ?' : `UPDATE subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE id = ?`, atEnd ? [nowIso(), s.id] : [nowIso(), nowIso(), s.id]);
    audit(app, { ...A(c), tenantId: s.tenant_id }, 'billing.cancellation', 'subscriptions', s.id, `${atEnd ? 'at period end' : 'immediately'}: ${String(c.body.reason).slice(0, 200)}`); return { ok: true, effective: atEnd ? s.current_period_end ?? 'end of current period' : 'now' };
  });
  // renewal handling for manual subscriptions: roll the period, or finish a cancel-at-period-end
  app.post('/api/v1/platform/billing/run-renewals', 'platform', (c) => {
    const due = app.db.all(`SELECT * FROM subscriptions WHERE status IN ('active','trialing') AND provider IN ('none','manual') AND current_period_end IS NOT NULL AND current_period_end < ?`, [nowIso()]); let renewed = 0, ended = 0;
    app.db.tx(() => { for (const s of due) { if (s.cancel_at_period_end) { app.db.run(`UPDATE subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE id = ?`, [nowIso(), nowIso(), s.id]); ended++; } else { const end = new Date(Date.parse(s.current_period_end) + (s.billing_interval === 'year' ? 365 : 30) * 86400_000).toISOString(); app.db.run('UPDATE subscriptions SET current_period_start = ?, current_period_end = ?, updated_at = ? WHERE id = ?', [s.current_period_end, end, nowIso(), s.id]); renewed++; } } audit(app, A(c), 'billing.renewals_run', 'subscriptions', undefined, `renewed ${renewed}, ended ${ended}`); });
    return { renewed, ended, note: 'Only manual subscriptions are rolled here. Provider-backed subscriptions renew through provider webhooks.' };
  });
  app.post('/api/v1/platform/billing/expire-trials', 'platform', (c) => {
    const rows = app.db.all(`SELECT id, name FROM tenants WHERE status = 'trial' AND is_demo = 0 AND trial_ends_at IS NOT NULL AND trial_ends_at < ? AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.tenant_id = tenants.id AND s.status IN ('active','trialing','past_due'))`, [nowIso()]);
    app.db.tx(() => { for (const t of rows) { app.db.run(`UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ?`, [nowIso(), t.id]); audit(app, { ...A(c), tenantId: t.id as string }, 'tenant.trial_expired', 'tenants', t.id as string, 'trial ended without a subscription: suspended (read/export only)'); } });
    return { suspended: rows.map((r) => ({ id: r.id, name: r.name })) };
  });

  // ---------------- D. billing events, payments, reconciliation ----------------
  app.get('/api/v1/platform/billing/providers', 'platform', () => ({ data: providerStatus(), live_billing_connected: liveBillingConnected(), note: 'No live provider is implemented. Revenue metrics stay empty until a verified live adapter produces real subscriptions.' }));
  // inbound webhooks: public endpoint, authenticated ONLY by the provider signature; idempotent per provider event id
  app.post('/api/v1/billing/webhook/:provider', 'none', (c) => {
    const prov = PROVIDERS[c.params.provider!]; if (!prov || !prov.configured()) throw notFound('Unknown or unconfigured billing provider');
    let ev: BillingEvent; try { ev = prov.parseWebhook(c.headers as Record<string, string>, c.raw ?? Buffer.alloc(0)); } catch { throw new HttpError(401, 'BAD_SIGNATURE', 'Webhook signature verification failed'); }
    const r = processBillingEvent(app, prov, ev, (c.raw ?? Buffer.alloc(0)).toString('utf8'));
    return { received: true, status: r.status, reason: r.reason };
  }, { rawBody: true });
  // sandbox simulator: builds a signed event and sends it through the SAME verification and processing path as a real webhook
  app.post('/api/v1/platform/billing/sandbox/simulate', 'platform', (c) => {
    const secret = process.env[SANDBOX_SECRET_ENV]; if (!secret) throw new HttpError(409, 'SANDBOX_NOT_CONFIGURED', `Set ${SANDBOX_SECRET_ENV} on the server to use the sandbox`);
    const ev = c.body?.event as BillingEvent; if (!ev?.id || !ev.type || !ev.tenant_id) throw bad('event { id, type, tenant_id, ... } is required');
    const raw = JSON.stringify(ev); const parsed = sandboxProvider.parseWebhook({ 'x-sandbox-signature': signSandbox(secret, raw) }, Buffer.from(raw));
    const r = processBillingEvent(app, sandboxProvider, parsed, raw); audit(app, { ...A(c), tenantId: ev.tenant_id }, 'billing.sandbox_event', 'billing_events', ev.id, `${ev.type}: ${r.status}`); return { ...r, sandbox: true, notice: 'SANDBOX: no real payment occurred. Sandbox rows are excluded from revenue.' };
  });
  app.get('/api/v1/platform/billing/events', 'platform', (c) => { const st = c.query.get('status'); return { data: app.db.all(`SELECT id, provider, event_id, type, tenant_id, status, error, is_sandbox, received_at, processed_at FROM billing_events ${st ? 'WHERE status = ?' : ''} ORDER BY received_at DESC LIMIT 300`, st ? [st] : []) }; });
  app.get('/api/v1/platform/payments', 'platform', (c) => {
    const w = ['1=1'], p: unknown[] = []; const st = c.query.get('status'); if (st) { w.push('p.status = ?'); p.push(st); } if (c.query.get('sandbox') === '0') w.push('p.is_sandbox = 0'); if (c.query.get('sandbox') === '1') w.push('p.is_sandbox = 1');
    const rows = app.db.all(`SELECT p.id, p.tenant_id, t.name AS tenant_name, p.provider, p.provider_payment_id, p.amount_minor, p.currency, p.status, p.failure_reason, p.refunded_minor, p.receipt_number, p.is_sandbox, p.created_at FROM platform_payments p JOIN tenants t ON t.id = p.tenant_id WHERE ${w.join(' AND ')} ORDER BY p.created_at DESC LIMIT 1000`, p);
    return c.query.get('format') === 'csv' ? { raw: toCsv(rows, ['id', 'tenant_name', 'provider', 'provider_payment_id', 'amount_minor', 'currency', 'status', 'failure_reason', 'refunded_minor', 'receipt_number', 'is_sandbox', 'created_at']), contentType: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': 'attachment; filename="platform-payments.csv"' } } : { data: rows, note: 'Sandbox rows (is_sandbox=1) are simulated and are never revenue.' };
  });
  app.post('/api/v1/platform/payments/:id/refund', 'platform', (c) => {
    const pay = app.db.get('SELECT * FROM platform_payments WHERE id = ?', [c.params.id]); if (!pay) throw notFound('Payment not found');
    if (!pay.is_sandbox) throw new HttpError(501, 'PROVIDER_NOT_CONNECTED', 'Refunds for real payments must be issued through the payment provider; no live adapter exists in this build.');
    const ev: BillingEvent = { id: 'refund-' + uuid(), type: 'refund.created', tenant_id: pay.tenant_id, provider_payment_id: pay.provider_payment_id, refund_minor: Number(c.body?.amount_minor ?? pay.amount_minor - pay.refunded_minor) };
    const r = processBillingEvent(app, sandboxProvider, ev, JSON.stringify(ev)); if (r.status !== 'processed') throw bad(r.reason ?? 'refund refused'); return { ok: true, sandbox: true };
  });
  app.get('/api/v1/platform/billing/reconciliation', 'platform', () => {
    const activeNoPayment = app.db.all(`SELECT s.id, s.tenant_id, s.plan_key, s.provider, s.current_period_end FROM subscriptions s WHERE s.status = 'active' AND s.provider NOT IN ('none','manual') AND NOT EXISTS (SELECT 1 FROM platform_payments p WHERE p.subscription_id = s.id AND p.status IN ('succeeded','refunded') AND p.created_at >= COALESCE(s.current_period_start, s.created_at))`);
    const pastDue = app.db.all(`SELECT id, tenant_id, plan_key, provider, current_period_end FROM subscriptions WHERE status = 'past_due'`);
    const failedEvents = app.db.all(`SELECT id, provider, event_id, type, error, received_at FROM billing_events WHERE status IN ('failed','received') ORDER BY received_at DESC LIMIT 100`);
    const refundedOver = app.db.all('SELECT id, tenant_id, amount_minor, refunded_minor FROM platform_payments WHERE refunded_minor > amount_minor');
    const totals = app.db.all(`SELECT currency, is_sandbox, COUNT(*) AS payments, SUM(CASE WHEN status IN ('succeeded','refunded') THEN amount_minor ELSE 0 END) AS gross_minor, SUM(refunded_minor) AS refunded_minor FROM platform_payments GROUP BY currency, is_sandbox`);
    return { totals_by_currency: totals, active_without_payment_in_period: activeNoPayment, past_due: pastDue, events_needing_attention: failedEvents, refund_exceeds_payment: refundedOver, checked_at: nowIso(), note: 'Compares local records only. Reconciling against a provider statement needs a live provider adapter.' };
  });

  // ---------------- E. platform settings, monitoring ----------------
  app.get('/api/v1/platform/settings', 'platform', () => ({ data: app.db.all('SELECT key, value, updated_at, updated_by FROM platform_settings ORDER BY key').map((r) => ({ ...r, value: JSON.parse(r.value) })), allowed_keys: Object.keys(SETTINGS) }));
  app.post('/api/v1/platform/settings/:key', 'platform', (c) => {
    const f = SETTINGS[c.params.key!]; if (!f) throw bad(`Unknown setting. Allowed: ${Object.keys(SETTINGS).join(', ')}`); const v = f(c.body?.value);
    app.db.run('INSERT INTO platform_settings (key,value,updated_at,updated_by) VALUES (?,?,?,?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by', [c.params.key, JSON.stringify(v), nowIso(), c.principal!.userId]);
    app.invalidateMaintenanceCache(); audit(app, A(c), 'platform.setting', 'platform_settings', c.params.key, JSON.stringify(v).slice(0, 200)); return { ok: true, value: v };
  });
  // ---- AI provider (operator-level). Keys live only in the server environment; nothing here returns a secret.
  app.get('/api/v1/platform/ai/provider', 'platform', () => ({ ...providerState(app.db), how_to_verify: 'POST /platform/ai/health-check performs one real call to the configured provider. Only a successful call marks the provider live-verified.' }));
  app.post('/api/v1/platform/ai/health-check', 'platform', async (c) => { const h = await runHealthCheck(app.db); audit(app, A(c), 'platform.ai_health_check', 'platform_settings', 'ai_provider_health', h.ok ? `ok ${h.latency_ms}ms` : `failed: ${h.error}`); return { health: h, state: providerState(app.db) }; });
  app.get('/api/v1/platform/ai/usage', 'platform', () => ({
    by_tenant: app.db.all(`SELECT t.name AS tenant_name, r.tenant_id, COUNT(*) AS requests, SUM(CASE WHEN r.status IN ('completed','awaiting_approval') THEN 1 ELSE 0 END) AS ok, SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN r.status = 'refused' THEN 1 ELSE 0 END) AS refused, COALESCE(SUM(r.input_tokens),0) AS input_tokens, COALESCE(SUM(r.output_tokens),0) AS output_tokens, COALESCE(SUM(r.cost_micros),0) AS cost_micros, SUM(r.is_mock) AS mock_requests FROM ai_requests r JOIN tenants t ON t.id = r.tenant_id GROUP BY t.name, r.tenant_id ORDER BY requests DESC LIMIT 200`),
    note: 'Counts come from the append-only ai_requests log. cost_micros is 0 unless provider prices are configured (SITEBID_AI_PRICE_IN_USD_PER_MTOK / _OUT_).',
  }));
  app.get('/api/v1/platform/monitoring', 'platform', () => {
    const m = app.metrics(); const count = (sql: string) => Object.fromEntries(app.db.all(sql).map((r) => [r.k, Number(r.n)]));
    return {
      api: m, jobs: { webhook_deliveries: count('SELECT status AS k, COUNT(*) AS n FROM webhook_deliveries GROUP BY status'), workflow_executions: count('SELECT status AS k, COUNT(*) AS n FROM workflow_executions GROUP BY status') },
      integrations: count('SELECT status AS k, COUNT(*) AS n FROM integrations GROUP BY status'), ai: count('SELECT status AS k, COUNT(*) AS n FROM ai_requests GROUP BY status'), database: { dialect: app.db.dialect }, maintenance: app.maintenance(),
      note: 'API metrics are in-memory for this process since start (not persisted, not aggregated across instances).',
    };
  });

  // ---------------- F. security administration ----------------
  app.get('/api/v1/platform/security/alerts', 'platform', (c) => ({ data: app.db.all(`SELECT id, tenant_id, user_id, kind, severity, detail, ip, created_at, acked_at FROM security_alerts ${c.query.get('open') === '1' ? 'WHERE acked_at IS NULL' : ''} ORDER BY created_at DESC LIMIT 300`) }));
  app.post('/api/v1/platform/security/alerts/:id/ack', 'platform', (c) => { const r = app.db.run('UPDATE security_alerts SET acked_at = ?, acked_by = ? WHERE id = ? AND acked_at IS NULL', [nowIso(), c.principal!.userId, c.params.id!]); if (!r.changes) throw notFound('Alert not found'); audit(app, A(c), 'security.alert_acked', 'security_alerts', c.params.id); return { ok: true }; });
  app.get('/api/v1/platform/security/logins', 'platform', (c) => {
    const w = ['1=1'], p: unknown[] = []; if (c.query.get('ok') === '0') w.push('ok = 0'); if (c.query.get('ok') === '1') w.push('ok = 1'); const em = c.query.get('email'); if (em) { w.push('email LIKE ?'); p.push(`%${em.replace(/[%_]/g, '')}%`); } const ip = c.query.get('ip'); if (ip) { w.push('ip = ?'); p.push(ip); }
    return { data: app.db.all(`SELECT email, ok, reason, ip, user_agent, at FROM login_history WHERE ${w.join(' AND ')} ORDER BY at DESC LIMIT 300`, p) };
  });
  app.get('/api/v1/platform/audit', 'platform', (c) => {
    const w = ['1=1'], p: unknown[] = []; const t = c.query.get('tenant_id'); if (t) { w.push('tenant_id = ?'); p.push(t); } const a = c.query.get('action'); if (a) { w.push('action LIKE ?'); p.push(`${a.replace(/[%_]/g, '')}%`); } const k = c.query.get('kind'); if (k) { w.push('actor_kind = ?'); p.push(k); }
    const q = c.query.get('q'); if (q) { w.push('(summary LIKE ? OR entity_id LIKE ?)'); p.push(`%${q.replace(/[%_]/g, '')}%`, `%${q.replace(/[%_]/g, '')}%`); }
    return { data: app.db.all(`SELECT tenant_id, actor_kind, actor_user_id, action, entity, entity_id, summary, ip, at FROM audit_logs WHERE ${w.join(' AND ')} ORDER BY rowid DESC LIMIT 300`, p), note: 'Audit rows contain metadata only (who/what/when), never customer business content.' };
  });
  app.get('/api/v1/platform/owner/security', 'platform', (c) => {
    const u = app.db.get('SELECT email, mfa_enabled, mfa_recovery_hashes FROM users WHERE id = ?', [c.principal!.userId])!;
    return { email: u.email, mfa_enabled: !!u.mfa_enabled, recovery_codes_left: u.mfa_recovery_hashes ? JSON.parse(u.mfa_recovery_hashes).length : 0, sessions: app.db.all('SELECT id, created_at, last_seen_at, ip, user_agent FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC', [c.principal!.userId, nowIso()]), idle_timeout_minutes: Number(process.env.SITEBID_OWNER_IDLE_MINUTES ?? 30), recent_logins: app.db.all('SELECT ok, reason, ip, at FROM login_history WHERE user_id = ? ORDER BY at DESC LIMIT 15', [c.principal!.userId]) };
  });
  app.post('/api/v1/platform/owner/revoke-other-sessions', 'platform', (c) => { const r = app.db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', [nowIso(), c.principal!.userId, c.principal!.sessionId]); audit(app, A(c), 'security.sessions_revoked', 'users', c.principal!.userId!, `${r.changes} sessions`); return { revoked: r.changes }; });
  app.post('/api/v1/platform/retention/run', 'platform', (c) => { const out = applyPlatformRetention(app); audit(app, A(c), 'platform.retention_run', 'platform_settings', 'security_retention_days', JSON.stringify(out)); return { deleted: out }; });

  // ---------------- G. support (platform side + tenant side) ----------------
  const TICKET_CATS = ['general', 'billing', 'bug', 'feature', 'security', 'data'], TICKET_PRI = ['low', 'normal', 'high', 'urgent'], TICKET_ST = ['open', 'pending', 'resolved', 'closed'];
  app.post('/api/v1/support/tickets', 'tenant', (c) => {
    const p = c.principal!; if (p.roleKey === 'customer_portal') throw forbidden('Not available to portal users');
    const subject = String(c.body?.subject ?? '').trim(), body = String(c.body?.body ?? '').trim(); if (!subject || subject.length > 200 || !body || body.length > 10000) throw bad('subject (max 200) and body (max 10000) are required');
    const cat = TICKET_CATS.includes(c.body?.category) ? c.body.category : 'general'; const id = uuid();
    app.db.tx(() => { app.db.run('INSERT INTO platform_tickets (id,tenant_id,requester_user_id,subject,category,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [id, p.tenantId, p.userId, subject, cat, 'normal', 'open', nowIso(), nowIso()]); app.db.run('INSERT INTO platform_ticket_messages (id,ticket_id,author_kind,author_user_id,body,created_at) VALUES (?,?,?,?,?,?)', [uuid(), id, 'customer', p.userId, body, nowIso()]); });
    return { status: 201, body: { id } };
  });
  app.get('/api/v1/support/tickets', 'tenant', (c) => ({ data: app.db.all('SELECT id, subject, category, priority, status, created_at, updated_at FROM platform_tickets WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 200', [c.principal!.tenantId]) }));
  app.get('/api/v1/support/tickets/:id', 'tenant', (c) => {
    const t = app.db.get('SELECT * FROM platform_tickets WHERE id = ? AND tenant_id = ?', [c.params.id, c.principal!.tenantId]); if (!t) throw notFound('Ticket not found');
    return { ticket: { id: t.id, subject: t.subject, category: t.category, priority: t.priority, status: t.status, created_at: t.created_at }, messages: app.db.all(`SELECT author_kind, body, created_at FROM platform_ticket_messages WHERE ticket_id = ? AND author_kind <> 'internal_note' ORDER BY created_at, id`, [t.id]) };
  });
  app.post('/api/v1/support/tickets/:id/messages', 'tenant', (c) => {
    const t = app.db.get('SELECT * FROM platform_tickets WHERE id = ? AND tenant_id = ?', [c.params.id, c.principal!.tenantId]); if (!t) throw notFound('Ticket not found'); const body = String(c.body?.body ?? '').trim(); if (!body || body.length > 10000) throw bad('body required (max 10000)');
    app.db.tx(() => { app.db.run('INSERT INTO platform_ticket_messages (id,ticket_id,author_kind,author_user_id,body,created_at) VALUES (?,?,?,?,?,?)', [uuid(), t.id, 'customer', c.principal!.userId, body, nowIso()]); app.db.run(`UPDATE platform_tickets SET status = CASE WHEN status IN ('resolved','closed','pending') THEN 'open' ELSE status END, updated_at = ? WHERE id = ?`, [nowIso(), t.id]); }); return { ok: true };
  });
  app.get('/api/v1/platform/tickets', 'platform', (c) => {
    const w = ['1=1'], p: unknown[] = []; for (const [q, col] of [['status', 't.status'], ['priority', 't.priority'], ['category', 't.category'], ['tenant_id', 't.tenant_id']] as const) { const v = c.query.get(q); if (v) { w.push(`${col} = ?`); p.push(v); } }
    return { data: app.db.all(`SELECT t.id, t.tenant_id, tn.name AS tenant_name, t.subject, t.category, t.priority, t.status, t.created_at, t.updated_at, t.resolved_at FROM platform_tickets t JOIN tenants tn ON tn.id = t.tenant_id WHERE ${w.join(' AND ')} ORDER BY t.updated_at DESC LIMIT 300`, p) };
  });
  app.get('/api/v1/platform/tickets/:id', 'platform', (c) => { const t = app.db.get('SELECT * FROM platform_tickets WHERE id = ?', [c.params.id]); if (!t) throw notFound('Ticket not found'); return { ticket: t, messages: app.db.all('SELECT id, author_kind, author_user_id, body, created_at FROM platform_ticket_messages WHERE ticket_id = ? ORDER BY created_at, id', [t.id]) }; });
  app.post('/api/v1/platform/tickets/:id/messages', 'platform', (c) => {
    const t = app.db.get('SELECT * FROM platform_tickets WHERE id = ?', [c.params.id]); if (!t) throw notFound('Ticket not found'); const kind = c.body?.kind === 'internal_note' ? 'internal_note' : 'staff'; const body = String(c.body?.body ?? '').trim(); if (!body || body.length > 10000) throw bad('body required');
    app.db.tx(() => { app.db.run('INSERT INTO platform_ticket_messages (id,ticket_id,author_kind,author_user_id,body,created_at) VALUES (?,?,?,?,?,?)', [uuid(), t.id, kind, c.principal!.userId, body, nowIso()]); if (kind === 'staff') app.db.run(`UPDATE platform_tickets SET status = CASE WHEN status = 'open' THEN 'pending' ELSE status END, updated_at = ? WHERE id = ?`, [nowIso(), t.id]); audit(app, { ...A(c), tenantId: t.tenant_id }, 'support.reply', 'platform_tickets', t.id, kind); }); return { ok: true };
  });
  app.patch('/api/v1/platform/tickets/:id', 'platform', (c) => {
    const t = app.db.get('SELECT * FROM platform_tickets WHERE id = ?', [c.params.id]); if (!t) throw notFound('Ticket not found'); const b = c.body ?? {};
    if (b.status !== undefined && !TICKET_ST.includes(b.status)) throw bad('invalid status'); if (b.priority !== undefined && !TICKET_PRI.includes(b.priority)) throw bad('invalid priority'); if (b.category !== undefined && !TICKET_CATS.includes(b.category)) throw bad('invalid category');
    app.db.run('UPDATE platform_tickets SET status = ?, priority = ?, category = ?, resolved_at = ?, updated_at = ? WHERE id = ?', [b.status ?? t.status, b.priority ?? t.priority, b.category ?? t.category, ['resolved', 'closed'].includes(b.status ?? t.status) ? (t.resolved_at ?? nowIso()) : null, nowIso(), t.id]);
    audit(app, { ...A(c), tenantId: t.tenant_id }, 'support.ticket_updated', 'platform_tickets', t.id, JSON.stringify(b).slice(0, 200)); return { ok: true };
  });
  app.get('/api/v1/platform/tickets-stats', 'platform', () => ({ by_status: app.db.all('SELECT status, COUNT(*) AS n FROM platform_tickets GROUP BY status'), by_category: app.db.all('SELECT category, COUNT(*) AS n FROM platform_tickets GROUP BY category'), avg_resolution_hours: (() => { const r = app.db.all(`SELECT created_at, resolved_at FROM platform_tickets WHERE resolved_at IS NOT NULL`); return r.length ? { value: Math.round(r.reduce((s, x) => s + (Date.parse(x.resolved_at) - Date.parse(x.created_at)) / 3600_000, 0) / r.length * 10) / 10, sample: r.length } : { value: null, sample: 0 }; })() }));

  // ---------------- H. content ----------------
  app.get('/api/v1/platform/content', 'platform', () => ({ announcements: app.db.all('SELECT id, title, body, published_at FROM platform_announcements ORDER BY published_at DESC LIMIT 100'), articles: app.db.all('SELECT id, slug, title, module FROM knowledge_articles ORDER BY slug'), changelog: app.db.all('SELECT * FROM changelog ORDER BY rowid DESC LIMIT 50') }));
  app.del('/api/v1/platform/announcements/:id', 'platform', (c) => { const r = app.db.run('DELETE FROM platform_announcements WHERE id = ?', [c.params.id!]); if (!r.changes) throw notFound('Announcement not found'); audit(app, A(c), 'content.announcement_deleted', 'platform_announcements', c.params.id); return { ok: true }; });
  app.del('/api/v1/platform/knowledge/:slug', 'platform', (c) => { const r = app.db.run('DELETE FROM knowledge_articles WHERE slug = ?', [c.params.slug!]); if (!r.changes) throw notFound('Article not found'); audit(app, A(c), 'content.article_deleted', 'knowledge_articles', c.params.slug); return { ok: true }; });
  // customer notifications: an in-app notification to the owners of the chosen workspaces (no email is sent)
  app.post('/api/v1/platform/notifications/broadcast', 'platform', (c) => {
    const title = String(c.body?.title ?? '').trim(), body = String(c.body?.body ?? '').trim(); if (!title || title.length > 120 || body.length > 2000) throw bad('title (max 120) required; body max 2000');
    const ids: string[] | null = Array.isArray(c.body?.tenant_ids) ? c.body.tenant_ids.map(String) : null; if (!ids && c.body?.all !== true) throw bad('Pass tenant_ids [] or all:true');
    const targets = app.db.all(`SELECT m.tenant_id, m.user_id FROM memberships m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id JOIN tenants t ON t.id = m.tenant_id WHERE r.key = 'owner' AND m.status = 'active' AND t.status <> 'closed' AND t.is_demo = 0`).filter((r) => !ids || ids.includes(r.tenant_id as string));
    app.db.tx(() => { for (const t of targets) app.db.run('INSERT INTO notifications (id,tenant_id,version,created_at,updated_at,user_id,title,body,kind) VALUES (?,?,?,?,?,?,?,?,?)', [uuid(), t.tenant_id, 1, nowIso(), nowIso(), t.user_id, title, body || null, 'platform']); audit(app, A(c), 'content.broadcast', 'notifications', undefined, `${targets.length} workspace owners: ${title.slice(0, 80)}`); });
    return { delivered_to: targets.length };
  });
  // tenant-facing: billing view (read only)
  app.get('/api/v1/admin/billing', 'tenant', (c) => {
    const t = c.principal!.tenantId; const sub = app.db.get('SELECT plan_key, status, billing_interval, provider, is_sandbox, current_period_end, cancel_at_period_end, trial_ends_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1', [t]) ?? null;
    return { subscription: sub, payments: app.db.all(`SELECT amount_minor, currency, status, receipt_number, is_sandbox, created_at FROM platform_payments WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`, [t]), billing_enabled: liveBillingConnected(), note: liveBillingConnected() ? undefined : 'Online payment is not enabled on this platform yet. Your plan is managed by the platform operator.' };
  }, { perm: 'admin:settings' });
  void need; void raiseAlert;
}
moduleRegistrars.push(registerOwner);
