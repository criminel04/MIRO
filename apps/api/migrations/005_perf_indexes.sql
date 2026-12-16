-- 3.1 performance indexes, added after measuring analytics queries on a 30,000-invoice tenant (see docs/PERFORMANCE.md).
-- Idempotent and dialect-neutral (SQLite and PostgreSQL).
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_issue ON invoices (tenant_id, issue_date);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status ON invoices (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_received ON payments (tenant_id, received_on);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_incurred ON expenses (tenant_id, incurred_on);
CREATE INDEX IF NOT EXISTS idx_customers_tenant_name ON customers (tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_opportunities_tenant_status ON opportunities (tenant_id, status);
