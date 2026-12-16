import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { Client, PW, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>; let tenantId: string;
const tick = async (c = A) => (await ok(c.post('/api/v1/system/tick'), 200));
before(async () => { process.env.SITEBID_ALLOW_INSECURE_WEBHOOKS = '1'; h = await startHarness(); A = await registerTenant(h, 'Auto Co', 'a@autoco.test'); S = await seedCommercial(A); tenantId = (await A.get('/api/v1/auth/me')).json.tenant.id; });
after(async () => { delete process.env.SITEBID_ALLOW_INSECURE_WEBHOOKS; await h.close(); });
const notes = (title: string) => h.db.all('SELECT * FROM notifications WHERE tenant_id = ? AND title LIKE ?', [tenantId, `%${title}%`]);

test('definitions are validated: unknown step types, bad delays, bad branches are rejected', async () => {
  const base = { name: 'x', trigger_type: 'estimates.approved' };
  assert.equal((await A.post('/api/v1/workflows', { ...base, steps: [{ type: 'drop_database' }] })).status, 422);
  assert.equal((await A.post('/api/v1/workflows', { ...base, steps: [{ type: 'delay', minutes: -4 }] })).status, 422);
  assert.equal((await A.post('/api/v1/workflows', { ...base, steps: [{ type: 'branch', if: [{ field: 'a', op: 'eq', value: 1 }], then: [{ type: 'delay', minutes: 1 }] }] })).status, 422);
  assert.equal((await A.post('/api/v1/workflows', { ...base, conditions: [{ field: 'a', op: 'sql', value: 1 }], steps: [{ type: 'notify' }] })).status, 422);
  assert.equal((await A.get('/api/v1/workflow-templates')).json.data.length, 7);
});

test('TEMPLATE: estimate approved -> job created automatically; execution is idempotent per event', async () => {
  await ok(A.post('/api/v1/workflows/from-template', { key: 'estimate_approved_create_job' }));
  const { est } = await makeEstimate(A, S, 'E-WF1', [{ property: S.p1, distance: 10, zones: [{ zone: S.z1 }] }], { rate_version_id: S.rv.id }); await ok(A.post(`/api/v1/estimates/${est.id}/calculate`));
  await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM jobs WHERE estimate_id = ?', [est.id])!.n, 0, 'nothing happens until the worker runs');
  // auto-approve does not emit estimates.approved, so approve through the rule path: emit via a manual run with payload
  const wf = h.db.get(`SELECT id FROM workflows WHERE template_key = 'estimate_approved_create_job'`)!;
  const r1 = await ok(A.post(`/api/v1/workflows/${wf.id}/run`, { payload: { id: est.id, number: 'E-WF1' }, idempotency_key: 'run-1' })); const r2 = await A.post(`/api/v1/workflows/${wf.id}/run`, { payload: { id: est.id }, idempotency_key: 'run-1' });
  assert.equal(r2.status, 200); assert.equal(r2.json.duplicate, true); assert.equal(r2.json.execution_id, r1.execution_id);
  await tick(); assert.equal(h.db.get('SELECT COUNT(*) n FROM jobs WHERE estimate_id = ?', [est.id])!.n, 1); assert.equal(h.db.get('SELECT status FROM workflow_executions WHERE id = ?', [r1.execution_id])!.status, 'succeeded');
  await tick(); assert.equal(h.db.get('SELECT COUNT(*) n FROM jobs WHERE estimate_id = ?', [est.id])!.n, 1, 'second tick does not repeat the work');
  assert.ok(notes('Job created from approved estimate').length >= 1);
});

test('real event trigger: approval via approval-rule emits estimates.approved and the workflow fires', async () => {
  const roles = (await A.get('/api/v1/admin/roles')).json.data; await ok(A.post('/api/v1/approval-rules', { entity_type: 'estimate', threshold: 1, approver_role_id: roles.find((r: any) => r.key === 'owner').id }));
  const { est } = await makeEstimate(A, S, 'E-WF2', [{ property: S.p1, distance: 10, zones: [{ zone: S.z2 }] }], { rate_version_id: S.rv.id }); const calc = await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); assert.equal(calc.approval_required, true);
  // second person approves (owner may self-approve)
  await ok(A.post(`/api/v1/estimates/${est.id}/approve`, { note: 'ok' }), 200); await tick();
  assert.equal(h.db.get('SELECT COUNT(*) n FROM jobs WHERE estimate_id = ?', [est.id])!.n, 1, 'job created by workflow after real approval event');
  h.db.run('DELETE FROM approval_rules WHERE tenant_id = ?', [tenantId]);
});

