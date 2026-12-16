-- SITEBID PRO 3.1: security, subscriptions, support and platform settings. Portable across SQLite and PostgreSQL.
ALTER TABLE users ADD COLUMN mfa_recovery_hashes TEXT;
ALTER TABLE tenants ADD COLUMN idle_timeout_minutes INTEGER;
ALTER TABLE subscription_plans ADD COLUMN price_monthly_minor BIGINT;
ALTER TABLE subscription_plans ADD COLUMN price_annual_minor BIGINT;
ALTER TABLE subscription_plans ADD COLUMN price_currency TEXT;
ALTER TABLE subscription_plans ADD COLUMN max_storage_mb INTEGER;
ALTER TABLE subscription_plans ADD COLUMN trial_days INTEGER NOT NULL DEFAULT 14;
ALTER TABLE subscription_plans ADD COLUMN active INTEGER NOT NULL DEFAULT 1;

CREATE TABLE platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- One row per tenant subscription history entry; the latest non-canceled row is the current subscription.
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  plan_key TEXT NOT NULL REFERENCES subscription_plans(key),
  status TEXT NOT NULL CHECK (status IN ('trialing','active','past_due','canceled','incomplete','paused')),
  billing_interval TEXT NOT NULL DEFAULT 'month' CHECK (billing_interval IN ('month','year')),
  provider TEXT NOT NULL DEFAULT 'none',
  provider_subscription_id TEXT,
  current_period_start TEXT,
  current_period_end TEXT,
  trial_ends_at TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0,1)),
  canceled_at TEXT,
  is_sandbox INTEGER NOT NULL DEFAULT 0 CHECK (is_sandbox IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_subscriptions_tenant ON subscriptions (tenant_id, created_at);
CREATE UNIQUE INDEX idx_subscriptions_provider_ref ON subscriptions (provider, provider_subscription_id);

-- Inbound provider events, stored before processing so a replay of the same event id is a no-op (idempotency).
CREATE TABLE billing_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL,
  tenant_id TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','ignored','failed')),
  error TEXT,
  is_sandbox INTEGER NOT NULL DEFAULT 0 CHECK (is_sandbox IN (0,1)),
  received_at TEXT NOT NULL,
  processed_at TEXT,
  UNIQUE (provider, event_id)
);

CREATE TABLE platform_payments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  subscription_id TEXT REFERENCES subscriptions(id),
  provider TEXT NOT NULL,
  provider_payment_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed','refunded')),
  failure_reason TEXT,
  refunded_minor BIGINT NOT NULL DEFAULT 0,
  receipt_number TEXT,
  is_sandbox INTEGER NOT NULL DEFAULT 0 CHECK (is_sandbox IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (provider, provider_payment_id)
);
CREATE INDEX idx_platform_payments_tenant ON platform_payments (tenant_id, created_at);

CREATE TABLE platform_tickets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  requester_user_id TEXT REFERENCES users(id),
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('general','billing','bug','feature','security','data')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved','closed')),
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_platform_tickets_status ON platform_tickets (status, created_at);
CREATE TABLE platform_ticket_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES platform_tickets(id),
  author_kind TEXT NOT NULL CHECK (author_kind IN ('customer','staff','internal_note')),
  author_user_id TEXT REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_platform_ticket_messages ON platform_ticket_messages (ticket_id, created_at);

CREATE TABLE security_alerts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  user_id TEXT,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  detail TEXT NOT NULL,
  ip TEXT,
  created_at TEXT NOT NULL,
  acked_at TEXT,
  acked_by TEXT
);
CREATE INDEX idx_security_alerts ON security_alerts (tenant_id, created_at);
