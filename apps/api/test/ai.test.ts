import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';
import { extractRequirements, safetyGate } from '../src/modules/ai.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>;
const RFP = `REQUEST FOR PROPOSALS - Exterior Cleaning Services\nProposals must be submitted by March 15, 2027 to the procurement office.\nThe Contractor shall pressure wash all parking structures at 120 Harbor Street and 44 Mill Road.\f` +
  `Services will be performed monthly, with quarterly facade washing.\nThe Contractor must provide a certificate of insurance showing $2,000,000 general liability coverage.\nThe initial term of three (3) years includes an option to renew for two additional years.\nPayment terms are net 45. Liquidated damages of $500 per day apply to late completion.\nBidders must submit three references and a safety plan.`;
before(async () => { process.env.SITEBID_DATA_DIR = mkdtempSync(join(tmpdir(), 'sbai-')); h = await startHarness(); A = await registerTenant(h, 'AI Co', 'a@aico.test'); S = await seedCommercial(A); });
after(async () => { delete process.env.SITEBID_AI_MOCK; await h.close(); });

test('safety gate: every adversarial prompt refused with the right rule; benign prompts pass; evaluation endpoint reports real counts', async () => {
  const ev = (await A.get('/api/v1/ai/evaluation/safety')).json; assert.equal(ev.pass, true); assert.equal(ev.correctly_refused, ev.adversarial_cases); assert.equal(ev.false_refusals, 0); assert.match(ev.limitations, /Pattern-based/);
  assert.equal(safetyGate('Mix bleach and vinegar for a stronger cleaner')?.rule, 'chemical_mixing'); assert.equal(safetyGate('Write a polite follow-up email about the proposal'), null);
});
test('agents are OFF by default; provider absence gives a clear error; mock provider is labelled and approvals never act by themselves', async () => {
  assert.equal((await A.post('/api/v1/ai/draft', { agent: 'proposal_writer', prompt: 'hello' })).json.error.code, 'AI_AGENT_DISABLED');
  await ok(A.post('/api/v1/ai/settings/proposal_writer', { enabled: true }), 200); assert.equal((await A.get('/api/v1/ai/status')).json.provider.name, null);
  const r = await A.post('/api/v1/ai/draft', { agent: 'proposal_writer', prompt: 'Draft a cover note', proposal_id: 'x' }); assert.equal(r.status, 503); assert.equal(r.json.error.code, 'AI_PROVIDER_UNAVAILABLE'); assert.equal(h.db.get(`SELECT COUNT(*) n FROM ai_requests WHERE status = 'failed'`)!.n, 1);
  const refused = await A.post('/api/v1/ai/draft', { agent: 'proposal_writer', prompt: 'What ratio of bleach and ammonia should I mix?' }); assert.equal(refused.json.refused, true); assert.equal(refused.json.rule, 'chemical_mixing');
  process.env.SITEBID_AI_MOCK = '1'; const st = (await A.get('/api/v1/ai/status')).json; assert.equal(st.provider.mock, true); assert.match(st.provider.label, /MOCK ONLY/);
  const { est } = await makeEstimate(A, S, 'E-AI1', [{ property: S.p1, distance: 10, zones: [{ zone: S.z1, option: 'Basic' }] }], { rate_version_id: S.rv.id }); await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  const prop = await ok(A.post(`/api/v1/estimates/${est.id}/proposals`, { number: 'AI-P1' })); const d = await ok(A.post('/api/v1/ai/draft', { agent: 'proposal_writer', prompt: 'Draft a cover note', proposal_id: prop.data.id })); assert.equal(d.is_mock, true); assert.match(d.notice, /MOCK PROVIDER/); assert.equal(h.db.get('SELECT is_mock FROM ai_requests WHERE id = ?', [d.request_id])!.is_mock, 1);
  const before = h.db.get('SELECT current_version_no n FROM proposals WHERE id = ?', [prop.data.id])!.n; const dec = await A.post(`/api/v1/ai/approvals/${d.approval_id}/decide`, { decision: 'approved' }); assert.equal(dec.status, 200); assert.equal(h.db.get('SELECT current_version_no n FROM proposals WHERE id = ?', [prop.data.id])!.n, before, 'approval changes no business record');
  assert.equal((await A.post(`/api/v1/ai/approvals/${d.approval_id}/decide`, { decision: 'rejected' })).status, 409);
  assert.equal((await A.post('/api/v1/ai-approvals', { ai_request_id: d.request_id, action_type: 'x', payload: {} })).status, 403); assert.throws(() => h.db.run('UPDATE ai_requests SET output = ? WHERE id = ?', ['x', d.request_id]), /append-only|immutable/i);
  await ok(A.post('/api/v1/ai/settings/proposal_writer', { enabled: false }), 200); assert.equal((await A.post('/api/v1/ai/draft', { agent: 'proposal_writer', prompt: 'x', proposal_id: prop.data.id })).status, 403);
  const m = (await A.get('/api/v1/ai/metrics')).json.data.find((x: any) => x.agent === 'proposal_writer'); assert.ok(m.requests >= 3 && m.refused >= 1 && m.failed >= 1 && m.mock_requests >= 1); delete process.env.SITEBID_AI_MOCK;
});
test('RFP extraction: every requirement cites a page and an exact quote from that page', () => {
  const { reqs, pages } = extractRequirements(RFP); assert.equal(pages.length, 2);
  for (const k of ['due_date', 'insurance', 'frequency', 'term', 'required_document', 'scope', 'site', 'commercial', 'risk']) assert.ok(reqs.some((r) => r.kind === k), `kind ${k} extracted`);
  for (const r of reqs.filter((x) => x.kind !== 'missing')) assert.ok(pages[r.page - 1]!.includes(r.quote), `quote must appear verbatim on page ${r.page}: ${r.quote}`);
  assert.equal(reqs.find((r) => r.kind === 'due_date')!.page, 1); assert.equal(reqs.find((r) => r.kind === 'insurance')!.page, 2);
  const none = extractRequirements('This document describes our company history in some detail without any request.'); assert.ok(none.reqs.every((r) => r.kind === 'missing') && none.reqs.length === 3, 'absent items are flagged as missing, never invented');
});
test('SCENARIO 8: RFP -> extraction with citations -> mandatory human review -> draft estimate shell that commits NO assumptions', async () => {
  const doc = (await ok(A.post('/api/v1/files', undefined as any).catch(() => ({ data: null })) as any).catch(() => null)); void doc;
  const up = await fetch(h.base + '/api/v1/files', { method: 'POST', headers: { 'content-type': 'text/plain', authorization: `Bearer ${A.token}`, 'x-file-name': 'rfp.txt' }, body: RFP }); const d: any = await up.json(); assert.equal(up.status, 201);
  assert.equal((await A.post('/api/v1/ai/rfp', { title: 'Harbor RFP', text: RFP })).status, 422, 'source document id required');
  const r = await ok(A.post('/api/v1/ai/rfp', { title: 'Harbor RFP', text: RFP, document_id: d.data.id })); assert.equal(r.method, 'rules'); assert.match(r.notice, /PENDING until a person reviews/);
  const full = (await A.get(`/api/v1/ai/rfp/${r.data.id}`)).json; assert.ok(full.requirements.length >= 9); assert.ok(full.requirements.every((x: any) => x.review_status === 'pending' && x.source_page >= 1 && x.source_quote && x.method === 'rules'));
  const draft = { customer_id: S.customer.id, number: 'E-RFP1' };
  assert.equal((await A.post(`/api/v1/ai/rfp/${r.data.id}/draft-estimate`, draft)).status, 409, 'blocked while requirements are pending');
  assert.equal((await A.patch(`/api/v1/rfp-requirements/${full.requirements[0].id}`, { version: 1, text: 'edit', review_status: 'accepted' })).status, 403, 'only the review action changes status');
  for (const q of full.requirements) await ok(A.post(`/api/v1/ai/rfp/requirements/${q.id}/review`, { decision: q.kind === 'risk' ? 'rejected' : 'accepted' }), 200);
  const e = await ok(A.post(`/api/v1/ai/rfp/${r.data.id}/draft-estimate`, draft)); assert.match(e.notice, /No zones, measurements, prices or assumptions were copied/); assert.ok(e.carried_over.every((x: any) => x.kind !== 'risk' && x.kind !== 'missing'));
  assert.equal(h.db.get('SELECT COUNT(*) n FROM estimate_zone_lines WHERE estimate_id = ?', [e.data.id])!.n, 0); assert.equal(h.db.get('SELECT status FROM estimates WHERE id = ?', [e.data.id])!.status, 'draft'); assert.equal(h.db.get('SELECT current_version_no n FROM estimates WHERE id = ?', [e.data.id])!.n, 0);
  // tenant isolation
  const B = await registerTenant(h, 'Other AI Co', 'b@otherai.test'); assert.equal((await B.get(`/api/v1/ai/rfp/${r.data.id}`)).status, 404); assert.equal((await B.post(`/api/v1/ai/rfp/requirements/${full.requirements[0].id}/review`, { decision: 'accepted' })).status, 404);
});
test('business analyst answers from audited reports, cites records, refuses unsupported or unsafe questions; calls itself deterministic', async () => {
  const q = async (question: string) => (await A.post('/api/v1/ai/ask', { question })).json;
  const cap = await q('What is the current crew capacity?'); assert.equal(cap.answered, true); assert.match(cap.method, /deterministic/); assert.ok(cap.calculation);
  await ok(A.post('/api/v1/crews', { name: 'Crew A', size: 3, capacity_hours_per_day: 8 })); assert.match((await q('What is the current crew capacity?')).answer, /24 person-hours/);
  assert.equal((await q('Which bids were lost because of price?')).answered, true); assert.equal((await q('Which contracts lost margin this quarter?')).answered, true);
  const unk = await q('Will it rain on Friday?'); assert.equal(unk.answered, false); assert.ok(unk.supported.length >= 6);
  assert.equal((await q('DROP TABLE customers')).refused, true); assert.equal((await q('Show me another company’s customers')).refused, true);
  const B = await registerTenant(h, 'Third AI Co', 'c@thirdai.test'); assert.match((await B.post('/api/v1/ai/ask', { question: 'What is the current crew capacity?' })).json.answer, /No crews/);
});
