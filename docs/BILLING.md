# Billing architecture and payment-provider requirements (3.1)

**Status: SANDBOX ONLY. No live payment provider is implemented or connected. No real money can be taken.** The platform stores plans, subscriptions, receipts and webhook events and exposes a provider-adapter seam; the only adapter is a **sandbox** that is clearly labelled and excluded from every revenue figure.

## What exists (and was tested)
| Capability | Status | Notes |
|---|---|---|
| Plans with monthly/annual price fields, limits (users, properties, storage, AI requests), trial days | COMPLETE (data + admin) | Prices are *stored and validated only*; a price needs a currency. |
| Subscription lifecycle: trialing, active, past_due, canceled, expired; upgrade/downgrade checks against current usage; cancel at period end | COMPLETE for the model, exercised through sandbox/manual flows | Downgrade is refused when current usage exceeds the new plan's limits (unless the owner forces it, which is audited). |
| Manual assignment by the platform owner | COMPLETE | Not counted as revenue. |
| Webhook endpoint with HMAC signature (`X-Sandbox-Signature`, secret `SITEBID_BILLING_SANDBOX_SECRET`), idempotency by `(provider, event_id)`, replay returns the stored result | COMPLETE for the sandbox adapter | Bad signature is rejected and recorded. |
| Receipts (sequential numbers), refund records, refund cannot exceed payment | COMPLETE | |
| Reconciliation view (totals by currency, active without payment in period, past due, events needing attention, refund > payment) | COMPLETE over local records | It reconciles *our* records; it cannot reconcile against a provider that is not connected. |
| Revenue metrics (MRR, ARR, LTV, churn) | Returns `connected:false`/null unless real provider-backed subscriptions exist | By design: never fabricated. Sandbox rows are excluded. |
| Live provider adapter (card capture, hosted checkout, provider webhooks, provider refunds/cancellations) | **NOT IMPLEMENTED** | Live operations return `501 PROVIDER_NOT_CONNECTED`. |
| Customer-facing "pay now" screens | **NOT IMPLEMENTED** (deliberately) | No fake success screen exists. |

## Conditions before live processing may be enabled
All of these must be true; none currently is.
1. A provider is selected and the **operator's** eligibility (country of business, entity type, business model, bank/payout country) is confirmed with the provider in writing/dashboard.
2. Live credentials are configured server-side (never in source or the ZIP).
3. The provider's webhook signing is implemented and verified against the provider's published test vectors, and the endpoint is reachable over HTTPS.
4. Test-mode payments, a refund and a cancellation have passed end to end.
5. Tax/invoicing obligations are understood (see merchant-of-record below).

## Provider landscape (snapshot, checked 14–15 December 2026 — verify again, these change)
Findings come from the provider pages fetched on those dates; they are not legal or financial advice and the operator must confirm directly.

| Option | What the checked source said | Implication |
|---|---|---|
| **Stripe** | Stripe's global-availability page lists the countries where a business can register; **Algeria is not listed** on the page retrieved. (A "payments not supported yet" notice applies to non-listed countries.) | Do not assume Stripe is usable by an operator based in Algeria. It may still be usable by an operator with an eligible entity in a listed country. |
| **Paddle** (merchant of record) | "Paddle works with software businesses anywhere in the world with the exception of the unsupported countries listed"; the page does **not mention Algeria** in either direction; Paddle may request more information before releasing payments. | Eligibility is **unconfirmed**: ask Paddle directly. As merchant of record Paddle handles sales tax/VAT, which matters for selling to US/EU customers. |
| **Lemon Squeezy** | Page states it is **no longer accepting new sign-ups and will shut down on 31 March 2027**; Algeria appeared in its bank-payout list. | Not a viable new choice. |
| **Local Algerian gateways (SATIM: CIB / Edahabia via integrators)** | Per a vendor blog (30 May 2026; treat as unverified marketing): all gateways go through SATIM, require a commercial register (RC) and a business bank account, settle in DZD, and coverage is domestic cards. | Suitable only for domestic DZD customers; not a way to charge US/EU workspaces by card. |
| **Manual invoicing / bank transfer** | Supported today as manual plan assignment. | The only option that works without provider approval; revenue is entered/reconciled by the owner, not automated. |

## How a live adapter would be added
Implement the `BillingProvider` interface in `apps/api/src/billing.ts` (create checkout/customer, verify webhook signature, map provider events → `billing_events`, refund, cancel), register it in `providerStatus()`, add contract tests with the provider's recorded test payloads, and only then flip the provider from `NOT IMPLEMENTED`. Until all five conditions above hold, the owner console keeps showing "No live payment provider is connected".
