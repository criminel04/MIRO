# SITEBID PRO 3.1 Enterprise — release notes

Upgrade of the 3.0 code base (calculation engine unchanged; 112 engine tests still pass). See `FINAL_QA_REPORT_3.1.md` for evidence and `KNOWN_LIMITATIONS_3.1.md` for what is not done.

## New
* **PostgreSQL support** (own wire-protocol client, SCRAM-SHA-256; one connection, no pooling, no TLS) alongside SQLite; versioned migrations 000–005 tested on real PostgreSQL 16; the whole API suite passes on both.
* **Platform owner console** (`#/owner`), separate shell and brand realm: executive overview, tenants (search/sort/paginate, usage vs limits, suspend/reactivate, trial extension, feature flags, safe close + confirmed purge), plans and subscriptions, billing/finance (sandbox clearly labelled, no live provider), platform settings (maintenance mode, registration), monitoring, security (alerts, sign-in events, audit search, owner session control), support tickets with internal notes, content (announcements, help articles, release notes, notifications), AI provider health and usage. Owner APIs require a platform administrator with MFA verified in the session.
* **Analytics** for customers: financial, sales, operations, estimating and customer datasets from real records with period comparison, basis tags, sample sizes, withheld forecasts, drill-down, table view and CSV.
* **Design system**: tokens, light/dark, customer (teal) and owner (indigo) realms, motion with `prefers-reduced-motion` support, chart kit (line, area, stacked, bar, donut, funnel, scatter/bubble, histogram, heatmap, waterfall, radar, gauge, forecast band).
* **Languages**: English, French, German, Spanish, Arabic (RTL) for navigation, sign-in, analytics and owner console. Translations have not had native-speaker review; business screens from 3.0 remain English.
* **AI layer**: provider adapter for OpenAI-compatible APIs with health check, timeouts/retries, usage log, tenant consent and limits, 13 agents with permission scopes, prompt-injection defences, approval queue. **Not verified against a live provider.**
* **Billing foundation**: plans, subscription lifecycle, receipts, signed idempotent webhooks, reconciliation — **sandbox only**.
* **Storage adapters**: local and S3-compatible (SigV4). **S3 not verified against a live service.**
* **Security**: owner MFA + recovery codes, idle timeouts, suspicious-login alerts, retention, trusted-proxy handling.
* **Operations**: backup/restore/verify scripts (PostgreSQL and SQLite), Dockerfile + Compose with PostgreSQL, nginx, systemd, logrotate, cron examples (**Docker files never run**).

## Changed
* Analytics queries re-written after measurement (segment query 56 s → 170 ms on a 30k-invoice tenant); migration 005 adds indexes.
* `.demo-banner` no longer renders a stray "0" for non-demo workspaces; skip link no longer causes horizontal scroll in RTL.

## Upgrade from 3.0
Back up, deploy, start: migrations 003–005 apply automatically. Set `SITEBID_ENC_KEY` (unchanged), optionally `DATABASE_URL`. Create the owner with `seed-cli.ts --platform-admin` and enrol MFA on first owner login.
