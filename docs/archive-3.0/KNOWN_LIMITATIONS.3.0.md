# Known limitations (read before relying on this build)

## Environment-driven (package installs and network were blocked while building)
1. **Stack differs from the preferred one.** No Next.js, NestJS, Prisma, Redis, S3, PostgreSQL runtime or Docker run. The app is Node built-ins + SQLite (`node:sqlite`, experimental in Node 22) + React/esbuild. Re-run the build with network/package installs enabled (Settings → network access; a new chat picks up changed settings) if you want the preferred stack — the schema DSL, engine and tests are portable; the HTTP/DB layers would be re-implemented.
2. **PostgreSQL:** migration SQL 000+001 loads into PostgreSQL 16 (verified once, 119 tables); triggers (`002`) are SQLite-only; no PG-backed test run exists.
3. **Docker, Compose and CI files are untested** (no Docker daemon, no GitHub runner).
4. **Types:** `@types/react` was unavailable, so `apps/web/src/shims.d.ts` hand-types React for the typechecker. Delete it when real types are installed.
5. **Accessibility:** WCAG 2.2 AA is a design target. Only heuristic automated checks were run (button names, input labels, landmarks, lang, skip link, no horizontal scroll at 390 px). No axe/Lighthouse run, no screen-reader or keyboard-only manual audit. **Not claimed as conformant.**
6. **Performance** was measured only locally with one client (see FINAL_QA_REPORT). No load, soak or multi-user concurrency test.
7. **No real mobile device or other browser tested** — only headless Chromium with a phone viewport.

## Product gaps
* **Not implemented:** passkeys/WebAuthn, SSO/SAML/OIDC, MFA recovery codes, idle-session timeout, user impersonation by platform admins, paid billing (by design: no prices invented, no payment enabled), Stripe, QuickBooks, Xero, SMS, language packs for FR/DE/ES (architecture only), Arabic RTL (CSS-ready only, untested), satellite/aerial measurement, real map/ETA data.
* **AI:** no language model is connected. With `SITEBID_AI_MOCK=1` responses are labelled placeholders (MOCK ONLY). An OpenAI-compatible adapter is present (ADAPTER READY) but has **never been run against a live provider**. RFP requirement extraction is rule-based (regex/keyword) with page citations and mandatory human review — it is not an LLM. The "business analyst" answers come from deterministic queries.
* **Integrations:** email is a sandbox (recorded, never sent). E-signature is an interface only; "accepted in portal" is not a legally verified e-signature. Provider documentation was **not** reviewed because no provider integration was built (see INTEGRATIONS.md).
* **Payments:** manual recording only; no money moves; the UI marks them as such.
* **Finance:** not a certified accounting or tax system; no tax rates are built in (tax is a user-entered amount and label on each invoice; rate cards carry an optional user-entered `tax_rate`, default 0).
* **Dispatch/route:** "route" is nearest-neighbour ordering by straight-line distance from stored coordinates; no drive time, no ETA, no traffic. **GPS/location tracking of crews is NOT implemented** (no consent flow, no tracking); only property coordinates entered by users are stored.
* **Offline:** tested matrix = view cached jobs, tick a task offline, queue, reconnect, sync, conflict shown and resolved by the user, offline banner, service-worker registration. **Photos upload only while online** (not queued). Other screens are not offline-capable. Full offline support is therefore **not claimed**.
* **Background jobs:** the timer runs the queue (webhooks, email sandbox, workflow delays). Domain scans (`/system/tick`: overdue invoices, renewals, low stock, margin erosion) run only when triggered by a user/cron, per tenant.
* **Malware scanning:** only a hook (`SITEBID_SCANNER_CMD`); no scanner ships with the product.
* **Forecasts/analytics:** simple counts and rates with sample sizes; forecast is withheld until ≥10 closed opportunities; no statistical error bars beyond what is displayed. CLV is realised revenue/profit to date, not a prediction.
* **Production learning:** requires ≥5 samples from ≥3 jobs; adoption is manual and creates a new rate version.
* **Generic screens:** many of the 102 resources are managed through metadata-driven CRUD screens rather than bespoke workflows.
* **Scale:** single process, single SQLite writer, local-disk files. Suitable for pilots/small deployments, not multi-instance.
* **Legal:** no legal text (terms, privacy policy, DPA) is provided; templates for proposals/terms are user-authored.
