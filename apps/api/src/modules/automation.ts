import type { App, Ctx, Principal } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { HttpError, bad, conflict, forbidden, notFound, nowIso, token, uuid, isUniqueViolation } from '../util.ts';
import { createRow, resource } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import { decrypt, encrypt, hmacHex } from '../crypto.ts';

// ---------------------------------------------------------------- workflow definitions
const STEP_TYPES = ['notify', 'create_alert', 'create_task', 'create_purchase_request', 'create_job', 'email', 'delay', 'approval', 'branch', 'request_review'];
const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in'];
interface Cond { field: string; op: string; value: unknown }
const getPath = (o: any, path: string) => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
export function evalConds(conds: Cond[], payload: Row): boolean {
  return conds.every((c) => { const v = getPath(payload, c.field); switch (c.op) { case 'eq': return v === c.value; case 'ne': return v !== c.value; case 'gt': return typeof v === 'number' && v > (c.value as number); case 'gte': return typeof v === 'number' && v >= (c.value as number); case 'lt': return typeof v === 'number' && v < (c.value as number); case 'lte': return typeof v === 'number' && v <= (c.value as number); case 'contains': return typeof v === 'string' && v.includes(String(c.value)); case 'in': return Array.isArray(c.value) && c.value.includes(v); default: return false; } });
}
function validateSteps(steps: unknown, nested = false): void {
  if (!Array.isArray(steps) || !steps.length || steps.length > 30) throw bad('steps must be a list of 1..30 steps');
  for (const st of steps as Row[]) {
    if (!st || !STEP_TYPES.includes(st.type)) throw bad(`Unknown step type "${st?.type}". Allowed: ${STEP_TYPES.join(', ')}`);
    if (nested && ['delay', 'approval'].includes(st.type)) throw bad('delay and approval steps are not allowed inside a branch');
    if (st.type === 'delay' && !(Number.isFinite(st.minutes) && st.minutes >= 0 && st.minutes <= 60 * 24 * 90)) throw bad('delay.minutes must be 0..129600');
    if (st.type === 'branch') { if (!Array.isArray(st.if)) throw bad('branch.if must be a list of conditions'); validateConds(st.if); validateSteps(st.then, true); if (st.else) validateSteps(st.else, true); }
    if (st.type === 'approval' && !st.role) throw bad('approval.role (role key) is required');
  }
}
function validateConds(c: unknown) { if (c === undefined || c === null) return; if (!Array.isArray(c)) throw bad('conditions must be a list'); for (const x of c as Cond[]) if (!x.field || !OPS.includes(x.op)) throw bad(`Bad condition (ops: ${OPS.join(', ')})`); }
const fill = (t: unknown, payload: Row): unknown => typeof t === 'string' ? t.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => { const v = getPath({ payload }, k) ?? getPath(payload, k); return v == null ? '' : String(v); }) : t;

export const TEMPLATES: Record<string, { name: string; trigger_type: string; conditions?: Cond[]; steps: Row[]; description: string }> = {
  estimate_approved_create_job: { name: 'When an estimate is approved, create a job', trigger_type: 'estimates.approved', steps: [{ type: 'create_job' }, { type: 'notify', role: 'operations_manager', title: 'Job created from approved estimate {{payload.number}}' }], description: 'Creates jobs for every property on the approved estimate.' },
  contract_expiring_notify: { name: 'Contract approaching expiration: notify manager', trigger_type: 'contracts.expiring', steps: [{ type: 'notify', role: 'sales_manager', title: 'Contract {{payload.number}} ends in {{payload.days_to_end}} days', body: 'Notice deadline: {{payload.notice_deadline}}' }], description: 'Fires from the daily scan when a contract is within 90 days of its end date.' },
  low_margin_alert: { name: 'Margin below threshold: create alert', trigger_type: 'estimates.calculated', conditions: [{ field: 'margin', op: 'lt', value: 0.25 }], steps: [{ type: 'create_alert', title: 'Estimate {{payload.id}} margin is below 25%', body: 'Review before sending.' }], description: 'Threshold is editable; 25% is only an example.' },
  job_completed_review: { name: 'Job completed: request customer review', trigger_type: 'jobs.completed', steps: [{ type: 'request_review' }, { type: 'email', subject: 'How did we do on job {{payload.number}}?', body: 'Thank you for your business.' }], description: 'E-mail is sent only through a connected provider; otherwise the step is recorded as not sent.' },
  low_stock_purchase_request: { name: 'Inventory below threshold: create purchase request', trigger_type: 'inventory.low_stock', steps: [{ type: 'create_purchase_request' }], description: 'Creates one purchase request per low-stock item per day (idempotent).' },
  invoice_overdue_followup: { name: 'Invoice overdue: create follow-up task', trigger_type: 'invoices.overdue', steps: [{ type: 'create_task', subject: 'Follow up on overdue invoice {{payload.number}}', due_in_days: 2 }], description: 'Creates a CRM task against the customer.' },
  rfp_extraction_review: { name: 'AI extraction finished: request human review', trigger_type: 'rfp.extracted', steps: [{ type: 'notify', role: 'estimator', title: 'RFP "{{payload.title}}" extracted - review required' }], description: 'Extracted requirements stay pending until a person reviews them.' },
};

