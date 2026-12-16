-- SITEBID PRO core (platform + identity) tables. Portable across SQLite and PostgreSQL.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','suspended','closed')),
  plan_key TEXT NOT NULL DEFAULT 'starter',
  country TEXT NOT NULL DEFAULT 'US',
  currency TEXT NOT NULL DEFAULT 'USD',
  locale TEXT NOT NULL DEFAULT 'en-US',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  unit_system TEXT NOT NULL DEFAULT 'imperial' CHECK (unit_system IN ('imperial','metric')),
  brand_color TEXT,
  brand_name TEXT,
  logo_document_id TEXT,
  custom_domain TEXT,
  data_region TEXT NOT NULL DEFAULT 'unspecified',
  retention_days INTEGER NOT NULL DEFAULT 2555,
  tax_display_mode TEXT NOT NULL DEFAULT 'excl' CHECK (tax_display_mode IN ('excl','incl','none')),
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  trial_ends_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','locked','disabled')),
  is_platform_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_platform_admin IN (0,1)),
  mfa_enabled INTEGER NOT NULL DEFAULT 0 CHECK (mfa_enabled IN (0,1)),
  mfa_secret_enc TEXT,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  locale TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);
CREATE TABLE role_permissions (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  role_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  PRIMARY KEY (tenant_id, role_id, permission),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles(tenant_id, id)
);
CREATE TABLE memberships (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role_id TEXT NOT NULL,
  branch_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','disabled')),
  customer_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles(tenant_id, id)
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  tenant_id TEXT REFERENCES tenants(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  mfa_verified INTEGER NOT NULL DEFAULT 0 CHECK (mfa_verified IN (0,1)),
  revoked_at TEXT
);
CREATE TABLE login_history (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  email TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0,1)),
  reason TEXT,
  ip TEXT,
  user_agent TEXT,
  at TEXT NOT NULL
);
CREATE TABLE password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  actor_user_id TEXT,
  actor_kind TEXT NOT NULL DEFAULT 'user' CHECK (actor_kind IN ('user','api_key','system','ai','platform')),
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  summary TEXT,
  ip TEXT,
  at TEXT NOT NULL,
  prev_hash TEXT,
  hash TEXT
);
CREATE INDEX idx_audit_tenant_at ON audit_logs (tenant_id, at);
CREATE INDEX idx_audit_entity ON audit_logs (tenant_id, entity, entity_id);
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  rotated_from TEXT
);
CREATE TABLE subscription_plans (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  max_users INTEGER,
  max_properties INTEGER,
  ai_enabled INTEGER NOT NULL DEFAULT 0,
  monthly_ai_requests INTEGER NOT NULL DEFAULT 0,
  features TEXT NOT NULL DEFAULT '',
  price_note TEXT NOT NULL DEFAULT 'Pricing not configured'
);
CREATE TABLE feature_flags (
  key TEXT PRIMARY KEY,
  description TEXT,
  default_enabled INTEGER NOT NULL DEFAULT 0 CHECK (default_enabled IN (0,1))
);
CREATE TABLE tenant_feature_flags (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  flag_key TEXT NOT NULL REFERENCES feature_flags(key),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  PRIMARY KEY (tenant_id, flag_key)
);
CREATE TABLE platform_announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  published_at TEXT NOT NULL
);
CREATE TABLE knowledge_articles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  module TEXT
);
CREATE TABLE changelog (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  released_at TEXT NOT NULL
);
