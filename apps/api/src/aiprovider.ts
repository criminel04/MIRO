// SITEBID PRO 3.1 — LLM provider layer. Credentials come from the server environment only and are never returned to any client.
// Speaks the OpenAI-compatible chat-completions protocol. A provider counts as LIVE-VERIFIED only after a real health-check call succeeded;
// until then the platform reports it as "configured, not verified". The mock provider is never presented as a language model.
import type { Db } from './db.ts';
import { nowIso } from './util.ts';

export type Agent = string;
export interface LlmRequest { agent: Agent; system: string; prompt: string; maxOutputTokens?: number; }
export interface LlmResult { text: string; model: string; inputTokens: number; outputTokens: number; costMicros: number; costKnown: boolean; usageReported: boolean; attempts: number; mock: boolean; provider: string; }
export interface LlmProvider { name: string; mock: boolean; complete(r: LlmRequest): Promise<LlmResult>; }
export class ProviderError extends Error { retryable: boolean; status: number | null; attempts: number; constructor(msg: string, retryable: boolean, status: number | null, attempts: number) { super(msg); this.retryable = retryable; this.status = status; this.attempts = attempts; } }

export interface ProviderConfig { name: string; baseUrl: string; model: string; key: string; timeoutMs: number; retries: number; maxOutputTokens: number; priceInPerMtok: number | null; priceOutPerMtok: number | null; }
const num = (v: string | undefined, d: number | null) => { if (v === undefined || v === '') return d; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; };

