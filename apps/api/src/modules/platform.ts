import type { App, Ctx } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit, verifyAuditChain } from '../audit.ts';
import { HttpError, bad, conflict, notFound, nowIso, uuid } from '../util.ts';
import { moduleRegistrars } from '../app.ts';
import { RESOURCES } from '../schema.ts';
import { DEFAULT_FLAGS, ensurePlatformDefaults, featureEnabled } from '../plans.ts';
import { ALL_PERMISSIONS } from '../rbac.ts';

export const LOCALES = [
  { code: 'en-US', name: 'English (United States)', status: 'complete', rtl: false },
  { code: 'en-GB', name: 'English (United Kingdom)', status: 'complete', rtl: false },
  { code: 'fr-FR', name: 'Français', status: 'architecture ready - strings not translated', rtl: false },
  { code: 'de-DE', name: 'Deutsch', status: 'architecture ready - strings not translated', rtl: false },
  { code: 'es-ES', name: 'Español', status: 'architecture ready - strings not translated', rtl: false },
  { code: 'ar', name: 'العربية', status: 'RTL layout ready - strings not translated', rtl: true },
];
export const ONBOARDING_STEPS = [
  { key: 'company', title: 'Create company workspace', detect: `SELECT COUNT(*) n FROM tenants WHERE id = ?` },
  { key: 'region', title: 'Set country and currency', manual: true }, { key: 'units', title: 'Configure units', manual: true },
  { key: 'crews', title: 'Set labor and crew information', detect: 'SELECT COUNT(*) n FROM crews WHERE tenant_id = ?' },
  { key: 'rates', title: 'Configure services and rate cards', detect: 'SELECT COUNT(*) n FROM rate_versions WHERE tenant_id = ?' },
  { key: 'customers', title: 'Add initial customers', detect: 'SELECT COUNT(*) n FROM customers WHERE tenant_id = ? AND deleted_at IS NULL AND COALESCE(is_demo,0) = 0' },
  { key: 'property', title: 'Add first property', detect: 'SELECT COUNT(*) n FROM properties WHERE tenant_id = ? AND deleted_at IS NULL' },
  { key: 'estimate', title: 'Create first estimate', detect: 'SELECT COUNT(*) n FROM estimate_versions WHERE tenant_id = ?' },
  { key: 'proposal', title: 'Generate first proposal', detect: 'SELECT COUNT(*) n FROM proposals WHERE tenant_id = ? AND deleted_at IS NULL' },
  { key: 'dashboard', title: 'Review dashboard', manual: true },
];
const SAFE_KEY = /^[a-z][a-z0-9_.]{2,60}$/; const PII_KEY = /mail|name|phone|address|token|password|secret|note|text|body/i;

