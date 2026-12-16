import type { App, Ctx, Principal } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { bad, conflict, forbidden, notFound, nowIso } from '../util.ts';
import { createRow, resource } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import * as E from '../../../../packages/engine/src/index.ts';
import { jobFigures } from './operations.ts';

const today = () => nowIso().slice(0, 10);
export function invoiceBalance(app: App, tenantId: string, inv: Row): { paid: number; balance: number } {
  const paid = app.db.get('SELECT COALESCE(SUM(amount),0) AS p FROM payments WHERE tenant_id = ? AND invoice_id = ?', [tenantId, inv.id])!.p as number;
  return { paid, balance: inv.total - paid };
}
export function csvOf(rows: Row[]): string {
  if (!rows.length) return '\n'; const cols = Object.keys(rows[0]!);
  const q = (x: unknown) => { const s = x == null ? '' : String(x); const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe; };
  return [cols.join(','), ...rows.map((r) => cols.map((k) => q(r[k])).join(','))].join('\n') + '\n';
}
const reply = (c: Ctx, rows: Row[], extra: Row = {}) => c.query.get('format') === 'csv' ? { raw: csvOf(rows), contentType: 'text/csv; charset=utf-8' } : { data: rows, ...extra };

export function registerFinance(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  for (const r of ['invoices', 'invoice-lines', 'payments']) app.guard(r, (op, data) => {
    if (r === 'invoices' && op === 'update') { for (const k of ['status', 'subtotal', 'tax', 'total', 'currency', 'customer_id', 'job_id', 'contract_id', 'estimate_id']) if (k in data) throw forbidden(`"${k}" is managed by the invoicing workflow`); return; }
    throw forbidden(`${r} are created and changed through the finance endpoints (totals and balances are computed by the server)`);
  });
  app.guard('expenses', (op, data) => { if ('amount' in data && !(Number.isSafeInteger(data.amount) && data.amount >= 0)) throw bad('amount must be a non-negative whole number of minor units'); });

  app.post('/api/v1/invoices', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'invoices:write'); const b = c.body ?? {}; if (!b.number) throw bad('number is required'); if (!Array.isArray(b.lines) || !b.lines.length) throw bad('At least one invoice line is required');
    const tenant = app.db.get('SELECT currency FROM tenants WHERE id = ?', [p.tenantId])!; let customerId = b.customer_id; let job: Row | undefined;
    if (b.job_id) { job = app.db.get('SELECT * FROM jobs WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, b.job_id]); if (!job) throw notFound('Job not found'); if (customerId && customerId !== job.customer_id) throw bad('job_id belongs to a different customer'); customerId = job.customer_id; }
    if (!customerId) throw bad('customer_id is required');
    let subtotal = 0; const lines = b.lines.map((l: Row) => { const q = l.quantity === undefined ? 1 : Number(l.quantity); if (!(q > 0) || !Number.isInteger(l.unit_price) || !l.description) throw bad('Each line needs description, quantity > 0 and unit_price in whole minor units'); const amount = E.roundHalfUp(q * l.unit_price); subtotal += amount; return { description: String(l.description), quantity: q, unit_price: l.unit_price, amount }; });
    let tax = 0, label: string | null = null; if (b.tax_rate !== undefined) { const r = Number(b.tax_rate); if (!(r >= 0 && r < 1) || !b.tax_label) throw bad('tax_rate (fraction, entered by you) needs a tax_label; no tax rate is ever assumed'); tax = E.roundHalfUp(subtotal * r); label = String(b.tax_label); }
    const sys = A(c); const inv = createRow(app, sys, null, resource('invoices'), { number: b.number, customer_id: customerId, job_id: b.job_id ?? null, contract_id: b.contract_id ?? job?.contract_id ?? null, estimate_id: job?.estimate_id ?? null, issue_date: b.issue_date ?? null, due_date: b.due_date ?? null, subtotal, tax, total: subtotal + tax, is_deposit: b.is_deposit ? 1 : 0, currency: tenant.currency, tax_label: label, notes: b.notes ?? null, branch_id: job?.branch_id ?? null }, { silent: true });
    for (const l of lines) createRow(app, sys, null, resource('invoice-lines'), { invoice_id: inv.id, ...l }, { silent: true });
    return { status: 201, body: { data: inv, lines: lines.length } };
  }));
  const loadInv = (p: Principal, id: string) => { const i = app.db.get('SELECT * FROM invoices WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, id]); if (!i || (p.branchId && i.branch_id && i.branch_id !== p.branchId)) throw notFound('Invoice not found'); return i; };
  app.post('/api/v1/invoices/:id/send', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'invoices:write'); const i = loadInv(p, c.params.id!); if (i.status !== 'draft') throw conflict(`Invoice is ${i.status}`); const due = c.body?.due_date ?? i.due_date; if (!due) throw bad('due_date is required to send an invoice'); app.db.run('UPDATE invoices SET status = ?, issue_date = COALESCE(issue_date, ?), due_date = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ['sent', today(), due, nowIso(), p.tenantId, i.id]); audit(app, A(c), 'invoice.sent', 'invoices', i.id, i.number); app.emit(p.tenantId, 'invoices.sent', { id: i.id, number: i.number, customer_id: i.customer_id }); return { ok: true, invoice_status: 'sent' }; }));
  app.post('/api/v1/invoices/:id/void', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'invoices:write'); const i = loadInv(p, c.params.id!); if (i.status === 'void') throw conflict('Already void'); if (invoiceBalance(app, p.tenantId, i).paid > 0) throw conflict('Invoices with payments cannot be voided; record a refund/credit note in your accounting system'); if (!c.body?.reason) throw bad('reason is required'); app.db.run('UPDATE invoices SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ['void', nowIso(), p.tenantId, i.id]); audit(app, A(c), 'invoice.voided', 'invoices', i.id, c.body.reason); return { ok: true, invoice_status: 'void' }; }));
  app.get('/api/v1/invoices/:id/balance', 'tenant', (c) => { const p = c.principal!; const i = loadInv(p, c.params.id!); const b = invoiceBalance(app, p.tenantId, i); return { total: i.total, ...b, status: i.status, overdue: i.due_date && i.due_date < today() && b.balance > 0 && !['void', 'draft'].includes(i.status) }; }, { perm: 'invoices:read' });

  app.post('/api/v1/payments', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'finance:record_payment'); const b = c.body ?? {}; const i = loadInv(p, b.invoice_id ?? ''); const key = String(c.headers['idempotency-key'] ?? b.idempotency_key ?? '') || null;
    if (key) { const ex = app.db.get('SELECT * FROM payments WHERE tenant_id = ? AND invoice_id = ? AND reference = ?', [p.tenantId, i.id, 'idem:' + key]); if (ex) return { status: 200, body: { data: ex, duplicate: true } }; }
    if (['draft', 'void', 'paid'].includes(i.status)) throw conflict(`Invoice is ${i.status}; payments are not accepted`);
    if (!Number.isSafeInteger(b.amount) || b.amount <= 0) throw bad('amount must be a positive whole number of minor units'); if (!['bank', 'card_external', 'cash', 'check', 'other'].includes(b.method)) throw bad('method must be bank, card_external, cash, check or other');
    const { balance } = invoiceBalance(app, p.tenantId, i); if (b.amount > balance) throw conflict(`Payment exceeds the outstanding balance (${balance}); overpayments are not recorded`);
    const pay = createRow(app, A(c), null, resource('payments'), { invoice_id: i.id, amount: b.amount, method: b.method, received_on: b.received_on ?? today(), reference: key ? 'idem:' + key : (b.reference ?? null), is_test: b.is_test ? 1 : 0 }, { silent: true });
    const left = balance - b.amount; app.db.run('UPDATE invoices SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [left === 0 ? 'paid' : 'partial', nowIso(), p.tenantId, i.id]);
    audit(app, A(c), 'payment.recorded', 'payments', pay.id, `${i.number} ${b.amount}${b.is_test ? ' (test)' : ''}`); app.emit(p.tenantId, 'payments.recorded', { id: pay.id, invoice_id: i.id, amount: b.amount, customer_id: i.customer_id });
    return { status: 201, body: { data: pay, outstanding_balance: left, invoice_status: left === 0 ? 'paid' : 'partial', note: 'Recorded only. No money moved through SITEBID PRO; connect a payment provider under Integrations for real collection.' } };
  }));
  app.post('/api/v1/finance/mark-overdue', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'invoices:write'); const rows = app.db.all(`SELECT * FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND status IN ('sent','partial') AND due_date < ?`, [p.tenantId, today()]); let n = 0; for (const i of rows) { app.db.run(`UPDATE invoices SET status = 'overdue', version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`, [nowIso(), p.tenantId, i.id]); app.emit(p.tenantId, 'invoices.overdue', { id: i.id, number: i.number, customer_id: i.customer_id }); n++; } return { marked: n }; }));

  // ---- reports (all computed from recorded data; no estimates presented as facts) ----
  app.get('/api/v1/reports/ar-aging', 'tenant', (c) => {
    const p = need(c, 'reports:view'); const asOf = c.query.get('as_of') ?? today(); const buckets: Record<string, number> = { current: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 }; const rows: Row[] = [];
    for (const i of app.db.all(`SELECT i.*, c.name AS customer FROM invoices i JOIN customers c ON c.tenant_id=i.tenant_id AND c.id=i.customer_id WHERE i.tenant_id = ? AND i.deleted_at IS NULL AND i.status IN ('sent','partial','overdue')`, [p.tenantId])) {
      const { balance } = invoiceBalance(app, p.tenantId, i); if (balance <= 0) continue; const days = i.due_date ? Math.floor((Date.parse(asOf) - Date.parse(i.due_date)) / 864e5) : 0; const k = days <= 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+'; buckets[k]! += balance; rows.push({ invoice: i.number, customer: i.customer, due_date: i.due_date, days_past_due: Math.max(0, days), balance, bucket: k });
    }
    return c.query.get('format') === 'csv' ? { raw: csvOf(rows), contentType: 'text/csv; charset=utf-8' } : { as_of: asOf, buckets, total: Object.values(buckets).reduce((a, b) => a + b, 0), rows, basis: 'recorded invoices and payments' };
  });
  app.get('/api/v1/reports/profitability', 'tenant', (c) => {
    const p = need(c, 'finance:view_profit'); const by = c.query.get('by') ?? 'contract'; const jobs = app.db.all(`SELECT * FROM jobs WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'completed'`, [p.tenantId]); const groups = new Map<string, { key: string; label: string; jobs: number; revenue: number; cost: number; est_cost: number; hours_est: number; hours_act: number }>();
    const add = (key: string, label: string, j: Row, f: ReturnType<typeof jobFigures>, w = 1) => { if (!f.a) return; const g = groups.get(key) ?? { key, label, jobs: 0, revenue: 0, cost: 0, est_cost: 0, hours_est: 0, hours_act: 0 }; g.jobs += w === 1 ? 1 : 0; g.revenue += Math.round((f.invoiced || f.a.revenue || 0) * w); g.cost += Math.round((f.actualCost ?? 0) * w); g.est_cost += Math.round(j.estimated_cost * w); g.hours_est += j.estimated_hours * w; g.hours_act += f.a.actual_hours * w; groups.set(key, g); };
    for (const j of jobs) {
      const f = jobFigures(app, p.tenantId, j); if (!f.a) continue;
      if (by === 'job') add(j.id, j.number, j, f);
      else if (by === 'contract') { if (j.contract_id) add(j.contract_id, app.db.get('SELECT number FROM contracts WHERE id = ?', [j.contract_id])?.number ?? j.contract_id, j, f); else add('none', '(no contract)', j, f); }
      else if (by === 'property') add(j.property_id ?? 'none', app.db.get('SELECT name FROM properties WHERE id = ?', [j.property_id])?.name ?? '(none)', j, f);
      else if (by === 'branch') add(j.branch_id ?? 'none', app.db.get('SELECT name FROM branches WHERE id = ?', [j.branch_id])?.name ?? '(no branch)', j, f);
      else if (by === 'crew') add(j.crew_id ?? 'none', app.db.get('SELECT name FROM crews WHERE id = ?', [j.crew_id])?.name ?? '(no crew)', j, f);
      else if (by === 'service') { const zs = app.db.all('SELECT z.estimated_hours, s.name FROM job_zone_actuals z LEFT JOIN services s ON s.id=z.service_id WHERE z.tenant_id = ? AND z.job_id = ?', [p.tenantId, j.id]); const tot = zs.reduce((s, z) => s + z.estimated_hours, 0); for (const z of zs) add(z.name ?? '(none)', z.name ?? '(none)', j, f, tot ? z.estimated_hours / tot : 1 / zs.length); }
      else throw bad('by must be job, contract, property, branch, crew or service');
    }
    const rows = [...groups.values()].map((g) => ({ ...g, profit: g.revenue - g.cost, margin: g.revenue ? (g.revenue - g.cost) / g.revenue : null, hours_variance_pct: g.hours_est ? (g.hours_act - g.hours_est) / g.hours_est : null }));
    return reply(c, rows, { by, basis: 'completed jobs with recorded actuals; revenue = invoiced (else entered) revenue; cost = recorded actual costs + expenses linked to the job', ...(by === 'service' ? { allocation_note: 'Service profitability allocates each job\'s revenue and cost to services in proportion to estimated hours (an allocation assumption, not a measurement).' } : {}) });
  });
  app.get('/api/v1/reports/cashflow', 'tenant', (c) => {
    const p = need(c, 'finance:view_profit'); const from = c.query.get('from') ?? '0000-01-01', to = c.query.get('to') ?? '9999-12-31'; const m = new Map<string, { month: string; received: number; expenses: number }>(); const g = (k: string) => { const x = m.get(k) ?? { month: k, received: 0, expenses: 0 }; m.set(k, x); return x; };
    for (const r of app.db.all('SELECT received_on d, amount a FROM payments WHERE tenant_id = ? AND received_on BETWEEN ? AND ?', [p.tenantId, from, to])) g(r.d.slice(0, 7)).received += r.a;
    for (const r of app.db.all('SELECT incurred_on d, amount a FROM expenses WHERE tenant_id = ? AND incurred_on BETWEEN ? AND ?', [p.tenantId, from, to])) g(r.d.slice(0, 7)).expenses += r.a;
    return reply(c, [...m.values()].sort((a, b) => a.month.localeCompare(b.month)).map((x) => ({ ...x, net: x.received - x.expenses })), { basis: 'recorded payments and expenses only; not a forecast' });
  });
  app.get('/api/v1/reports/budget-vs-actual', 'tenant', (c) => {
    const p = need(c, 'reports:view'); const per = app.db.get('SELECT * FROM financial_periods WHERE tenant_id = ? AND id = ?', [p.tenantId, c.query.get('period_id')]); if (!per) throw notFound('Financial period not found');
    const rows = app.db.all('SELECT category, SUM(amount) AS budget FROM budgets WHERE tenant_id = ? AND period_id = ? GROUP BY category', [p.tenantId, per.id]).map((b) => { const act = app.db.get('SELECT COALESCE(SUM(amount),0) AS a FROM expenses WHERE tenant_id = ? AND category = ? AND incurred_on BETWEEN ? AND ?', [p.tenantId, b.category, per.start_date, per.end_date])!.a as number; return { category: b.category, budget: b.budget, actual: act, variance: act - b.budget, variance_pct: b.budget ? (act - b.budget) / b.budget : null }; });
    return reply(c, rows, { period: per.name });
  });
  app.get('/api/v1/contracts/:id/performance', 'tenant', (c) => {
    const p = need(c, 'finance:view_profit'); const k = app.db.get('SELECT * FROM contracts WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, c.params.id]); if (!k) throw notFound('Contract not found');
    const inv = app.db.get(`SELECT COALESCE(SUM(total),0) AS invoiced FROM invoices WHERE tenant_id = ? AND contract_id = ? AND status != 'void' AND deleted_at IS NULL`, [p.tenantId, k.id])!.invoiced as number;
    const paid = app.db.get(`SELECT COALESCE(SUM(p.amount),0) AS x FROM payments p JOIN invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id WHERE p.tenant_id = ? AND i.contract_id = ? AND i.status != 'void'`, [p.tenantId, k.id])!.x as number;
    let cost = 0, jobs = 0; for (const j of app.db.all(`SELECT * FROM jobs WHERE tenant_id = ? AND contract_id = ? AND status = 'completed'`, [p.tenantId, k.id])) { const f = jobFigures(app, p.tenantId, j); if (f.a) { cost += f.actualCost ?? 0; jobs++; } }
    const exp = app.db.get('SELECT COALESCE(SUM(amount),0) AS x FROM expenses WHERE tenant_id = ? AND contract_id = ? AND job_id IS NULL', [p.tenantId, k.id])!.x as number; cost += exp;
    return { contract: k.number, annual_value: k.annual_value, invoiced: inv, paid, outstanding: inv - paid, completed_jobs_with_actuals: jobs, actual_cost: cost, actual_profit: inv - cost, actual_margin: inv ? (inv - cost) / inv : null, floor_margin: k.floor_margin_ppm / 1e6, below_floor: inv > 0 && (inv - cost) / inv < k.floor_margin_ppm / 1e6, basis: 'recorded invoices, job actuals and contract-level expenses' };
  });
}
moduleRegistrars.push(registerFinance);