/** Validates the operator-configured base URL: https only, no embedded credentials; plain http is allowed solely for loopback and only with an explicit opt-in. */
export function validateBaseUrl(raw: string): URL {
  let u: URL; try { u = new URL(raw); } catch { throw new Error('SITEBID_AI_BASE_URL is not a valid URL'); }
  if (u.username || u.password) throw new Error('SITEBID_AI_BASE_URL must not contain credentials');
  const loop = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && loop && process.env.SITEBID_AI_ALLOW_INSECURE_LOCAL === '1') return u;
  throw new Error('SITEBID_AI_BASE_URL must use https (http is accepted only for loopback with SITEBID_AI_ALLOW_INSECURE_LOCAL=1)');
}
export function providerConfig(): ProviderConfig | null {
  const key = process.env.SITEBID_AI_API_KEY, base = process.env.SITEBID_AI_BASE_URL, model = process.env.SITEBID_AI_MODEL; if (!key || !base || !model) return null;
  const u = validateBaseUrl(base);
  return { name: process.env.SITEBID_AI_PROVIDER ?? 'openai-compatible', baseUrl: u.toString().replace(/\/$/, ''), model, key, timeoutMs: Math.min(120000, num(process.env.SITEBID_AI_TIMEOUT_MS, 30000)!), retries: Math.min(5, num(process.env.SITEBID_AI_MAX_RETRIES, 2)!), maxOutputTokens: Math.min(8000, num(process.env.SITEBID_AI_MAX_OUTPUT_TOKENS, 800)!), priceInPerMtok: num(process.env.SITEBID_AI_PRICE_IN_USD_PER_MTOK, null), priceOutPerMtok: num(process.env.SITEBID_AI_PRICE_OUT_USD_PER_MTOK, null) };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function openAiCompatible(cfg: ProviderConfig, backoffMs = 250): LlmProvider {
  return { name: cfg.name, mock: false, async complete(r) {
    const body = JSON.stringify({ model: cfg.model, messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.prompt }], temperature: 0.2, max_tokens: Math.min(r.maxOutputTokens ?? cfg.maxOutputTokens, cfg.maxOutputTokens) });
    let lastErr: ProviderError | null = null;
    for (let attempt = 1; attempt <= cfg.retries + 1; attempt++) {
      try {
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` }, body, signal: AbortSignal.timeout(cfg.timeoutMs), redirect: 'error' });
        if (res.status === 429 || res.status >= 500) { const ra = Number(res.headers.get('retry-after')); lastErr = new ProviderError(`provider HTTP ${res.status}`, true, res.status, attempt); if (attempt <= cfg.retries) { await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 5000) : backoffMs * 2 ** (attempt - 1)); continue; } throw lastErr; }
        if (!res.ok) throw new ProviderError(`provider HTTP ${res.status}`, false, res.status, attempt);
        let j: any; try { j = await res.json(); } catch { throw new ProviderError('provider returned a response that is not JSON', false, res.status, attempt); }
        const text = j?.choices?.[0]?.message?.content; if (typeof text !== 'string') throw new ProviderError('provider response has no choices[0].message.content', false, res.status, attempt);
        const rep = typeof j?.usage?.prompt_tokens === 'number' && typeof j?.usage?.completion_tokens === 'number';
        const inTok = rep ? j.usage.prompt_tokens : Math.ceil((r.system.length + r.prompt.length) / 4), outTok = rep ? j.usage.completion_tokens : Math.ceil(text.length / 4);
        const known = cfg.priceInPerMtok !== null && cfg.priceOutPerMtok !== null; // USD per million tokens == micro-USD per token
        return { text, model: typeof j.model === 'string' ? j.model : cfg.model, inputTokens: inTok, outputTokens: outTok, costMicros: known ? Math.round(inTok * cfg.priceInPerMtok! + outTok * cfg.priceOutPerMtok!) : 0, costKnown: known, usageReported: rep, attempts: attempt, mock: false, provider: cfg.name };
      } catch (e) {
        if (e instanceof ProviderError) throw e;
        const name = (e as Error).name; lastErr = new ProviderError(name === 'TimeoutError' || name === 'AbortError' ? `provider timed out after ${cfg.timeoutMs} ms` : `provider unreachable: ${(e as Error).message.slice(0, 120)}`, true, null, attempt);
        if (attempt <= cfg.retries) { await sleep(backoffMs * 2 ** (attempt - 1)); continue; } throw lastErr;
      }
    }
    throw lastErr ?? new ProviderError('provider failed', true, null, cfg.retries + 1);
  } };
}
export const mockProvider: LlmProvider = { name: 'mock', mock: true, async complete(r) { return { text: `[MOCK PROVIDER - not a language model] ${r.prompt.slice(0, 600)}`, model: 'mock-1', inputTokens: Math.ceil(r.prompt.length / 4), outputTokens: Math.ceil(r.prompt.length / 4), costMicros: 0, costKnown: false, usageReported: false, attempts: 1, mock: true, provider: 'mock' }; } };
export function currentProvider(): LlmProvider | null { const cfg = providerConfig(); if (cfg) return openAiCompatible(cfg, num(process.env.SITEBID_AI_BACKOFF_MS, 250)!); return process.env.SITEBID_AI_MOCK === '1' ? mockProvider : null; }

export interface Health { ok: boolean; at: string; latency_ms: number; model: string | null; provider: string; error: string | null; attempts: number }
/** A real round trip to the configured provider. Only a successful call makes the provider "live-verified". Never invoked for the mock. */
export async function runHealthCheck(db: Db): Promise<Health> {
  const cfg = providerConfig(); const t0 = Date.now(); let h: Health;
  if (!cfg) h = { ok: false, at: nowIso(), latency_ms: 0, model: null, provider: 'none', error: 'No provider configured (SITEBID_AI_API_KEY, SITEBID_AI_BASE_URL and SITEBID_AI_MODEL are all required)', attempts: 0 };
  else try { const r = await openAiCompatible({ ...cfg, retries: 0 }).complete({ agent: 'health', system: 'Reply with the single word OK.', prompt: 'ping', maxOutputTokens: 8 }); h = { ok: true, at: nowIso(), latency_ms: Date.now() - t0, model: r.model, provider: cfg.name, error: null, attempts: r.attempts }; }
  catch (e) { h = { ok: false, at: nowIso(), latency_ms: Date.now() - t0, model: cfg.model, provider: cfg.name, error: (e as Error).message.slice(0, 200), attempts: (e as ProviderError).attempts ?? 1 }; }
  db.run(`INSERT INTO platform_settings (key,value,updated_at,updated_by) VALUES ('ai_provider_health',?,?,'system') ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [JSON.stringify(h), h.at]); return h;
}
export function lastHealth(db: Db): Health | null { const r = db.get(`SELECT value FROM platform_settings WHERE key = 'ai_provider_health'`); try { return r ? JSON.parse(r.value) : null; } catch { return null; } }
/** live_verified only if the last health check succeeded AND it was for the provider/model currently configured. */
export function providerState(db: Db) {
  let cfg: ProviderConfig | null = null; let cfgError: string | null = null; try { cfg = providerConfig(); } catch (e) { cfgError = (e as Error).message; }
  const h = lastHealth(db); const verified = !!cfg && !!h?.ok && h.provider === cfg.name && h.model !== null;
  const mock = !cfg && process.env.SITEBID_AI_MOCK === '1';
  const label = cfgError ? `Provider configuration invalid: ${cfgError}` : cfg ? (verified ? 'LIVE - verified by a successful provider health check' : 'CONFIGURED - not yet verified (run the provider health check)') : mock ? 'MOCK ONLY - no language model is connected' : 'UNAVAILABLE - no AI provider configured. Rule-based extraction and audited reports still work.';
  return { configured: !!cfg, live_verified: verified, mock, label, config_error: cfgError, provider: cfg?.name ?? (mock ? 'mock' : null), model: cfg?.model ?? null, endpoint_host: cfg ? new URL(cfg.baseUrl).host : null, key_present: !!process.env.SITEBID_AI_API_KEY, timeout_ms: cfg?.timeoutMs ?? null, max_retries: cfg?.retries ?? null, pricing_configured: !!cfg && cfg.priceInPerMtok !== null && cfg.priceOutPerMtok !== null, last_health_check: h };
}
