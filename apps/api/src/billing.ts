/**
 * Subscription billing core: provider-neutral events, idempotent processing, lifecycle. NO live payment provider is implemented.
 * The only adapter is a SANDBOX provider whose events are marked is_sandbox=1 and are excluded from every revenue metric.
 * A live adapter must implement BillingProvider, be verified against the provider's current documentation, and pass test payments,
 * refunds and cancellations before `live` can be reported (see docs/BILLING.md).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { App } from './core.ts';
import { audit } from './audit.ts';
import { isUniqueViolation, nowIso, uuid } from './util.ts';

export type BillingEventType = 'subscription.created' | 'subscription.updated' | 'subscription.canceled' | 'invoice.paid' | 'invoice.payment_failed' | 'refund.created';
export interface BillingEvent {
  id: string; type: BillingEventType; tenant_id: string;
  plan_key?: string; interval?: 'month' | 'year'; status?: string; provider_subscription_id?: string; provider_payment_id?: string;
  amount_minor?: number; currency?: string; period_start?: string; period_end?: string; failure_reason?: string; refund_minor?: number; trial_ends_at?: string; cancel_at_period_end?: boolean;
}
export interface BillingProvider {
  name: string; sandbox: boolean; configured(): boolean;
  /** Verify the signature of an inbound webhook and return the neutral event. Must throw on any doubt. */
  parseWebhook(headers: Record<string, string | string[] | undefined>, raw: Buffer): BillingEvent;
}

export const SANDBOX_SECRET_ENV = 'SITEBID_BILLING_SANDBOX_SECRET';
export const signSandbox = (secret: string, body: string) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

export const sandboxProvider: BillingProvider = {
  name: 'sandbox', sandbox: true,
  configured: () => !!process.env[SANDBOX_SECRET_ENV],
  parseWebhook(headers, raw) {
    const secret = process.env[SANDBOX_SECRET_ENV]; if (!secret) throw new Error('sandbox billing secret is not configured');
    const got = String(headers['x-sandbox-signature'] ?? ''); const exp = signSandbox(secret, raw.toString('utf8'));
    if (got.length !== exp.length || !timingSafeEqual(Buffer.from(got), Buffer.from(exp))) throw new Error('bad signature');
    const e = JSON.parse(raw.toString('utf8')) as BillingEvent; if (!e?.id || !e.type || !e.tenant_id) throw new Error('malformed event'); return e;
  },
};
export const PROVIDERS: Record<string, BillingProvider> = { sandbox: sandboxProvider };

/** What the owner can see about provider readiness. Only providers with real adapters can ever be `live`. */
export function providerStatus() {
  return [
    { name: 'sandbox', kind: 'sandbox', status: sandboxProvider.configured() ? 'configured (SANDBOX - no real money)' : `not configured (set ${SANDBOX_SECRET_ENV})`, live: false },
    { name: 'stripe', kind: 'live', status: 'NOT IMPLEMENTED', live: false, note: 'See docs/BILLING.md: availability depends on the operator\'s country of business.' },
    { name: 'paddle / lemon squeezy / other merchant-of-record', kind: 'live', status: 'NOT IMPLEMENTED', live: false },
    { name: 'manual invoicing', kind: 'manual', status: 'available: owner can assign plans without a payment provider (not counted as revenue)', live: false },
  ];
}
export const liveBillingConnected = () => false;

type Result = { status: 'processed' | 'duplicate' | 'ignored' | 'failed'; reason?: string };