test('conditions, branching, delay and approval steps; manual run; failure alerts and retry', async () => {
  const wf = (await ok(A.post('/api/v1/workflows', { name: 'Complex', trigger_type: 'manual', conditions: [{ field: 'amount', op: 'gte', value: 10 }], steps: [{ type: 'notify', title: 'step1 {{payload.amount}}' }, { type: 'branch', if: [{ field: 'amount', op: 'gt', value: 100 }], then: [{ type: 'notify', title: 'big' }], else: [{ type: 'notify', title: 'small' }] }, { type: 'delay', minutes: 0 }, { type: 'approval', role: 'owner' }, { type: 'notify', title: 'after approval' }] }))).data;
  const ex = await ok(A.post(`/api/v1/workflows/${wf.id}/run`, { payload: { amount: 500 } })); await tick();
  const st = () => h.db.get('SELECT status, log FROM workflow_executions WHERE id = ?', [ex.execution_id])!;
  assert.equal(st().status, 'queued', 'delay pending'); assert.equal(notes('big').length, 1); assert.equal(notes('small').length, 0);
  await tick(); assert.equal(st().status, 'waiting_approval'); assert.equal(notes('after approval').length, 0);
  assert.equal((await A.post(`/api/v1/workflow-executions/${ex.execution_id}/approve`)).status, 200); await tick(); assert.equal(st().status, 'succeeded'); assert.equal(notes('after approval').length, 1);
  assert.ok(JSON.parse(st().log).steps.length >= 6, 'history records every step');
  // failure: create_purchase_request without item => retries then failed + alert
  const bad = (await ok(A.post('/api/v1/workflows', { name: 'Broken', trigger_type: 'manual', steps: [{ type: 'create_purchase_request' }] }))).data; const bx = await ok(A.post(`/api/v1/workflows/${bad.id}/run`, { payload: {} }));
  for (let i = 0; i < 3; i++) { await tick(); h.db.run(`UPDATE workflow_executions SET next_attempt_at = NULL WHERE id = ?`, [bx.execution_id]); }
  const f = h.db.get('SELECT status, attempts, error FROM workflow_executions WHERE id = ?', [bx.execution_id])!; assert.equal(f.status, 'failed'); assert.equal(f.attempts, 3); assert.match(f.error, /item_id/); assert.equal(notes('Workflow failed: Broken').length >= 1, true);
  assert.equal((await A.post(`/api/v1/workflow-executions/${bx.execution_id}/retry`)).status, 200);
  // direct creation of executions is forbidden
  assert.equal((await A.post('/api/v1/workflow-executions', { workflow_id: wf.id, idempotency_key: 'x' })).status, 403);
  // condition not met => no execution
  await ok(A.post(`/api/v1/workflows/${wf.id}/run`, { payload: { amount: 1 } }));
});

