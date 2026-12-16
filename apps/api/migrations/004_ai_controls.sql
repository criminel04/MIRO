-- SITEBID PRO 3.1: tenant-level AI controls (consent, limits). Portable across SQLite and PostgreSQL.
ALTER TABLE tenants ADD COLUMN ai_consent_at TEXT;
ALTER TABLE tenants ADD COLUMN ai_consent_by TEXT;
ALTER TABLE tenants ADD COLUMN ai_requests_per_hour INTEGER;
ALTER TABLE tenants ADD COLUMN ai_monthly_token_limit INTEGER;
ALTER TABLE tenants ADD COLUMN ai_max_output_tokens INTEGER;
