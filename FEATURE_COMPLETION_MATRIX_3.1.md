# Feature-completion matrix — SITEBID PRO 3.1 Enterprise

Labels (strict): **COMPLETE** built and covered by a passing automated test of that behaviour · **PARTIAL** some functions work, gaps listed · **ADAPTER READY** code exists, needs provider credentials/config, never run live · **MOCK ONLY** simulated · **NOT IMPLEMENTED** · **UNTESTED** written but never executed here.

Generic CRUD screens over a table are **not** counted as completed workflows. Where the only evidence is the generic CRUD/tenant/RBAC suites, the row says so. The 3.0 matrix (22 customer modules) is archived at `docs/archive-3.0/`; the rows below carry those 22 forward and add the 3.1 areas, so this matrix is 22 customer modules + 3.1 platform rows. Nothing was removed from 3.0.

## A. Customer workspace modules (carried from 3.0, updated for 3.1)

| # | Module | Label | 3.1 change | Remaining gaps |
|---|---|---|---|---|
| 1 | Workspace & company management | PARTIAL | Tenant idle timeout, workspace-level AI consent and hourly limit UI, customer support tickets UI | Unchanged from 3.0: no SSO, no SCIM |
| 2 | CRM & sales | PARTIAL | Customer segments/top-customer analytics (real DB data) | Still mostly CRUD forms; business screens are English only |
| 3 | Commercial site intelligence | PARTIAL | none | File upload now goes through storage adapter (local tested; S3 ADAPTER READY, never run against a bucket) |
| 4 | Service catalog & rates | PARTIAL | none | Rate comparison view, catalog import/export not built |
| 5 | Estimating & bid management | PARTIAL | none (engine untouched, 112 engine tests still pass) | Screen workflow depth as in 3.0 |
| 6 | Bid Intelligence Engine | COMPLETE for deterministic engine; PARTIAL as a product screen | none | Engine is deterministic; it is never called "AI" |
| 7 | Contracts & portfolio | PARTIAL | none | No contract-renewal trend chart (NOT IMPLEMENTED) |
| 8 | Proposals & documents | PARTIAL | none | No quote-acceptance analytics (NOT IMPLEMENTED) |
| 9 | Operations & field service | PARTIAL | none | No quality/incident trend chart (NOT IMPLEMENTED) |
| 10 | Dispatch & route | PARTIAL | none | Straight-line ordering only; no GPS/travel-time provider; no scheduling-performance chart (NOT IMPLEMENTED) |
| 11 | Production learning | COMPLETE for gate + adoption; PARTIAL for analytics | none | — |
| 12 | Equipment, chemicals, suppliers, inventory | PARTIAL | none | No equipment-utilisation chart (NOT IMPLEMENTED); no chemical mixing content by design |
| 13 | Finance | PARTIAL | Analytics: revenue, AR aging, collections, expense, profitability with previous-period comparison; test/sandbox payments excluded | Budget-vs-actual chart and cash-flow forecast chart NOT IMPLEMENTED; not an accounting/tax system |
| 14 | Customer portal | PARTIAL | none | Basic revision/service-request flow |
| 15 | BI & executive analytics | PARTIAL | New Analytics screen: 9 chart components (line/area, bar, donut, funnel, scatter/bubble, heatmap, waterfall, radar, gauge), date presets + custom range, previous-period comparison, sample-size/missing-data warnings, table alternative for every chart, CSV export, basis tags (actual/estimated/projected), forecast withheld unless >=12 months data and significant trend | Items listed as NOT IMPLEMENTED in rows 7–13, revenue by service category; drill-down limited to the screens that link to filtered lists |
| 16 | AI platform | ADAPTER READY (OpenAI-compatible) / MOCK ONLY (built-in) / UNAVAILABLE by default | Provider abstraction, retries/timeouts, usage and cost logging, per-tenant consent + limits, agent toggles, human approval queue, injection scans, owner health check, customer "AI drafts" screen | **No live provider test has been run. The state "LIVE - verified" is only reachable after a real successful health check.** Mock output is labelled and never presented as real AI |
| 17 | Workflow automation | PARTIAL | none | As 3.0 |
| 18 | Integrations & open platform | PARTIAL | none | Third-party connectors still not built (see `docs/INTEGRATIONS.md`) |
| 19 | Globalisation | PARTIAL | en/fr/de/es/ar UI chrome, Arabic RTL, locale-aware number/date/currency; e2e verifies Arabic RTL and French | Translations are first-pass, not reviewed by native speakers; business screens' field labels remain mostly English |
| 20 | Enterprise admin & security | PARTIAL | MFA recovery codes, suspicious-login alerts, session idle timeouts, proxy-trust control; see `SECURITY_AUDIT_3.1.md` | No SSO/passkeys, no DB TLS, in-memory rate limiter |
| 21 | Platform admin & white-label | superseded by section B | — | — |
| 22 | Growth | PARTIAL | none | Interactive tutorials NOT IMPLEMENTED |