/** Stores the event first (UNIQUE provider+event_id) and then applies it in one transaction. Replays are no-ops. */
export function processBillingEvent(app: App, provider: BillingProvider, ev: BillingEvent, rawPayload: string): Result {
  const evId = uuid(), now = nowIso(); const sb = provider.sandbox ? 1 : 0;
  try { app.db.run('INSERT INTO billing_events (id,provider,event_id,type,tenant_id,payload,status,is_sandbox,received_at) VALUES (?,?,?,?,?,?,?,?,?)', [evId, provider.name, ev.id, ev.type, ev.tenant_id, rawPayload.slice(0, 20000), 'received', sb, now]); }
  catch (e) { if (isUniqueViolation(e)) return { status: 'duplicate' }; throw e; }
  const finish = (status: 'processed' | 'ignored' | 'failed', error?: string) => { app.db.run('UPDATE billing_events SET status = ?, error = ?, processed_at = ? WHERE id = ?', [status, error ?? null, nowIso(), evId]); return { status, reason: error } as Result; };
  const tenant = app.db.get('SELECT id, status, plan_key FROM tenants WHERE id = ?', [ev.tenant_id]);
  if (!tenant) return finish('ignored', 'unknown tenant');
  try {
    return app.db.tx(() => {
      const actor = { tenantId: tenant.id as string, userId: null, kind: 'system' as const };
      const sub = ev.provider_subscription_id ? app.db.get('SELECT * FROM subscriptions WHERE provider = ? AND provider_subscription_id = ?', [provider.name, ev.provider_subscription_id]) : undefined;
      switch (ev.type) {
        case 'subscription.created': case 'subscription.updated': {
          if (!ev.provider_subscription_id) return finish('failed', 'provider_subscription_id required');
          if (ev.plan_key && !app.db.get('SELECT 1 FROM subscription_plans WHERE key = ?', [ev.plan_key])) return finish('failed', 'unknown plan');
          const status = ev.status && ['trialing', 'active', 'past_due', 'canceled', 'incomplete', 'paused'].includes(ev.status) ? ev.status : 'active';
          if (sub) app.db.run('UPDATE subscriptions SET plan_key = COALESCE(?, plan_key), status = ?, billing_interval = COALESCE(?, billing_interval), current_period_start = COALESCE(?, current_period_start), current_period_end = COALESCE(?, current_period_end), trial_ends_at = COALESCE(?, trial_ends_at), cancel_at_period_end = ?, updated_at = ? WHERE id = ?',
            [ev.plan_key ?? null, status, ev.interval ?? null, ev.period_start ?? null, ev.period_end ?? null, ev.trial_ends_at ?? null, ev.cancel_at_period_end ? 1 : 0, nowIso(), sub.id]);
          else { if (!ev.plan_key) return finish('failed', 'plan_key required for a new subscription'); app.db.run('INSERT INTO subscriptions (id,tenant_id,plan_key,status,billing_interval,provider,provider_subscription_id,current_period_start,current_period_end,trial_ends_at,cancel_at_period_end,is_sandbox,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [uuid(), tenant.id, ev.plan_key, status, ev.interval ?? 'month', provider.name, ev.provider_subscription_id, ev.period_start ?? null, ev.period_end ?? null, ev.trial_ends_at ?? null, ev.cancel_at_period_end ? 1 : 0, provider.sandbox ? 1 : 0, nowIso(), nowIso()]); }
          if (ev.plan_key && ['active', 'trialing'].includes(status)) app.db.run(`UPDATE tenants SET plan_key = ?, status = CASE WHEN status = 'trial' AND ? = 'active' THEN 'active' ELSE status END, updated_at = ? WHERE id = ?`, [ev.plan_key, status, nowIso(), tenant.id]);
          audit(app, actor, 'billing.subscription_' + (sub ? 'updated' : 'created'), 'subscriptions', ev.provider_subscription_id, `${provider.name}${provider.sandbox ? ' (sandbox)' : ''} ${status} ${ev.plan_key ?? ''}`);
          return finish('processed');
        }
        case 'invoice.paid': case 'invoice.payment_failed': {
          if (!sub) return finish('failed', 'subscription not found for this provider');
          if (!ev.provider_payment_id || !Number.isSafeInteger(ev.amount_minor) || (ev.amount_minor as number) < 0 || !/^[A-Z]{3}$/.test(ev.currency ?? '')) return finish('failed', 'provider_payment_id, amount_minor and currency are required');
          const paid = ev.type === 'invoice.paid'; let receipt: string | null = null;
          if (paid) { const n = (app.db.get(`SELECT COUNT(*) AS n FROM platform_payments WHERE status IN ('succeeded','refunded')`)!.n as number) + 1; receipt = `R-${new Date().getUTCFullYear()}-${String(n).padStart(6, '0')}`; }
          try { app.db.run('INSERT INTO platform_payments (id,tenant_id,subscription_id,provider,provider_payment_id,amount_minor,currency,status,failure_reason,receipt_number,is_sandbox,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [uuid(), tenant.id, sub.id, provider.name, ev.provider_payment_id, ev.amount_minor, ev.currency, paid ? 'succeeded' : 'failed', paid ? null : (ev.failure_reason ?? 'unspecified').slice(0, 200), receipt, provider.sandbox ? 1 : 0, nowIso()]); }
          catch (e) { if (isUniqueViolation(e)) return finish('ignored', 'payment already recorded'); throw e; }
          if (paid) app.db.run(`UPDATE subscriptions SET status = 'active', current_period_start = COALESCE(?, current_period_start), current_period_end = COALESCE(?, current_period_end), updated_at = ? WHERE id = ?`, [ev.period_start ?? null, ev.period_end ?? null, nowIso(), sub.id]);
          else app.db.run(`UPDATE subscriptions SET status = 'past_due', updated_at = ? WHERE id = ? AND status <> 'canceled'`, [nowIso(), sub.id]);
          audit(app, actor, paid ? 'billing.payment_succeeded' : 'billing.payment_failed', 'platform_payments', ev.provider_payment_id, `${ev.amount_minor} ${ev.currency}${provider.sandbox ? ' (sandbox)' : ''}${paid ? '' : ' ' + (ev.failure_reason ?? '')}`);
          return finish('processed');
        }
        case 'subscription.canceled': {
          if (!sub) return finish('failed', 'subscription not found for this provider');
          app.db.run(`UPDATE subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE id = ?`, [nowIso(), nowIso(), sub.id]); audit(app, actor, 'billing.subscription_canceled', 'subscriptions', sub.id, provider.name); return finish('processed');
        }
        case 'refund.created': {
          const pay = ev.provider_payment_id ? app.db.get('SELECT * FROM platform_payments WHERE provider = ? AND provider_payment_id = ?', [provider.name, ev.provider_payment_id]) : undefined;
          if (!pay) return finish('failed', 'payment not found'); const amt = ev.refund_minor ?? 0;
          if (!Number.isSafeInteger(amt) || amt <= 0 || pay.refunded_minor + amt > pay.amount_minor) return finish('failed', 'refund exceeds the payment');
          const total = pay.refunded_minor + amt; app.db.run('UPDATE platform_payments SET refunded_minor = ?, status = ? WHERE id = ?', [total, total === pay.amount_minor ? 'refunded' : pay.status, pay.id]);
          audit(app, actor, 'billing.refund_recorded', 'platform_payments', pay.id, `${amt} ${pay.currency}`); return finish('processed');
        }
        default: return finish('ignored', 'unsupported event type');
      }
    });
  } catch (e) { return finish('failed', String((e as Error).message).slice(0, 300)); }
}

/** MRR/ARR from REAL subscriptions only (non-sandbox, provider-backed). Returns null when there are none: nothing is ever estimated. */
export function revenueMetrics(app: App) {
  const rows = app.db.all(`SELECT s.billing_interval AS iv, p.price_monthly_minor AS pm, p.price_annual_minor AS pa, p.price_currency AS cur FROM subscriptions s JOIN subscription_plans p ON p.key = s.plan_key WHERE s.is_sandbox = 0 AND s.provider NOT IN ('none','manual') AND s.status IN ('active','past_due')`);
  if (!rows.length) return { connected: false, mrr: null, arr: null, reason: 'No live billing provider is connected, so there are no real subscriptions to measure.' };
  const mrr: Record<string, number> = {}; let unpriced = 0;
  for (const r of rows) { const m = r.iv === 'year' ? (r.pa == null ? null : Math.round(Number(r.pa) / 12)) : (r.pm == null ? null : Number(r.pm)); if (m == null || !r.cur) { unpriced++; continue; } mrr[r.cur] = (mrr[r.cur] ?? 0) + m; }
  return { connected: true, mrr, arr: Object.fromEntries(Object.entries(mrr).map(([k, v]) => [k, v * 12])), subscriptions: rows.length, unpriced_subscriptions: unpriced, note: 'Per currency; no exchange-rate conversion. ARR = MRR x 12 (annual plans are spread evenly).' };
}
