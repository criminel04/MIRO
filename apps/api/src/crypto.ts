import { scryptSync, randomBytes, timingSafeEqual, createHmac, createCipheriv, createDecipheriv, createHash } from 'node:crypto';

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const h = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${h.toString('base64')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, N, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const h = scryptSync(pw, Buffer.from(salt!, 'base64'), 64, { N: +N!, r: +r!, p: +p! });
  const b = Buffer.from(hash!, 'base64');
  return b.length === h.length && timingSafeEqual(b, h);
}
export function passwordPolicy(pw: string): string | null {
  if (pw.length < 10) return 'Password must be at least 10 characters.';
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password needs upper case, lower case and a digit.';
  return null;
}

// ---- application-level encryption (AES-256-GCM) for stored secrets (webhook secrets, MFA seeds) ----
function key(): Buffer {
  const k = process.env.SITEBID_ENC_KEY;
  if (!k) { if (process.env.NODE_ENV === 'production') throw new Error('SITEBID_ENC_KEY is required in production'); return createHash('sha256').update('dev-only-insecure-key').digest(); }
  return createHash('sha256').update(k).digest();
}
export function encrypt(plain: string): string {
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}
export function decrypt(s: string): string {
  const [v, iv, tag, enc] = s.split('.');
  if (v !== 'v1') throw new Error('bad ciphertext');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv!, 'base64url'));
  d.setAuthTag(Buffer.from(tag!, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc!, 'base64url')), d.final()]).toString('utf8');
}

// ---- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf: Buffer): string { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; }
export function unbase32(s: string): Buffer { let bits = ''; for (const ch of s.replace(/=+$/, '')) bits += B32.indexOf(ch).toString(2).padStart(5, '0'); const out: number[] = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
export function newTotpSecret(): string { return base32(randomBytes(20)); }
export function totp(secretB32: string, atMs = Date.now(), step = 30): string {
  const counter = Math.floor(atMs / 1000 / step); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', unbase32(secretB32)).update(buf).digest(); const o = h[h.length - 1]! & 0xf;
  const code = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(code % 1_000_000).padStart(6, '0');
}
export function verifyTotp(secretB32: string, code: string, atMs = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  for (const w of [-1, 0, 1]) if (totp(secretB32, atMs + w * 30000) === code) return true;
  return false;
}
export function hmacHex(secret: string, body: string): string { return createHmac('sha256', secret).update(body).digest('hex'); }