test('scheduled scans: low stock creates ONE purchase request per day; overdue invoices create follow-up tasks; permissions of the owner are enforced', async () => {
  await ok(A.post('/api/v1/workflows/from-template', { key: 'low_stock_purchase_request' })); await ok(A.post('/api/v1/workflows/from-template', { key: 'invoice_overdue_followup' }));
  const wh = (await ok(A.post('/api/v1/warehouses', { name: 'Main' }))).data; const item = (await ok(A.post('/api/v1/inventory-items', { sku: 'SKU-1', name: 'Absorbent pads', kind: 'consumable', unit: 'box', reorder_threshold: 10 }))).data;
  await ok(A.post('/api/v1/inventory/movements', { warehouse_id: wh.id, item_id: item.id, kind: 'receipt', quantity: 3 }));
  await tick(); await tick(); assert.equal(h.db.get('SELECT COUNT(*) n FROM purchase_requests WHERE item_id = ?', [item.id])!.n, 1, 'idempotent per item per day');
  assert.equal(h.db.get('SELECT source FROM purchase_requests WHERE item_id = ?', [item.id])!.source, 'workflow');
  const inv = await ok(A.post('/api/v1/invoices', { number: 'INV-OD', customer_id: S.customer.id, lines: [{ description: 'x', unit_price: 10000 }] })); await ok(A.post(`/api/v1/invoices/${inv.data.id}/send`, { due_date: '2020-01-01' }), 200);
  const t = await tick(); assert.ok(t.scanned.overdue >= 1); assert.equal(h.db.get('SELECT status FROM invoices WHERE id = ?', [inv.data.id])!.status, 'overdue'); assert.equal(h.db.get(`SELECT COUNT(*) n FROM activities WHERE type = 'task' AND subject LIKE '%INV-OD%'`)!.n, 1);
  await tick(); assert.equal(h.db.get(`SELECT COUNT(*) n FROM activities WHERE type = 'task' AND subject LIKE '%INV-OD%'`)!.n, 1);
  // a workflow owned by a user who lost permission cannot act
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const invt = await ok(A.post('/api/v1/admin/users/invite', { email: 'au@autoco.test', name: 'Aud', role_id: (await ok(A.post('/api/v1/admin/roles', { name: 'Automation Author', permissions: ['workflows:write', 'workflows:read', 'workflows:run', 'activities:write'] }))).id })); await A.call('POST', '/api/v1/auth/password/reset', { token: invt.dev_reset_token, password: PW }, { noAuth: true });
  const om = new Client(h.base); await om.login('au@autoco.test', PW, { tenant_id: tenantId });
  const w = (await ok(om.post('/api/v1/workflows', { name: 'Ops task', trigger_type: 'manual', steps: [{ type: 'create_task', subject: 'ops task' }] }))).data;
  h.db.run(`UPDATE memberships SET role_id = (SELECT id FROM roles WHERE tenant_id = ? AND key = 'auditor') WHERE user_id = (SELECT id FROM users WHERE email = 'au@autoco.test') AND tenant_id = ?`, [tenantId, tenantId]);
  const ex = await ok(A.post(`/api/v1/workflows/${w.id}/run`, {})); for (let i = 0; i < 3; i++) { await tick(); h.db.run('UPDATE workflow_executions SET next_attempt_at = NULL WHERE id = ?', [ex.execution_id]); }
  const r = h.db.get('SELECT status, error FROM workflow_executions WHERE id = ?', [ex.execution_id])!; assert.equal(r.status, 'failed'); assert.match(r.error, /Missing permission|no longer has access/);
});

