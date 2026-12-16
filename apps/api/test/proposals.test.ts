import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';
import { internalAmounts } from '../src/modules/proposals.ts';
import { scanCustomerText } from '../src/privacy.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>; let est: any; let calc: any; let prop: any;
const pdfText = (buf: Buffer) => { const f = join(mkdtempSync(join(tmpdir(), 'pdf-')), 'p.pdf'); writeFileSync(f, buf); return execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }); };
before(async () => {
  h = await startHarness(); A = await registerTenant(h, 'Prop Co', 'p@propco.test'); S = await seedCommercial(A);
  const z3 = await S.zone(S.p1, 'Dumpster pad', 'Dumpster pad', 600, { condition: 'Heavy', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  const z4 = await S.zone(S.p1, 'Walkways', 'Sidewalk cleaning', 8000, { condition: 'Light', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  ({ est } = await makeEstimate(A, S, 'E-P1', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1, option: 'Basic' }, { zone: z4, option: 'Standard' }, { zone: S.z2, option: 'Premium' }, { zone: z3, option: 'Premium' }] }], { rate_version_id: S.rv.id }));
  calc = await ok(A.post(`/api/v1/estimates/${est.id}/calculate`));
  prop = await ok(A.post(`/api/v1/estimates/${est.id}/proposals`, { number: 'PR-1', valid_until: '2027-03-01', terms: 'Net 30 days. Work scheduled within 3 weeks of acceptance.', inclusions: ['Water and equipment supplied by us'], exclusions: ['Graffiti removal'], assumptions: ['Water spigot available on site'] }));
});
after(async () => { await h.close(); });

test('options differ in real scope (cumulative zones) and price strictly increases with scope', async () => {
  const opts = prop.options as { name: string; price: number }[]; assert.deepEqual(opts.map((o) => o.name), ['Basic', 'Standard', 'Premium']);
  assert.ok(opts[0]!.price < opts[1]!.price && opts[1]!.price < opts[2]!.price);
  const counts = opts.map((o) => h.db.get('SELECT COUNT(*) n FROM proposal_option_zones z JOIN proposal_options o ON o.id = z.option_id WHERE o.proposal_id = ? AND o.name = ?', [prop.data.id, o.name])!.n);
  assert.deepEqual(counts, [1, 2, 4]);
  // premium (all zones) equals the estimate's own target-margin price when the selected scenario is target
  assert.equal(opts[2]!.price, calc.result.scenarios.target.finalBid);
});
test('PDF is valid, contains the options, and contains NO internal cost, margin, overhead or supplier information', async () => {
  const r = await A.get(`/api/v1/proposals/${prop.data.id}/pdf`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/pdf'); assert.equal(r.buf!.subarray(0, 5).toString(), '%PDF-');
  const text = pdfText(r.buf!); assert.match(text, /Proposal PR-1/); assert.match(text, /Basic/); assert.match(text, /Premium/); assert.match(text, /Main lot/);
  assert.deepEqual(scanCustomerText(text, { amountsMinor: internalAmounts(h.db.get('SELECT * FROM estimate_versions WHERE estimate_id = ?', [est.id])!) }), []);
  for (const w of ['overhead', 'margin', 'wage', 'labor cost', 'contingency', 'supplier', 'profit', 'markup']) assert.ok(!text.toLowerCase().includes(w), `PDF leaked "${w}"`);
  const html = (await A.get(`/api/v1/proposals/${prop.data.id}/html`)); assert.ok(!/margin|overhead|wage/i.test(html.buf!.toString().replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, '')));
});
test('privacy scan blocks user-entered text that reveals internal terms or exact internal figures', async () => {
  const bad1 = await A.post(`/api/v1/proposals/${prop.data.id}/versions`, { terms: 'Our labor cost is low and margin is 40%.' }); assert.equal(bad1.status, 422); assert.equal(bad1.json.error.code, 'PRIVACY_SCAN_FAILED'); assert.ok(bad1.json.error.details.findings.length >= 2);
  const total = calc.result.cost.totalCost / 100; const leak = await A.post(`/api/v1/proposals/${prop.data.id}/versions`, { assumptions: [`Budget basis ${total.toLocaleString('en-US', { minimumFractionDigits: 2 })} applies`] });
  assert.equal(leak.status, 422); assert.ok(leak.json.error.details.findings.some((f: any) => f.rule === 'internal_figure'));
  assert.equal(h.db.get('SELECT current_version_no n FROM proposals WHERE id = ?', [prop.data.id])!.n, 1, 'blocked drafts leave no version behind');
  const good = await A.post(`/api/v1/proposals/${prop.data.id}/versions`, { terms: 'Net 45 days.' }); assert.equal(good.status, 201); assert.equal(good.json.version_no, 2);
  assert.throws(() => h.db.run('UPDATE proposal_versions SET html = ? WHERE proposal_id = ?', ['x', prop.data.id]), /immutable|append-only/i);
  assert.equal((await A.post('/api/v1/privacy/scan', { text: 'We pay wages of 28/hr' })).json.findings.length, 1);
});
test('workflow: draft -> review -> four-eyes approval -> sent; cannot skip steps', async () => {
  assert.equal((await A.post(`/api/v1/proposals/${prop.data.id}/send`)).status, 409);
  assert.equal((await A.patch(`/api/v1/proposals/${prop.data.id}`, { version: h.db.get('SELECT version v FROM proposals WHERE id = ?', [prop.data.id])!.v, status: 'accepted' })).status, 403);
  assert.equal((await A.post(`/api/v1/proposals/${prop.data.id}/submit-review`)).status, 200);
  assert.equal((await A.post(`/api/v1/proposals/${prop.data.id}/approve`)).status, 200); // sole member: four-eyes waived
  const sent = await A.post(`/api/v1/proposals/${prop.data.id}/send`); assert.equal(sent.status, 200); assert.equal(sent.json.delivery, 'portal_only');
  assert.equal(h.db.get('SELECT status FROM proposals WHERE id = ?', [prop.data.id])!.status, 'sent');
});