## B. 3.1 platform areas

| Area | Label | Evidence | Gaps |
|---|---|---|---|
| PostgreSQL production DB | PARTIAL | Full suite (88 tests incl. migrations, tenant isolation, backup/restore, perf) run against a real PostgreSQL 16.15 | Uses the project's **own wire-protocol client** (no `pg` driver could be installed): single connection per process, **no pooling, no TLS**, no COPY/LISTEN. Not horizontally scalable. See limitations |
| Versioned migrations | COMPLETE | migrations test: apply cleanly, idempotent, schema matches resource definitions (SQLite and real PG) | — |
| Tenant isolation (composite FKs, per-tenant storage keys) | COMPLETE for tested paths | cross-tenant tests on SQLite + PG + browser e2e | Self-reviewed only |
| File storage adapters | Local: COMPLETE; S3-compatible: ADAPTER READY | Local tested incl. cross-tenant denial; SigV4 signer checked against the published AWS test vector; S3 adapter exercised only against a local fake S3 | S3 never run against a real bucket |
| Backup / restore | COMPLETE for SQLite and PG (pg_dump path) in tests | backup/restore tests; scripts `backup.sh`, `restore.sh`, `backup-verify.sh` | Offsite copy, scheduled verification are operator work |
| Owner console | COMPLETE for the implemented screens | 54-check browser suite + API tests: Overview, Tenants (list/filter/sort/drawer/suspend/extend/close), Plans, Subscriptions, Billing views, Platform (maintenance/registration/monitoring/errors), Security, Support, Content, AI provider | No "impersonate customer" feature (deliberately absent). Revenue and subscription-trend charts show data only when real records exist; otherwise "not connected / no data" |
| Owner security | COMPLETE for tested behaviour | platform routes require platform admin + enrolled and verified MFA; customers get 403; registration cannot create owners; owner provisioned only via CLI; privileged ops audited | Self-reviewed only |
| Support tickets | COMPLETE for tested flow | Customer creates/replies; owner replies and internal notes (never visible to customer, tested) | No email notification, no SLA timers |
| Content management | PARTIAL | Announcements, help articles, release notes, broadcast | No rich-text editor |
| Billing | **MOCK ONLY / sandbox** | Plans, subscriptions, sandbox events with HMAC signature + idempotency, receipts; revenue metrics report `connected:false` | **No live payment provider.** Live operations return 501 `PROVIDER_NOT_CONNECTED`. Stripe's published country list does not include Algeria (checked Dec 2026); Paddle eligibility unconfirmed; see `docs/BILLING.md` |
| Premium design system | COMPLETE for implemented screens | tokens, light/dark, reduced-motion, contrast script 72/72 pairs | Visual review limited to headless Chromium screenshots |
| Accessibility | PARTIAL | Contrast check, keyboard focus/skip-link e2e, chart table alternatives, reduced motion | No axe-core/screen-reader audit was performed |
| Performance | MEASURED (not "scalable") | `docs/PERFORMANCE.md` | Local container, single process; no multi-instance |
| Docker / Compose | **UNTESTED** | `docker compose config` syntax check only; no daemon was available | Build and `up` never ran |
| Reverse proxy / systemd / logrotate | UNTESTED | files provided | not executed |
| Dependency vulnerability scan | NOT RUN | no network | — |