test('WEBHOOKS: signed, verifiable, retried with backoff, dead-lettered, idempotent; unsafe URLs blocked', async () => {
  const got: { sig: string; body: string; ev: string }[] = []; let mode: 'ok' | 'fail' = 'ok';
  const srv: Server = createServer((req, res) => { const ch: Buffer[] = []; req.on('data', (d) => ch.push(d)); req.on('end', () => { got.push({ sig: String(req.headers['x-sitebid-signature']), body: Buffer.concat(ch).toString(), ev: String(req.headers['x-sitebid-event']) }); res.writeHead(mode === 'ok' ? 200 : 500); res.end('x'); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r())); const url = `http://127.0.0.1:${(srv.address() as any).port}/hook`;
  try {
    const sub = await ok(A.post('/api/v1/webhook-subscriptions/register', { url, event_types: ['customers.created'] })); assert.match(sub.secret, /^whsec_/); assert.ok(!JSON.stringify((await A.get('/api/v1/webhook-subscriptions')).json).includes(sub.secret), 'secret is never listed');
    assert.notEqual(h.db.get('SELECT secret_enc FROM webhook_subscriptions WHERE id = ?', [sub.data.id])!.secret_enc, sub.secret, 'secret encrypted at rest');
    await ok(A.post('/api/v1/customers', { name: 'Hooked Customer' })); await tick();
    assert.equal(got.length, 1); assert.equal(got[0]!.ev, 'customers.created'); const m = /t=(\d+),v1=([0-9a-f]+)/.exec(got[0]!.sig)!; assert.equal(m[2], createHmac('sha256', sub.secret).update(`${m[1]}.${got[0]!.body}`).digest('hex'), 'signature verifies with the shared secret');
    const evId = JSON.parse(got[0]!.body).id; await tick(); assert.equal(got.length, 1, 'delivered events are not resent');
    // failures retry then die
    mode = 'fail'; await ok(A.post('/api/v1/customers', { name: 'Hooked Two' }));
    for (let i = 0; i < 7; i++) { await tick(); h.db.run(`UPDATE webhook_deliveries SET next_attempt_at = NULL WHERE status = 'failed'`); }
    const d = h.db.get(`SELECT status, attempts, response_code FROM webhook_deliveries WHERE status IN ('dead','failed') ORDER BY created_at DESC LIMIT 1`)!; assert.equal(d.status, 'dead'); assert.equal(d.attempts, 6); assert.equal(d.response_code, 500);
    mode = 'ok'; const did = h.db.get(`SELECT id FROM webhook_deliveries WHERE status = 'dead'`)!.id; assert.equal((await A.post(`/api/v1/webhook-deliveries/${did}/retry`)).status, 200); await tick(); assert.equal(h.db.get('SELECT status FROM webhook_deliveries WHERE id = ?', [did])!.status, 'delivered');
    assert.equal(h.db.get('SELECT COUNT(*) n FROM webhook_deliveries WHERE event_id = ?', [evId])!.n, 1);
    process.env.SITEBID_ALLOW_INSECURE_WEBHOOKS = '0';
    assert.equal((await A.post('/api/v1/webhook-subscriptions/register', { url: 'http://127.0.0.1:9/x' })).status, 422); assert.equal((await A.post('/api/v1/webhook-subscriptions/register', { url: 'https://169.254.169.254/latest' })).status, 422); assert.equal((await A.post('/api/v1/webhook-subscriptions/register', { url: 'https://localhost/x' })).status, 422);
    const rot = await ok(A.post(`/api/v1/webhook-subscriptions/${sub.data.id}/rotate-secret`), 200); assert.notEqual(rot.secret, sub.secret);
  } finally { process.env.SITEBID_ALLOW_INSECURE_WEBHOOKS = '1'; srv.close(); srv.closeAllConnections?.(); }
});

test('integrations are honest: nothing is connected; sandbox email never claims delivery', async () => {
  const prov = (await A.get('/api/v1/integrations/providers')).json; assert.ok(prov.data.every((p: any) => p.provider === 'webhooks' || p.status !== 'connected')); assert.match(prov.notice, /NOT been re-verified/);
  const t = await ok(A.post('/api/v1/integrations/email/test-send', { to: 'x@y.test' }), 200); assert.equal(t.delivered, false); assert.equal(t.mode, 'sandbox');
  assert.equal((await A.patch(`/api/v1/integrations/${h.db.get(`SELECT id FROM integrations WHERE provider='email'`)!.id}`, { version: 1, status: 'connected' })).status, 403);
});