// ---------------------------------------------------------------- execution engine
function notifyRole(app: App, tenantId: string, role: string | undefined, userId: string | undefined, title: string, body: string | undefined, kind = 'info') {
  const users = userId ? [userId] : app.db.all(`SELECT m.user_id FROM memberships m JOIN roles r ON r.tenant_id=m.tenant_id AND r.id=m.role_id WHERE m.tenant_id = ? AND m.status='active' AND r.key IN (?, 'owner')`, [tenantId, role ?? 'owner']).map((r) => r.user_id as string);
  for (const u of new Set(users)) app.db.run('INSERT INTO notifications (id,tenant_id,user_id,title,body,kind,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', [uuid(), tenantId, u, String(title).slice(0, 200), body ? String(body).slice(0, 2000) : null, kind, nowIso(), nowIso()]);
}
async function runSteps(app: App, ex: Row, wf: Row, steps: Row[], payload: Row, log: Row[], p: Principal, startIdx: number, nestedPrefix = ''): Promise<{ state: 'done' | 'delay' | 'approval'; at?: number; until?: string }> {
  for (let i = startIdx; i < steps.length; i++) {
    const st = steps[i]!; const id = `${nestedPrefix}${i}`; const t = st.type as string;
    const rec = (status: string, detail: unknown) => log.push({ step: id, type: t, status, detail, at: nowIso() });
    if (t === 'delay') { rec('waiting', `until ${new Date(Date.now() + st.minutes * 60000).toISOString()}`); return { state: 'delay', at: i + 1, until: new Date(Date.now() + st.minutes * 60000).toISOString() }; }
    if (t === 'approval') { const ap = createRow(app, actorOf(p), null, resource('approvals'), { entity_type: 'workflow', entity_id: ex.id, requested_by: p.userId ?? 'system', required_role_id: app.db.get('SELECT id FROM roles WHERE tenant_id = ? AND key = ?', [ex.tenant_id, st.role])?.id ?? null, note: wf.name }, { silent: true }); notifyRole(app, ex.tenant_id, st.role, undefined, `Approval needed: ${wf.name}`, `Workflow execution ${ex.id}`, 'approval'); rec('waiting_approval', ap.id); return { state: 'approval', at: i + 1 }; }
    if (t === 'branch') { const sub = evalConds(st.if, payload) ? st.then : st.else ?? []; rec('branch', evalConds(st.if, payload) ? 'then' : 'else'); await runSteps(app, ex, wf, sub, payload, log, p, 0, `${id}.`); continue; }
    if (t === 'notify') { notifyRole(app, ex.tenant_id, st.role, st.user_id, fill(st.title, payload) as string, fill(st.body, payload) as string | undefined); rec('ok', 'notification created'); }
    else if (t === 'create_alert') { notifyRole(app, ex.tenant_id, st.role ?? 'owner', undefined, fill(st.title, payload) as string, fill(st.body, payload) as string | undefined, 'alert'); rec('ok', 'alert created'); }
    else if (t === 'request_review') { notifyRole(app, ex.tenant_id, 'operations_manager', undefined, `Request customer review for ${payload.number ?? payload.id}`, 'Send the review request through an approved channel.', 'task'); rec('ok', 'review request task created'); }
    else if (t === 'email') { app.db.run('INSERT INTO integration_logs (id,tenant_id,integration_id,direction,event,ok,detail,created_at,updated_at) SELECT ?,?,i.id,?,?,?,?,?,? FROM integrations i WHERE i.tenant_id = ? AND i.provider = ?', [uuid(), ex.tenant_id, 'out', 'email.send', 0, 'not sent: no e-mail provider connected', nowIso(), nowIso(), ex.tenant_id, 'email']); rec('not_sent', 'No e-mail provider is connected, so nothing was sent. Connect one under Integrations.'); }
    else if (t === 'create_task') { const due = new Date(Date.now() + (Number(st.due_in_days) || 1) * 864e5).toISOString(); const r = await app.inject(p, 'POST', '/api/v1/activities', { customer_id: payload.customer_id ?? null, type: 'task', subject: fill(st.subject, payload), due_at: due }); rec('ok', r.body?.data?.id); }
    else if (t === 'create_purchase_request') { if (!payload.item_id) throw new Error('payload.item_id missing'); const key = `wf:${ex.id}`; const r = await app.inject(p, 'POST', '/api/v1/purchase-requests', { item_id: payload.item_id, quantity: payload.reorder_quantity ?? payload.threshold ?? 1, source: 'workflow', idempotency_key: key, requested_by: p.userId }); rec('ok', r.body?.data?.id); }
    else if (t === 'create_job') { const estId = payload.id; if (!estId) throw new Error('payload.id (estimate) missing'); const r = await app.inject(p, 'POST', `/api/v1/estimates/${estId}/create-job`, { allow_additional: false }); rec('ok', `${r.body?.data?.length ?? 0} job(s)`); }
  }
  return { state: 'done' };
}
export async function processQueue(app: App, tenantId?: string): Promise<{ executions: number; deliveries: number }> {
  let ne = 0, nd = 0; const now = nowIso();
  const exs = app.db.all(`SELECT * FROM workflow_executions WHERE status IN ('queued') AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ${tenantId ? 'AND tenant_id = ?' : ''} ORDER BY created_at LIMIT 100`, tenantId ? [now, tenantId] : [now]);
  for (const ex of exs) {
    const wf = app.db.get('SELECT * FROM workflows WHERE tenant_id = ? AND id = ?', [ex.tenant_id, ex.workflow_id]); if (!wf) continue;
    const st = JSON.parse(ex.log ?? '{}'); const payload = st.payload ?? {}; const log: Row[] = st.steps ?? []; const steps = JSON.parse(wf.steps);
    const p = wf.created_by ? app.principalOf(ex.tenant_id, wf.created_by) : null; ne++;
    app.db.run(`UPDATE workflow_executions SET status = 'running', started_at = COALESCE(started_at, ?), attempts = attempts + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`, [now, now, ex.tenant_id, ex.id]);
    let status = 'succeeded', error: string | null = null, next: string | null = null, cursor = st.cursor ?? 0;
    try {
      if (!p) throw new Error('The workflow owner no longer has access; re-enable the workflow as a current user');
      const r = await runSteps(app, ex, wf, steps, payload, log, p, cursor);
      if (r.state === 'delay') { status = 'queued'; next = r.until!; cursor = r.at!; } else if (r.state === 'approval') { status = 'waiting_approval'; cursor = r.at!; }
    } catch (e) {
      error = (e as Error).message.slice(0, 500); log.push({ step: cursor, status: 'error', detail: error, at: nowIso() });
      if (ex.attempts + 1 < 3) { status = 'queued'; next = new Date(Date.now() + 2 ** (ex.attempts + 1) * 60000).toISOString(); } else { status = 'failed'; notifyRole(app, ex.tenant_id, 'owner', undefined, `Workflow failed: ${wf.name}`, error, 'alert'); }
    }
    app.db.run('UPDATE workflow_executions SET status = ?, error = ?, next_attempt_at = ?, log = ?, finished_at = ?, updated_at = ? WHERE tenant_id = ? AND id = ?', [status, error, next, JSON.stringify({ payload, steps: log, cursor }), status === 'succeeded' || status === 'failed' ? nowIso() : null, nowIso(), ex.tenant_id, ex.id]);
  }
  // webhook deliveries
  const ds = app.db.all(`SELECT d.*, s.url, s.secret_enc FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.tenant_id=d.tenant_id AND s.id=d.subscription_id WHERE d.status IN ('pending','failed') AND s.enabled = 1 AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?) ${tenantId ? 'AND d.tenant_id = ?' : ''} LIMIT 100`, tenantId ? [now, tenantId] : [now]);
  for (const d of ds) { nd++; await deliver(app, d); }
  return { executions: ne, deliveries: nd };
}

