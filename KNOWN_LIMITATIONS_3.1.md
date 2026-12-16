# Known limitations — SITEBID PRO 3.1

Strict labels: **COMPLETE · PARTIAL · ADAPTER READY (code exists, unverified live) · MOCK ONLY · NOT IMPLEMENTED · UNTESTED**.

## Infrastructure
1. **PostgreSQL driver: own client, not a maintained library.** ONE connection per process through a worker-thread/Atomics synchronous bridge; **no connection pooling, no TLS, no COPY/LISTEN/cancel**; request handling is serialised. Measured: throughput stays flat as clients increase (`docs/PERFORMANCE.md`). The directive asked for a maintained driver with pooling; installs were impossible (no network). Replacing it with `pg` + a pool is the first thing to do once installs are possible (the `Db` facade is the only seam). PostgreSQL support is genuinely tested (88/88 API tests on PostgreSQL 16.15) but only through this client.
2. **Single instance only; no horizontal scalability claim.** In-memory: rate limiters, API metrics, AI hourly counters, maintenance cache; SQLite is single-writer; local storage is per host. Analytics are computed per request (100–240 ms at 30k invoices) and on SQLite block the event loop.
3. **Docker and Docker Compose: UNTESTED** (no daemon). nginx, systemd, logrotate, cron files: templates, not executed.
4. `node:sqlite` is still experimental in Node 22 — SQLite is for development and very small installs; use PostgreSQL for production.
5. S3-compatible storage: **ADAPTER READY, UNVERIFIED live** (fake server + SigV4 test vector only). No object-storage backup in `backup.sh`.
6. No TLS between app and PostgreSQL; no encryption of business data at rest by the application (use volume encryption); backups are not encrypted by the scripts.
7. No down-migrations; rollback = restore from backup. No point-in-time recovery tooling.
8. No CI run (workflow file written offline, never executed); no dependency-vulnerability scan was possible.

## AI
9. **No live AI provider was ever called.** The OpenAI-compatible adapter (timeouts, retries, health check, usage/cost log, consent, limits, 13 permission-scoped agents, injection defences, approval queue) is tested only against a local fake server. State is `UNAVAILABLE` unless configured, `MOCK ONLY` if `SITEBID_AI_MOCK=1`, `CONFIGURED - not yet verified` until the owner's health check succeeds. Output quality, cost and latency with a real model are unknown. Several "agents" (e.g. contract assistant, site-inspection assistant) rely on the generic grounded-draft pipeline rather than specialised tools. RFP extraction is rule-based (not an LLM) and is labelled so. Document upload for the RFP screen accepts text/CSV; PDF extraction is limited.

## Billing
10. **Sandbox only; no live payment provider; no card capture; no customer-facing pay screens.** Plan prices are stored, not charged. Revenue/MRR/ARR/LTV/churn stay "not available" until real provider-backed data exists. Reconciliation covers local records only. Provider eligibility for an operator in Algeria is unresolved (`docs/BILLING.md`). Invoices in the customer workspace record payments entered by staff; the platform does not collect them.

## Product coverage (see `FEATURE_COMPLETION_MATRIX_3.1.md`)
11. **Analytics gaps** (NOT IMPLEMENTED in the analytics module): budget-vs-actual curves, cash-flow forecast chart, equipment utilisation, quote-acceptance trend, revenue by service category, contract-renewal trends, quality/incident trends beyond a count, scheduling-performance chart. Break-even and sensitivity curves exist only on the estimate screen (3.0), not in analytics. Multi-year contract projections live on the contract screen. Competitor scenarios are in the estimator. The owner analytics show growth, plan distribution and feature adoption but not subscription trends or revenue (no data).
12. **Business screens are still the generic/3.0 screens** for many modules (CRM, properties, jobs, equipment, suppliers…): metadata-driven CRUD with validation, RBAC and audit rather than purpose-built workflows. The most commercially important workflows (estimate → proposal → contract → job → invoice) are real; others are PARTIAL.
13. No GPS tracking, no routing provider, no accounting connectors (QuickBooks/Xero), no e-signature, no email delivery provider (so password-reset tokens are never delivered; customer self-service password recovery is not a working flow), no photo upload offline, no SSO/SAML/passkeys.

## Internationalisation / accessibility
14. Translations (fr, de, es, ar) cover navigation, sign-in, the analytics screen and the owner console (~150 strings each) and were **machine-authored without native-speaker review**. Customer business screens, validation messages from the API and generated PDFs remain English. Arabic RTL layout is tested for the shell and analytics only. PDF layout for RTL/locale is NOT verified. Measurement-unit switching affects only screens where it was already wired.
15. Accessibility: automated heuristics, contrast computation and keyboard checks only. No screen-reader testing, no axe-core run, no full WCAG audit; colour-blind safety of the chart palette not simulated.

## Security
16. Self-review only: **no penetration test, no compliance or certification claim.** See `SECURITY_AUDIT_3.1.md` for gaps (no TLS to DB, in-memory rate limiting, no WAF, no passkeys/SSO).

## Testing
17. The browser suites run in headless Chromium only (no Firefox/Safari/real devices). No visual-regression baselines. Concurrency tests are local (client and server on one 2-vCPU machine). The customer-journey UI test (registration → … → payment status → analytics) is covered by API tests plus UI checks on the demo workspace rather than one uninterrupted UI script.
