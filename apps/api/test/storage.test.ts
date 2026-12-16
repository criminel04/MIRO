import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localStorageAdapter, s3StorageAdapter, sigV4Authorization, checkKey } from '../src/storage.ts';

const T1 = '11111111-1111-4111-8111-111111111111', T2 = '22222222-2222-4222-8222-222222222222', D1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; const K1 = `${T1}/${D1}.pdf`;

test('SigV4 signer reproduces the published AWS test-suite vector (get-vanilla)', () => {
  const auth = sigV4Authorization({ method: 'GET', path: '/', headers: { host: 'example.amazonaws.com', 'x-amz-date': '20150830T123600Z' }, payloadHash: createHash('sha256').update('').digest('hex'), region: 'us-east-1', service: 'service', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', amzDate: '20150830T123600Z' });
  assert.equal(auth, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
});

test('storage keys are bound to the tenant: foreign prefixes, traversal and odd names are refused by every adapter', async () => {
  assert.throws(() => checkKey(T2, K1), /does not belong/); assert.throws(() => checkKey(T1, `${T1}/../../etc/passwd`), /does not belong/); assert.throws(() => checkKey(T1, `${T1}/${D1}.pdf/../x`), /does not belong/);
  const root = mkdtempSync(join(tmpdir(), 'sbst-')); const L = localStorageAdapter(root); await L.put(T1, K1, Buffer.from('hello'));
  assert.equal((await L.get(T1, K1))!.toString(), 'hello'); assert.equal(await L.exists(T1, K1), true); await assert.rejects(L.get(T2, K1), /does not belong/); await assert.rejects(L.put(T2, K1, Buffer.from('x')), /does not belong/);
  assert.equal(await L.get(T1, `${T1}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf`), null); await L.delete(T1, K1); assert.equal(await L.exists(T1, K1), false);
});

test('S3 adapter against a LOCAL FAKE S3 (not a live service): signed PUT/GET/HEAD/DELETE, payload hash checked, tenant binding, SSE header, errors surfaced', async () => {
  const store = new Map<string, Buffer>(); const seen: any[] = [];
  const srv = createServer((req, res) => { const chunks: Buffer[] = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
    const body = Buffer.concat(chunks); const auth = String(req.headers.authorization ?? ''); const path = req.url!; seen.push({ method: req.method, path, auth, sse: req.headers['x-amz-server-side-encryption'], hash: req.headers['x-amz-content-sha256'] });
    if (!/^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date(;x-amz-server-side-encryption)?, Signature=[0-9a-f]{64}$/.test(auth)) { res.statusCode = 403; return res.end(); }
    if (req.headers['x-amz-content-sha256'] !== createHash('sha256').update(body).digest('hex')) { res.statusCode = 400; return res.end(); }
    if (path.includes('/boom/')) { res.statusCode = 500; return res.end(); }
    if (req.method === 'PUT') { store.set(path, body); res.statusCode = 200; return res.end(); } const o = store.get(path);
    if (req.method === 'DELETE') { store.delete(path); res.statusCode = 204; return res.end(); } if (!o) { res.statusCode = 404; return res.end(); } res.statusCode = 200; res.end(req.method === 'HEAD' ? undefined : o); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); const port = (srv.address() as any).port;
  try {
    const S = s3StorageAdapter({ endpoint: `http://127.0.0.1:${port}`, bucket: 'sitebid', region: 'eu-west-1', accessKeyId: 'AKIDTEST', secretAccessKey: 'not-a-real-secret', pathStyle: true, sse: 'AES256', timeoutMs: 3000 });
    await S.put(T1, K1, Buffer.from('payload-bytes')); assert.equal(seen[0].path, `/sitebid/${K1}`); assert.equal(seen[0].sse, 'AES256'); assert.equal((await S.get(T1, K1))!.toString(), 'payload-bytes'); assert.equal(await S.exists(T1, K1), true);
    await assert.rejects(S.get(T2, K1), /does not belong/); assert.equal(seen.length, 3, 'a foreign tenant never reaches the network');
    await S.delete(T1, K1); assert.equal(await S.get(T1, K1), null); assert.equal(await S.exists(T1, K1), false);
    const bad = s3StorageAdapter({ endpoint: `http://127.0.0.1:${port}`, bucket: 'boom', region: 'eu-west-1', accessKeyId: 'AKIDTEST', secretAccessKey: 'x', pathStyle: true, sse: null, timeoutMs: 3000 }); await assert.rejects(bad.put(T1, K1, Buffer.from('x')), /HTTP 500/);
    assert.equal(S.describe().verified_against_live_service, false);
  } finally { await new Promise((r) => srv.close(r)); }
});