// ---------------------------------------------------------------- webhooks
export function signPayload(secret: string, ts: number, body: string): string { return `t=${ts},v1=${hmacHex(secret, `${ts}.${body}`)}`; }
function urlAllowed(u: string): boolean {
  let x: URL; try { x = new URL(u); } catch { return false; }
  if (process.env.SITEBID_ALLOW_INSECURE_WEBHOOKS === '1') return x.protocol === 'http:' || x.protocol === 'https:';
  if (x.protocol !== 'https:') return false; const h = x.hostname.toLowerCase();
  return !(h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1|\[?fc|\[?fd|\[?fe80)/.test(h));
}
async function deliver(app: App, d: Row) {
  const secret = decrypt(d.secret_enc); const body = d.payload; const ts = Math.floor(Date.now() / 1000); let code: number | null = null, err: string | null = null;
  try {
    if (!urlAllowed(d.url)) throw new Error('URL blocked by outbound policy (https and public hosts only)');
    const r = await fetch(d.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SiteBid-Event': d.event_type, 'X-SiteBid-Delivery': d.event_id, 'X-SiteBid-Signature': signPayload(secret, ts, body) }, body, signal: AbortSignal.timeout(8000), redirect: 'error' });
    code = r.status; if (!r.ok) err = `HTTP ${r.status}`;
  } catch (e) { err = (e as Error).message.slice(0, 300); }
  const attempts = d.attempts + 1; const ok = !err; const status = ok ? 'delivered' : attempts >= 6 ? 'dead' : 'failed';
  app.db.run('UPDATE webhook_deliveries SET status = ?, attempts = ?, response_code = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE tenant_id = ? AND id = ?', [status, attempts, code, err, ok || status === 'dead' ? null : new Date(Date.now() + Math.min(3600, 30 * 2 ** attempts) * 1000).toISOString(), nowIso(), d.tenant_id, d.id]);
}

export function registerAutomation(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  app.guard('workflows', (op, data) => { if ('steps' in data) validateSteps(typeof data.steps === 'string' ? JSON.parse(data.steps) : data.steps); if ('conditions' in data && data.conditions) validateConds(typeof data.conditions === 'string' ? JSON.parse(data.conditions) : data.conditions); });
  app.guard('workflow-executions', () => { throw forbidden('Executions are created by triggers or manual runs'); });
  app.guard('webhook-subscriptions', (op, data) => { if (op === 'create') throw forbidden('Create webhook subscriptions with POST /webhook-subscriptions/register'); if ('secret_enc' in data) throw forbidden('Secrets are rotated through the rotate-secret action'); if (data.url && !urlAllowed(data.url)) throw bad('Webhook URL must be https and public'); });
  app.guard('webhook-deliveries', () => { throw forbidden('Deliveries are system-managed'); });
  app.guard('integrations', (op, data) => { if (data.status && data.status !== 'not_connected' && data.status !== 'sandbox') throw forbidden('Integration status is determined by verified credentials, not set by hand'); });

  // trigger → queue (inside the emitting transaction; executed later by processQueue)
  app.on((tenantId, type, payload, eventId) => {
    for (const wf of app.db.all('SELECT * FROM workflows WHERE tenant_id = ? AND enabled = 1 AND trigger_type = ?', [tenantId, type])) {
      const conds: Cond[] = wf.conditions ? JSON.parse(wf.conditions) : []; if (!evalConds(conds, payload)) continue;
      try { app.db.run(`INSERT INTO workflow_executions (id,tenant_id,workflow_id,status,idempotency_key,attempts,log,created_at,updated_at) VALUES (?,?,?,'queued',?,0,?,?,?)`, [uuid(), tenantId, wf.id, eventId, JSON.stringify({ payload, steps: [], cursor: 0 }), nowIso(), nowIso()]); } catch (e) { if (!isUniqueViolation(e)) throw e; }
    }
    for (const sub of app.db.all('SELECT * FROM webhook_subscriptions WHERE tenant_id = ? AND enabled = 1', [tenantId])) {
      const types = String(sub.event_types).split(',').map((x) => x.trim()); if (!types.includes('*') && !types.includes(type)) continue;
      const safe = { id: eventId, type, tenant_id: tenantId, created_at: nowIso(), data: payload };
      try { app.db.run(`INSERT INTO webhook_deliveries (id,tenant_id,subscription_id,event_type,event_id,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,?,'pending',0,?,?)`, [uuid(), tenantId, sub.id, type, eventId, JSON.stringify(safe), nowIso(), nowIso()]); } catch (e) { if (!isUniqueViolation(e)) throw e; }
    }
    if (process.env.SITEBID_AUTO_WORKERS === '1') setImmediate(() => { void processQueue(app, tenantId).catch((e) => console.error('[worker]', e)); });
  });

  app.get('/api/v1/workflow-templates', 'tenant', () => ({ data: Object.entries(TEMPLATES).map(([key, t]) => ({ key, ...t })) }), { perm: 'workflows:read' });
  app.post('/api/v1/workflows/from-template', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'workflows:write'); const t = TEMPLATES[String(c.body?.key)]; if (!t) throw notFound('Unknown template'); const row = createRow(app, A(c), p, resource('workflows'), { name: t.name, trigger_type: t.trigger_type, conditions: t.conditions ?? [], steps: t.steps, template_key: c.body.key, enabled: c.body?.enabled === false ? 0 : 1 }); return { status: 201, body: { data: row } }; }));
  app.post('/api/v1/workflows/:id/run', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'workflows:run'); const wf = app.db.get('SELECT * FROM workflows WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!wf) throw notFound('Workflow not found');
    const key = String(c.body?.idempotency_key ?? `manual:${uuid()}`); const exists = app.db.get('SELECT id FROM workflow_executions WHERE tenant_id = ? AND workflow_id = ? AND idempotency_key = ?', [p.tenantId, wf.id, key]); if (exists) return { status: 200, body: { execution_id: exists.id, duplicate: true } };
    const id = uuid(); app.db.run(`INSERT INTO workflow_executions (id,tenant_id,workflow_id,status,idempotency_key,attempts,log,created_at,updated_at) VALUES (?,?,?,'queued',?,0,?,?,?)`, [id, p.tenantId, wf.id, key, JSON.stringify({ payload: c.body?.payload ?? {}, steps: [], cursor: 0, manual_by: p.userId }), nowIso(), nowIso()]);
    audit(app, A(c), 'workflow.manual_run', 'workflows', wf.id); return { status: 201, body: { execution_id: id } };
  }));
  const decideExec = (c: Ctx, d: 'approved' | 'rejected') => app.db.tx(() => {
    const p = need(c, 'workflows:run'); const ex = app.db.get('SELECT * FROM workflow_executions WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!ex) throw notFound('Execution not found'); if (ex.status !== 'waiting_approval') throw conflict(`Execution is ${ex.status}`);
    const ap = app.db.get(`SELECT * FROM approvals WHERE tenant_id = ? AND entity_type = 'workflow' AND entity_id = ? AND status = 'pending'`, [p.tenantId, ex.id]); if (!ap) throw conflict('No pending approval');
    if (ap.required_role_id && ap.required_role_id !== p.roleId && p.roleKey !== 'owner') throw forbidden('This approval requires a different role');
    app.db.run('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, version = version + 1 WHERE tenant_id = ? AND id = ?', [d, p.userId, nowIso(), p.tenantId, ap.id]);
    app.db.run('UPDATE workflow_executions SET status = ?, updated_at = ?, finished_at = ? WHERE tenant_id = ? AND id = ?', [d === 'approved' ? 'queued' : 'skipped', nowIso(), d === 'approved' ? null : nowIso(), p.tenantId, ex.id]); audit(app, A(c), `workflow.${d}`, 'workflow-executions', ex.id); return { ok: true };
  });
  app.post('/api/v1/workflow-executions/:id/approve', 'tenant', (c) => decideExec(c, 'approved')); app.post('/api/v1/workflow-executions/:id/reject', 'tenant', (c) => decideExec(c, 'rejected'));
  app.post('/api/v1/workflow-executions/:id/retry', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'workflows:run'); const ex = app.db.get('SELECT * FROM workflow_executions WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!ex) throw notFound('Execution not found'); if (ex.status !== 'failed') throw conflict(`Execution is ${ex.status}`); app.db.run(`UPDATE workflow_executions SET status = 'queued', attempts = 0, error = NULL, next_attempt_at = NULL, finished_at = NULL, updated_at = ? WHERE tenant_id = ? AND id = ?`, [nowIso(), p.tenantId, ex.id]); return { ok: true }; }));

  // ---- scheduled scans + queue pump
  app.post('/api/v1/system/tick', 'tenant', async (c) => {
    const p = need(c, 'workflows:run'); const t = p.tenantId; const today = nowIso().slice(0, 10); const counts = { expiring: 0, low_stock: 0, overdue: 0 };
    app.db.tx(() => {
      for (const k of app.db.all(`SELECT * FROM contracts WHERE tenant_id = ? AND deleted_at IS NULL AND status IN ('active','renewal_pending') AND end_date IS NOT NULL`, [t])) { const days = Math.ceil((Date.parse(k.end_date) - Date.now()) / 864e5); if (days <= 90) { const nd = new Date(Date.parse(k.end_date) - (k.notice_days ?? 0) * 864e5).toISOString().slice(0, 10); app.emit(t, 'contracts.expiring', { id: k.id, number: k.number, customer_id: k.customer_id, days_to_end: days, notice_deadline: nd }, `contracts.expiring:${k.id}:${k.end_date}`); counts.expiring++; } }
      for (const it of app.db.all(`SELECT i.*, COALESCE((SELECT SUM(quantity) FROM stock_levels s WHERE s.tenant_id=i.tenant_id AND s.item_id=i.id),0) AS onhand FROM inventory_items i WHERE i.tenant_id = ? AND i.deleted_at IS NULL AND i.reorder_threshold > 0`, [t])) if (it.onhand < it.reorder_threshold) { app.emit(t, 'inventory.low_stock', { item_id: it.id, sku: it.sku, name: it.name, on_hand: it.onhand, threshold: it.reorder_threshold, reorder_quantity: it.reorder_threshold * 2 - it.onhand }, `inventory.low_stock:${it.id}:${today}`); counts.low_stock++; }
      for (const i of app.db.all(`SELECT * FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND status IN ('sent','partial','overdue') AND due_date < ?`, [t, today])) { if (i.status !== 'overdue') app.db.run(`UPDATE invoices SET status='overdue', version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`, [nowIso(), t, i.id]); app.emit(t, 'invoices.overdue', { id: i.id, number: i.number, customer_id: i.customer_id }, `invoices.overdue:${i.id}:${i.due_date}`); counts.overdue++; }
    });
    const r = await processQueue(app, t); return { scanned: counts, processed: r };
  });

  // ---- webhook subscription API
  app.post('/api/v1/webhook-subscriptions/register', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'webhook-subscriptions:write'); const url = String(c.body?.url ?? ''); if (!urlAllowed(url)) throw bad('Webhook URL must be https and a public host'); const types = Array.isArray(c.body?.event_types) ? c.body.event_types.join(',') : String(c.body?.event_types ?? '*');
    const secret = 'whsec_' + token(24); const row = createRow(app, A(c), null, resource('webhook-subscriptions'), { url, event_types: types, secret_enc: encrypt(secret) }, { silent: true }); return { status: 201, body: { data: { id: row.id, url, event_types: types }, secret, note: 'Store this secret now; it is not shown again. Verify the X-SiteBid-Signature header (t=timestamp,v1=HMAC-SHA256 of "timestamp.body").' } };
  }));
  app.post('/api/v1/webhook-subscriptions/:id/rotate-secret', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'webhook-subscriptions:write'); const s = app.db.get('SELECT id FROM webhook_subscriptions WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!s) throw notFound('Subscription not found'); const secret = 'whsec_' + token(24); app.db.run('UPDATE webhook_subscriptions SET secret_enc = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [encrypt(secret), nowIso(), p.tenantId, s.id]); audit(app, A(c), 'webhook.secret_rotated', 'webhook-subscriptions', s.id); return { secret }; }));
  app.post('/api/v1/webhook-deliveries/:id/retry', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'webhook-subscriptions:write'); const d = app.db.get('SELECT * FROM webhook_deliveries WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!d) throw notFound('Delivery not found'); if (!['failed', 'dead'].includes(d.status)) throw conflict(`Delivery is ${d.status}`); app.db.run(`UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = NULL, attempts = 0, updated_at = ? WHERE tenant_id = ? AND id = ?`, [nowIso(), p.tenantId, d.id]); return { ok: true }; }));

  // ---- integrations: honest status. Nothing is "connected" without verified credentials.
  const PROVIDERS = [
    { provider: 'email', kind: 'email', adapter: 'SandboxEmail', needs: ['SMTP_URL or provider API key'], note: 'Sandbox only: messages are recorded, never sent.' },
    { provider: 'sms', kind: 'sms', adapter: 'none', needs: ['provider account + sender registration'], note: 'No adapter implemented.' },
    { provider: 'stripe', kind: 'payments', adapter: 'none', needs: ['STRIPE_SECRET_KEY', 'webhook signing secret', 'legal business setup'], note: 'Not implemented. Payments are recorded manually; no money moves.' },
    { provider: 'quickbooks', kind: 'accounting', adapter: 'none', needs: ['OAuth app credentials'], note: 'Not implemented. Use CSV exports.' },
    { provider: 'xero', kind: 'accounting', adapter: 'none', needs: ['OAuth app credentials'], note: 'Not implemented. Use CSV exports.' },
    { provider: 'google_maps', kind: 'maps', adapter: 'interface only', needs: ['API key + billing'], note: 'No route/ETA data is produced without a configured provider.' },
    { provider: 'satellite_imagery', kind: 'measurement', adapter: 'interface only', needs: ['licensed imagery provider'], note: 'Not functional; measurements are manual or from calibrated plans.' },
    { provider: 'esignature', kind: 'esignature', adapter: 'interface only', needs: ['provider account, identity + legal config'], note: 'Not connected; accepted-in-portal is NOT a legally verified e-signature.' },
    { provider: 'webhooks', kind: 'webhooks', adapter: 'implemented', needs: [], note: 'Signed outbound webhooks with retry and dead-letter.' },
  ];
  app.get('/api/v1/integrations/providers', 'tenant', (c) => { const p = c.principal!; const rows = new Map(app.db.all('SELECT provider, status, last_checked_at FROM integrations WHERE tenant_id = ?', [p.tenantId]).map((r) => [r.provider, r])); return { data: PROVIDERS.map((x) => ({ ...x, status: x.provider === 'webhooks' ? 'connected' : (rows.get(x.provider)?.status ?? 'not_connected'), docs_verified: false })), notice: 'Provider terms, pricing and regional availability have NOT been re-verified in this build; verify against official documentation before activating any provider.' }; }, { perm: 'integrations:read' });
  app.post('/api/v1/integrations/email/test-send', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'admin:integrations'); let i = app.db.get('SELECT * FROM integrations WHERE tenant_id = ? AND provider = ?', [p.tenantId, 'email']); if (!i) i = createRow(app, A(c), null, resource('integrations'), { provider: 'email', kind: 'email', status: 'sandbox' }, { silent: true }); createRow(app, A(c), null, resource('integration-logs'), { integration_id: i.id, direction: 'out', event: 'email.send', ok: 0, detail: `sandbox: not sent to ${String(c.body?.to ?? '').slice(0, 100)}` }, { silent: true }); return { delivered: false, mode: 'sandbox', message: 'Nothing was sent. No e-mail provider is connected; this call only recorded a log entry.' }; }));
}
moduleRegistrars.push(registerAutomation);