export function registerPlatform(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  ensurePlatformDefaults(app.db);
  const prev = app.guards.get('properties');
  app.guard('properties', (op, data, existing, p) => {
    prev?.(op, data, existing, p);
    if (op === 'create') { const l = app.db.get('SELECT pl.max_properties m FROM tenants t JOIN subscription_plans pl ON pl.key = t.plan_key WHERE t.id = ?', [p.tenantId]); const n = app.db.get('SELECT COUNT(*) n FROM properties WHERE tenant_id = ? AND deleted_at IS NULL', [p.tenantId])!.n; if (l?.m != null && n >= l.m) throw new HttpError(402, 'PLAN_LIMIT', `The workspace plan allows ${l.m} properties`); }
  });

  // ---- public/system
  app.get('/api/v1/health', 'none', () => { const t0 = Date.now(); app.db.get('SELECT 1'); return { status: 'ok', db: 'ok', dialect: app.db.dialect, db_ms: Date.now() - t0, time: nowIso() }; });
  // readiness: the database answers AND every migration file has been applied (orchestrators should gate traffic on this, not on /health)
  app.get('/api/v1/ready', 'none', () => { const n = app.db.get('SELECT COUNT(*) AS n FROM schema_migrations')!.n as number; if (n < 5) throw new HttpError(503, 'NOT_READY', 'Migrations are not fully applied'); return { ready: true, migrations: n }; });
  app.get('/api/v1/i18n/config', 'none', () => ({ locales: LOCALES, currencies: [{ code: 'USD', symbol: '$' }, { code: 'GBP', symbol: '£' }, { code: 'EUR', symbol: '€' }], currency_note: 'Any ISO 4217 code can be configured; formatting uses the runtime Intl database.', unit_systems: ['imperial', 'metric'], tax: 'Tax rates are never preset. Enter your own rate and label; consult a qualified advisor for your jurisdiction.' }));
  app.get('/api/v1/openapi.json', 'none', () => openapi(app));
  app.get('/api/v1/meta/resources', 'tenant', (c) => ({ data: RESOURCES.filter((r) => c.principal!.permissions.has(`${r.name}:read`)).map((r) => ({ name: r.name, module: r.module, search: r.search.length > 0, immutable: r.immutable, can_write: c.principal!.permissions.has(`${r.name}:write`) && !r.immutable, can_delete: c.principal!.permissions.has(`${r.name}:delete`) && !r.immutable && !r.noDelete, cols: r.cols.map((k) => ({ name: k.name, kind: k.kind, required: k.required, enum: k.enumValues ?? null, ref: k.ref ?? null, default: k.def ?? null })) })) }));
  app.get('/api/v1/features', 'tenant', (c) => { const t = c.principal!.tenantId; const plan = app.db.get('SELECT p.* FROM tenants t JOIN subscription_plans p ON p.key = t.plan_key WHERE t.id = ?', [t]); return { plan, flags: Object.fromEntries(DEFAULT_FLAGS.map((f) => [f.key, featureEnabled(app.db, t, f.key)])), billing: 'Paid billing is not enabled. No prices are configured.' }; });
  app.get('/api/v1/admin/plan', 'tenant', (c) => { const t = c.principal!.tenantId; const plan = app.db.get('SELECT p.* FROM tenants t JOIN subscription_plans p ON p.key = t.plan_key WHERE t.id = ?', [t]); return { plan, usage: { staff_users: app.db.get('SELECT COUNT(*) n FROM memberships WHERE tenant_id = ? AND customer_id IS NULL', [t])!.n, properties: app.db.get('SELECT COUNT(*) n FROM properties WHERE tenant_id = ? AND deleted_at IS NULL', [t])!.n, ai_requests_this_month: app.db.get(`SELECT COUNT(*) n FROM ai_requests WHERE tenant_id = ? AND substr(created_at,1,7) = ?`, [t, nowIso().slice(0, 7)])!.n } }; }, { perm: 'admin:settings' });

  // ---- content
  app.get('/api/v1/content/knowledge', 'user', (c) => { const q = c.query.get('q'); return { data: q ? app.db.all(`SELECT slug,title,body,module FROM knowledge_articles WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'`, [`%${q.replace(/[%_\\]/g, '\\$&')}%`, `%${q.replace(/[%_\\]/g, '\\$&')}%`]) : app.db.all('SELECT slug,title,body,module FROM knowledge_articles ORDER BY title') }; });
  app.get('/api/v1/content/changelog', 'user', () => ({ data: app.db.all('SELECT version,title,body,released_at FROM changelog ORDER BY released_at DESC') }));
  app.get('/api/v1/content/announcements', 'user', () => ({ data: app.db.all('SELECT id,title,body,published_at FROM platform_announcements ORDER BY published_at DESC LIMIT 20') }));

  // ---- onboarding
  app.get('/api/v1/onboarding', 'tenant', (c) => { const p = c.principal!; const manual = new Set(app.db.all('SELECT step FROM onboarding_progress WHERE tenant_id = ? AND user_id = ? AND done = 1', [p.tenantId, p.userId]).map((r) => r.step)); const steps = ONBOARDING_STEPS.map((s, i) => { const auto = s.detect ? (app.db.get(s.detect, [p.tenantId])!.n > 0) : false; return { n: i + 1, key: s.key, title: s.title, done: auto || manual.has(s.key), detected_from_data: auto }; }); return { steps, completed: steps.filter((s) => s.done).length, total: steps.length, demo_available: true }; });
  app.post('/api/v1/onboarding/:step/done', 'tenant', (c) => { const p = c.principal!; if (!ONBOARDING_STEPS.some((s) => s.key === c.params.step)) throw notFound('Unknown step'); app.db.run('INSERT INTO onboarding_progress (id,tenant_id,version,created_at,updated_at,user_id,step,done) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (tenant_id,user_id,step) DO UPDATE SET done = excluded.done, updated_at = excluded.updated_at', [uuid(), p.tenantId, 1, nowIso(), nowIso(), p.userId, c.params.step, 1]); return { ok: true }; });

  // ---- privacy-limited usage analytics (opt-in)
  app.guard('usage-events', (op) => { if (op === 'create') throw new HttpError(403, 'FORBIDDEN', 'Use POST /api/v1/analytics/events (opt-in, PII-filtered)'); });
  app.post('/api/v1/analytics/events', 'tenant', (c) => { const p = c.principal!; if (!featureEnabled(app.db, p.tenantId, 'usage_analytics')) return { recorded: false, reason: 'usage analytics are off for this workspace (opt-in)' }; const ev = String(c.body?.event ?? ''); if (!SAFE_KEY.test(ev)) throw bad('event must look like "estimate.created"'); const props: Record<string, string | number | boolean> = {}; for (const [k, v] of Object.entries<any>(c.body?.props ?? {}).slice(0, 5)) { if (PII_KEY.test(k) || !['string', 'number', 'boolean'].includes(typeof v) || (typeof v === 'string' && v.length > 40)) continue; props[k] = v; } app.db.run('INSERT INTO usage_events (id,tenant_id,version,created_at,updated_at,user_id,event,props) VALUES (?,?,?,?,?,?,?,?)', [uuid(), p.tenantId, 1, nowIso(), nowIso(), null, ev, JSON.stringify(props)]); return { recorded: true, stored_props: Object.keys(props), note: 'No user id, free text or personal fields are stored.' }; });
  app.get('/api/v1/analytics/adoption', 'tenant', (c) => ({ data: app.db.all('SELECT event, COUNT(*) n FROM usage_events WHERE tenant_id = ? GROUP BY event ORDER BY n DESC', [c.principal!.tenantId]) }), { perm: 'reports:view' });

  // ---- platform administration (never reachable by company users; returns metadata and counts, not business records)
  const tenantRow = (t: Row) => ({ id: t.id, name: t.name, slug: t.slug, status: t.status, plan_key: t.plan_key, country: t.country, is_demo: !!t.is_demo, trial_ends_at: t.trial_ends_at, created_at: t.created_at, users: app.db.get('SELECT COUNT(*) n FROM memberships WHERE tenant_id = ?', [t.id])!.n, properties: app.db.get('SELECT COUNT(*) n FROM properties WHERE tenant_id = ?', [t.id])!.n, ai_requests: app.db.get('SELECT COUNT(*) n FROM ai_requests WHERE tenant_id = ?', [t.id])!.n });
  app.get('/api/v1/platform/tenants/:id', 'platform', (c) => { const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [c.params.id]); if (!t) throw notFound('Tenant not found'); return { ...tenantRow(t), flags: Object.fromEntries(DEFAULT_FLAGS.map((f) => [f.key, featureEnabled(app.db, t.id, f.key)])), audit_chain: verifyAuditChain(app, t.id), billing_status: 'not enabled' }; });
  const setStatus = (status: string, from: string[]) => (c: Ctx) => { const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [c.params.id]); if (!t) throw notFound('Tenant not found'); if (!from.includes(t.status)) throw conflict(`Tenant is ${t.status}`); if (!c.body?.reason) throw bad('reason is required'); app.db.tx(() => { app.db.run('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?', [status, nowIso(), t.id]); audit(app, { tenantId: null, userId: c.principal!.userId, kind: 'platform', ip: c.ip }, `tenant.${status}`, 'tenants', t.id, String(c.body.reason).slice(0, 300)); audit(app, { tenantId: t.id, userId: c.principal!.userId, kind: 'platform', ip: c.ip }, `tenant.${status}`, 'tenants', t.id, String(c.body.reason).slice(0, 300)); }); return { ok: true, status }; };
  app.post('/api/v1/platform/tenants/:id/suspend', 'platform', setStatus('suspended', ['trial', 'active']));
  app.post('/api/v1/platform/tenants/:id/reactivate', 'platform', setStatus('active', ['suspended']));
  app.post('/api/v1/platform/tenants/:id/plan', 'platform', (c) => { const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [c.params.id]); if (!t) throw notFound('Tenant not found'); if (!app.db.get('SELECT 1 FROM subscription_plans WHERE key = ?', [c.body?.plan_key])) throw bad('Unknown plan'); app.db.run('UPDATE tenants SET plan_key = ?, updated_at = ? WHERE id = ?', [c.body.plan_key, nowIso(), t.id]); audit(app, { tenantId: t.id, userId: c.principal!.userId, kind: 'platform', ip: c.ip }, 'tenant.plan_changed', 'tenants', t.id, `${t.plan_key} -> ${c.body.plan_key}`); return { ok: true }; });
  app.post('/api/v1/platform/tenants/:id/trial', 'platform', (c) => { const d = Number(c.body?.extend_days); if (!Number.isInteger(d) || d < 1 || d > 90) throw bad('extend_days must be 1-90'); const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [c.params.id]); if (!t) throw notFound('Tenant not found'); const base = t.trial_ends_at && t.trial_ends_at > nowIso() ? t.trial_ends_at : nowIso(); const nd = new Date(base); nd.setUTCDate(nd.getUTCDate() + d); app.db.run('UPDATE tenants SET trial_ends_at = ?, updated_at = ? WHERE id = ?', [nd.toISOString(), nowIso(), t.id]); audit(app, { tenantId: t.id, userId: c.principal!.userId, kind: 'platform' }, 'tenant.trial_extended', 'tenants', t.id, `+${d} days`); return { ok: true, trial_ends_at: nd.toISOString() }; });
  app.post('/api/v1/platform/tenants/:id/flags', 'platform', (c) => { if (!app.db.get('SELECT 1 FROM feature_flags WHERE key = ?', [c.body?.key])) throw bad('Unknown flag'); if (!app.db.get('SELECT 1 FROM tenants WHERE id = ?', [c.params.id])) throw notFound('Tenant not found'); app.db.run('INSERT INTO tenant_feature_flags (tenant_id,flag_key,enabled) VALUES (?,?,?) ON CONFLICT (tenant_id,flag_key) DO UPDATE SET enabled = excluded.enabled', [c.params.id, c.body.key, c.body.enabled ? 1 : 0]); audit(app, { tenantId: c.params.id!, userId: c.principal!.userId, kind: 'platform' }, 'tenant.flag', 'feature_flags', c.body.key, String(!!c.body.enabled)); return { ok: true }; });
  app.get('/api/v1/platform/plans', 'platform', () => ({ data: app.db.all('SELECT * FROM subscription_plans ORDER BY max_users IS NULL, max_users') }));
  app.get('/api/v1/platform/usage', 'platform', () => ({ tenants_by_status: app.db.all('SELECT status, COUNT(*) n FROM tenants GROUP BY status'), tenants_by_plan: app.db.all('SELECT plan_key, COUNT(*) n FROM tenants GROUP BY plan_key'), ai_requests_by_status: app.db.all('SELECT status, COUNT(*) n FROM ai_requests GROUP BY status'), webhook_deliveries_by_status: app.db.all('SELECT status, COUNT(*) n FROM webhook_deliveries GROUP BY status'), trial_conversion: { trials: app.db.get(`SELECT COUNT(*) n FROM tenants WHERE is_demo = 0`)!.n, active: app.db.get(`SELECT COUNT(*) n FROM tenants WHERE status = 'active' AND is_demo = 0`)!.n, note: 'Status only; paid conversion is not tracked because billing is not enabled.' } }));
  app.get('/api/v1/platform/errors', 'platform', () => ({ data: app.db.all(`SELECT tenant_id, action, summary, at FROM audit_logs WHERE action LIKE 'security.%' OR action LIKE '%failed%' ORDER BY rowid DESC LIMIT 100`), note: 'Application errors are written to structured stdout logs; this list shows audited security/failure events only.' }));
  app.post('/api/v1/platform/announcements', 'platform', (c) => { if (!c.body?.title || !c.body?.body) throw bad('title and body required'); const id = uuid(); app.db.run('INSERT INTO platform_announcements (id,title,body,published_at) VALUES (?,?,?,?)', [id, String(c.body.title), String(c.body.body), nowIso()]); return { status: 201, body: { id } }; });
  app.post('/api/v1/platform/knowledge', 'platform', (c) => { if (!c.body?.slug || !c.body?.title || !c.body?.body) throw bad('slug, title, body required'); app.db.run('INSERT INTO knowledge_articles (id,slug,title,body,module) VALUES (?,?,?,?,?) ON CONFLICT (slug) DO UPDATE SET title = excluded.title, body = excluded.body, module = excluded.module', [uuid(), c.body.slug, c.body.title, c.body.body, c.body.module ?? null]); return { status: 201, body: { ok: true } }; });
  app.post('/api/v1/platform/changelog', 'platform', (c) => { if (!c.body?.version || !c.body?.title || !c.body?.body) throw bad('version, title, body required'); app.db.run('INSERT INTO changelog (id,version,title,body,released_at) VALUES (?,?,?,?,?)', [uuid(), c.body.version, c.body.title, c.body.body, nowIso()]); return { status: 201, body: { ok: true } }; });
  seedContent(app);
}
function seedContent(app: App) {
  if (app.db.get('SELECT 1 FROM knowledge_articles LIMIT 1')) return;
  const arts: [string, string, string, string][] = [
    ['first-estimate', 'Create your first estimate', 'Add a customer, a property and zones, pick a rate card, then press Calculate. Every number can be explained with the Explain button, and each calculation is stored as an immutable version.', 'estimating'],
    ['bid-health', 'Reading Bid Health', 'OK, WARNING and CRITICAL come from deterministic rules (missing data, margins below your targets, capacity). The system advises; you decide.', 'estimating'],
    ['rates-versions', 'How rate versions work', 'Rates are never overwritten. Every change creates a new version with an effective date; old estimates keep the version they used.', 'catalog'],
    ['offline-field', 'Working offline in the field', 'Changes made while offline are queued on the device and sent when the connection returns. If someone else changed the same record, you will see a conflict to resolve — nothing is silently overwritten.', 'operations'],
    ['chemicals-safety', 'Chemicals and safety', 'SITEBID PRO stores product names, costs, SDS and label references that you enter. It does not provide mixing or dilution instructions. Always follow the manufacturer label and SDS.', 'resources'],
    ['tax-note', 'Taxes', 'No tax rates are preset. Enter the rate and label your adviser gives you. SITEBID PRO is not a certified accounting or tax system.', 'finance'],
  ];
  for (const [slug, title, body, module] of arts) app.db.run('INSERT INTO knowledge_articles (id,slug,title,body,module) VALUES (?,?,?,?,?)', [uuid(), slug, title, body, module]);
  app.db.run('INSERT INTO changelog (id,version,title,body,released_at) VALUES (?,?,?,?,?)', [uuid(), '3.0.0', 'SITEBID PRO platform build', 'First build of the multi-tenant platform. See KNOWN_LIMITATIONS for what is partial or mock-only.', nowIso()]);
}
function openapi(app: App): Row {
  const paths: Row = {};
  for (const r of app.routes) {
    const path = r.re.source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/').replace(/\/\?$/, '').replace(/\(\[\^\/\]\+\)/g, () => '{p}'); const keys = [...r.keys]; let i = 0; const p = path.replace(/\{p\}/g, () => `{${keys[i++]}}`);
    if (!p.startsWith('/api/')) continue;
    (paths[p] ??= {})[r.method.toLowerCase()] = { summary: `${r.method} ${p}`, security: r.auth === 'none' ? [] : [{ bearer: [] }, { apiKey: [] }], 'x-auth': r.auth, 'x-permission': r.perm ?? null, 'x-portal-accessible': !!r.allowPortal, parameters: keys.map((k) => ({ name: k, in: 'path', required: true, schema: { type: 'string' } })), responses: { '200': { description: 'OK' }, '401': { description: 'Not authenticated' }, '403': { description: 'Permission denied' }, '422': { description: 'Validation error' } } };
  }
  const schemas: Row = {}; for (const r of RESOURCES) schemas[r.name] = { type: 'object', required: r.cols.filter((c) => c.required).map((c) => c.name), properties: Object.fromEntries(r.cols.map((c) => [c.name, { type: c.kind === 'int' || c.kind === 'num' ? 'number' : c.kind === 'bool' ? 'boolean' : 'string', ...(c.enumValues ? { enum: c.enumValues } : {}), ...(c.ref ? { 'x-ref': c.ref } : {}) }])) };
  return { openapi: '3.0.3', info: { title: 'SITEBID PRO API', version: '3.0.0', description: 'Generated from the live route table and resource definitions. Money values are integer minor units. Cookie sessions require X-SB-CSRF: 1; API keys use "Authorization: Bearer sbk_...". Permissions per route are listed in x-permission.' }, servers: [{ url: '/' }], components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'sbk_...' } }, schemas }, paths, 'x-permissions': ALL_PERMISSIONS };
}
moduleRegistrars.push(registerPlatform);
