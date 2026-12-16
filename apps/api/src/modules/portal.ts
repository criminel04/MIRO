import type { App, Ctx } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { bad, conflict, forbidden, notFound, nowIso, sha256, token } from '../util.ts';
import { createRow, resource } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import { addMembership, createUser } from './auth.ts';
import { invoiceBalance } from './finance.ts';

/** Customer portal: every query is scoped by the portal user's own customer_id taken from the SERVER-SIDE membership, never from the request. */
function customerOf(c: Ctx): { tenantId: string; customerId: string } {
  const p = c.principal!; if (p.roleKey !== 'customer_portal' || !p.customerId) throw forbidden('Customer portal users only'); return { tenantId: p.tenantId, customerId: p.customerId };
}
export function registerPortal(app: App) {
  const P = (path: string, h: (c: Ctx, s: { tenantId: string; customerId: string }) => unknown, method: 'get' | 'post' = 'get') => app[method](`/api/v1/portal${path}`, 'tenant', (c) => h(c, customerOf(c)), { allowPortal: true });
  app.post('/api/v1/customers/:id/portal-users', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'portal:manage'); const cust = app.db.get('SELECT * FROM customers WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, c.params.id]); if (!cust) throw notFound('Customer not found');
    const email = String(c.body?.email ?? '').toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('A valid email is required'); const name = String(c.body?.name ?? email);
    let u = app.db.get('SELECT id FROM users WHERE email = ?', [email]); if (u && app.db.get('SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ?', [p.tenantId, u.id])) throw conflict('That user already has access to this workspace');
    const role = app.db.get(`SELECT id FROM roles WHERE tenant_id = ? AND key = 'customer_portal'`, [p.tenantId])!; const uid = u?.id ?? createUser(app, email, name, token(24) + 'aA1');
    addMembership(app, p.tenantId, uid, role.id, null, cust.id); const tok = token(32);
    app.db.run('INSERT INTO password_resets (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)', [crypto.randomUUID(), uid, sha256(tok), new Date(Date.now() + 72 * 3600e3).toISOString()]);
    audit(app, actorOf(p, c.ip), 'portal.user_invited', 'customers', cust.id, email);
    return { status: 201, body: { user_id: uid, customer_id: cust.id, ...(process.env.SITEBID_DEV_EXPOSE_TOKENS === '1' ? { dev_reset_token: tok } : { note: 'An invitation e-mail is sent only when an e-mail provider is connected; share the set-password link manually otherwise.' }) } };
  }));

  P('/me', (c, s) => ({ customer: app.db.get('SELECT id, name FROM customers WHERE tenant_id = ? AND id = ?', [s.tenantId, s.customerId]), company: app.db.get('SELECT name, brand_name, brand_color FROM tenants WHERE id = ?', [s.tenantId]) }));
  P('/proposals', (c, s) => ({ data: app.db.all(`SELECT id, number, title, status, valid_until, current_version_no FROM proposals WHERE tenant_id = ? AND customer_id = ? AND deleted_at IS NULL AND status IN ('sent','accepted','rejected','revision_requested') ORDER BY created_at DESC`, [s.tenantId, s.customerId]) }));
  P('/proposals/:id', (c, s) => {
    const pr = app.db.get(`SELECT id, number, title, status, valid_until, current_version_no, terms FROM proposals WHERE tenant_id = ? AND customer_id = ? AND id = ? AND deleted_at IS NULL AND status IN ('sent','accepted','rejected','revision_requested')`, [s.tenantId, s.customerId, c.params.id]); if (!pr) throw notFound('Proposal not found');
    const v = app.db.get('SELECT html, version_no FROM proposal_versions WHERE tenant_id = ? AND proposal_id = ? AND version_no = ?', [s.tenantId, pr.id, pr.current_version_no])!;
    const options = app.db.all('SELECT id, name, description, price FROM proposal_options WHERE tenant_id = ? AND proposal_id = ? ORDER BY price', [s.tenantId, pr.id]).map((o) => ({ ...o, scope: app.db.all('SELECT l.name, l.quantity, l.unit FROM proposal_option_zones oz JOIN estimate_zone_lines l ON l.tenant_id=oz.tenant_id AND l.id=oz.estimate_zone_line_id WHERE oz.tenant_id = ? AND oz.option_id = ?', [s.tenantId, o.id]) }));
    audit(app, actorOf(c.principal, c.ip), 'portal.proposal_viewed', 'proposals', pr.id); return { proposal: pr, version_no: v.version_no, html: v.html, options };
  });
  P('/proposals/:id/decision', (c, s) => app.db.tx(() => {
    const pr = app.db.get(`SELECT * FROM proposals WHERE tenant_id = ? AND customer_id = ? AND id = ? AND deleted_at IS NULL`, [s.tenantId, s.customerId, c.params.id]); if (!pr) throw notFound('Proposal not found'); if (pr.status !== 'sent') throw conflict(`Proposal is ${pr.status}`);
    const d = c.body?.decision; const map: Record<string, string> = { accept: 'accepted', reject: 'rejected', revise: 'revision_requested' }; if (!map[d]) throw bad('decision must be accept, reject or revise'); if (d === 'revise' && !c.body?.note) throw bad('Say what you would like revised');
    if (d === 'accept') { if (pr.valid_until && pr.valid_until < nowIso().slice(0, 10)) throw conflict('This proposal has expired'); if (!c.body?.option_id || !app.db.get('SELECT 1 FROM proposal_options WHERE tenant_id = ? AND proposal_id = ? AND id = ?', [s.tenantId, pr.id, c.body.option_id])) throw bad('Choose one of the proposal options to accept'); }
    app.db.run('UPDATE proposals SET status = ?, decided_by_portal_user = ?, decision_note = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [map[d], c.principal!.userId, `${c.body?.option_id ? 'option ' + c.body.option_id + ': ' : ''}${c.body?.note ?? ''}`, nowIso(), s.tenantId, pr.id]);
    audit(app, actorOf(c.principal, c.ip), `portal.proposal_${map[d]}`, 'proposals', pr.id, c.body?.note ?? ''); app.emit(s.tenantId, `proposals.${map[d]}`, { id: pr.id, number: pr.number, customer_id: pr.customer_id, estimate_id: pr.estimate_id });
    return { ok: true, proposal_status: map[d] };
  }), 'post');
  P('/contracts', (c, s) => ({ data: app.db.all(`SELECT id, number, status, start_date, end_date, renewal_date FROM contracts WHERE tenant_id = ? AND customer_id = ? AND deleted_at IS NULL AND status != 'draft'`, [s.tenantId, s.customerId]) }));
  P('/jobs', (c, s) => ({ data: app.db.all(`SELECT j.id, j.number, j.status, j.scheduled_start, j.scheduled_end, j.completed_at, p.name AS property FROM jobs j LEFT JOIN properties p ON p.tenant_id=j.tenant_id AND p.id=j.property_id WHERE j.tenant_id = ? AND j.customer_id = ? AND j.deleted_at IS NULL ORDER BY j.scheduled_start DESC`, [s.tenantId, s.customerId]) }));
  P('/jobs/:id', (c, s) => { const j = app.db.get('SELECT id, number, status, scheduled_start, scheduled_end, completed_at, property_id FROM jobs WHERE tenant_id = ? AND customer_id = ? AND id = ? AND deleted_at IS NULL', [s.tenantId, s.customerId, c.params.id]); if (!j) throw notFound('Job not found'); return { job: j, signoffs: app.db.all('SELECT signer_name, signed_at, notes FROM customer_signoffs WHERE tenant_id = ? AND job_id = ?', [s.tenantId, j.id]), photos: app.db.all(`SELECT e.id, e.caption, e.before_after, e.kind FROM evidence e WHERE e.tenant_id = ? AND e.job_id = ? AND e.approved_for_customer = 1`, [s.tenantId, j.id]) }; });
  P('/invoices', (c, s) => ({ data: app.db.all(`SELECT * FROM invoices WHERE tenant_id = ? AND customer_id = ? AND deleted_at IS NULL AND status NOT IN ('draft') ORDER BY issue_date DESC`, [s.tenantId, s.customerId]).map((i) => ({ id: i.id, number: i.number, status: i.status, issue_date: i.issue_date, due_date: i.due_date, total: i.total, currency: i.currency, ...invoiceBalance(app, s.tenantId, i) })) }));
  P('/invoices/:id', (c, s) => { const i = app.db.get(`SELECT * FROM invoices WHERE tenant_id = ? AND customer_id = ? AND id = ? AND deleted_at IS NULL AND status != 'draft'`, [s.tenantId, s.customerId, c.params.id]); if (!i) throw notFound('Invoice not found'); return { invoice: { id: i.id, number: i.number, status: i.status, total: i.total, subtotal: i.subtotal, tax: i.tax, tax_label: i.tax_label, currency: i.currency, due_date: i.due_date, ...invoiceBalance(app, s.tenantId, i) }, lines: app.db.all('SELECT description, quantity, unit_price, amount FROM invoice_lines WHERE tenant_id = ? AND invoice_id = ?', [s.tenantId, i.id]), payments: app.db.all('SELECT amount, method, received_on FROM payments WHERE tenant_id = ? AND invoice_id = ?', [s.tenantId, i.id]) }; });
  P('/documents', (c, s) => ({ data: app.db.all(`SELECT id, name, category, mime, size FROM documents WHERE tenant_id = ? AND customer_id = ? AND classification = 'customer_visible' AND approval_status = 'approved' AND scan_status IN ('clean','skipped') AND deleted_at IS NULL`, [s.tenantId, s.customerId]) }));
  P('/service-requests', (c, s) => ({ data: app.db.all('SELECT id, subject, status, priority, created_at FROM support_tickets WHERE tenant_id = ? AND customer_id = ? AND source = ? ORDER BY created_at DESC', [s.tenantId, s.customerId, 'portal']) }));
  P('/service-requests', (c, s) => { const subject = String(c.body?.subject ?? '').trim(); if (!subject || subject.length > 200) throw bad('subject is required (max 200 characters)'); const t = app.db.tx(() => createRow(app, actorOf(c.principal, c.ip), null, resource('support-tickets'), { customer_id: s.customerId, subject, body: c.body?.body ?? null, source: 'portal', priority: 'normal' })); return { status: 201, body: { data: { id: t.id, subject: t.subject, status: t.status } } }; }, 'post');
}
moduleRegistrars.push(registerPortal);
