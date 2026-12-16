import type { Db } from './db.ts';
/** Default entitlement LIMITS (not prices). Platform administrators can edit them. Pricing is deliberately not configured. */
export const DEFAULT_PLANS = [
  { key: 'starter', name: 'Starter', max_users: 10, max_properties: 50, ai_enabled: 0, monthly_ai_requests: 0, features: 'core' },
  { key: 'professional', name: 'Professional', max_users: 25, max_properties: 500, ai_enabled: 1, monthly_ai_requests: 500, features: 'core,ai,public_api,workflows' },
  { key: 'business', name: 'Business', max_users: 100, max_properties: 5000, ai_enabled: 1, monthly_ai_requests: 5000, features: 'core,ai,public_api,workflows,white_label,sso_ready' },
  { key: 'enterprise', name: 'Enterprise', max_users: null, max_properties: null, ai_enabled: 1, monthly_ai_requests: 0, features: 'core,ai,public_api,workflows,white_label,sso_ready,custom_domain' },
] as const;
export const DEFAULT_FLAGS = [
  { key: 'white_label', description: 'Custom brand name, colours and domain', default_enabled: 0 },
  { key: 'usage_analytics', description: 'Privacy-limited product usage events (opt-in)', default_enabled: 0 },
  { key: 'public_api', description: 'Public REST API keys', default_enabled: 1 },
  { key: 'ai_agents', description: 'AI agents may be switched on by tenant admins', default_enabled: 1 },
];
export function ensurePlatformDefaults(db: Db): void {
  for (const p of DEFAULT_PLANS) db.run('INSERT INTO subscription_plans (key,name,max_users,max_properties,ai_enabled,monthly_ai_requests,features,price_note) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING', [p.key, p.name, p.max_users, p.max_properties, p.ai_enabled, p.monthly_ai_requests, p.features, 'Pricing not configured']);
  for (const f of DEFAULT_FLAGS) db.run('INSERT INTO feature_flags (key,description,default_enabled) VALUES (?,?,?) ON CONFLICT DO NOTHING', [f.key, f.description, f.default_enabled]);
}
/** Tenant override > plan feature list > global default. */
export function featureEnabled(db: Db, tenantId: string, flag: string): boolean {
  const o = db.get('SELECT enabled FROM tenant_feature_flags WHERE tenant_id = ? AND flag_key = ?', [tenantId, flag]); if (o) return !!o.enabled;
  const t = db.get('SELECT p.features FROM tenants t JOIN subscription_plans p ON p.key = t.plan_key WHERE t.id = ?', [tenantId]); if (t && String(t.features).split(',').includes(flag)) return true;
  return !!db.get('SELECT default_enabled FROM feature_flags WHERE key = ?', [flag])?.default_enabled;
}
