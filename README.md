# SITEBID PRO 3.1 Enterprise — Commercial Bid Intelligence & Field-Service Platform

Multi-tenant web platform for commercial pressure-washing / exterior-cleaning companies, now with a separate platform-owner console, analytics, an AI provider layer, billing (sandbox only), PostgreSQL support and deployment files. The deterministic Bid Intelligence Engine from 3.0 is unchanged.

> **Read first:** `FEATURE_COMPLETION_MATRIX_3.1.md` (strict per-module status), `KNOWN_LIMITATIONS_3.1.md`, `FINAL_QA_REPORT_3.1.md`, `SECURITY_AUDIT_3.1.md`. This build is **not declared complete or production ready**: Docker/Compose were never run, no live AI or payment provider was tested, and PostgreSQL runs through the project's own single-connection client.

Reports: `FINAL_QA_REPORT_3.1.md` · `SECURITY_AUDIT_3.1.md` · `FEATURE_COMPLETION_MATRIX_3.1.md` · `KNOWN_LIMITATIONS_3.1.md` · `DEPLOYMENT_GUIDE_3.1.md` · `OWNER_ADMIN_GUIDE_3.1.md` · `VISUAL_DESIGN_SYSTEM_3.1.md` · `docs/RELEASE_NOTES_3.1.md` · `docs/CUSTOMER_GUIDE.md`.

## Requirements
* Node.js **>= 22.18** (native TypeScript type stripping, `node:test`; `node:sqlite` is used only for the SQLite/dev/test mode). The API and the engine/API tests need no installs.
* To build the web bundle: `npm install` (react, react-dom, d3 modules, esbuild). Typecheck: typescript + @types. Browser suites: Playwright + Chromium.
* PostgreSQL 14+ for production mode (`DATABASE_URL=postgres://…`).

## Run it locally (SQLite, development)
```bash
npm install && npm run build:web
export SITEBID_DATA_DIR=./data
node --disable-warning=ExperimentalWarning apps/api/src/server.ts     # http://localhost:8080
```
Create the platform owner (server-side only; public registration can never create one):
```bash
SITEBID_SEED_PASSWORD='choose-a-strong-one' node apps/api/src/seed-cli.ts --platform-admin you@example.com
```
The owner must enrol MFA on first sign-in; the console is at `#/owner`. Production/PostgreSQL/Docker: see `DEPLOYMENT_GUIDE_3.1.md` and `.env.example` (no secrets are shipped).

## Test it
```bash
npm run typecheck
npm test                               # engine 112 + API tests on SQLite (no network)
SITEBID_TEST_PG='postgres://…' node --test apps/api/test/*.test.ts   # same API suite on a real PostgreSQL (use a throwaway database)
npm run e2e                            # 28 browser checks (3.0 baseline)
npm run e2e:31                         # 54 browser checks (owner console, analytics, i18n, a11y)
npm run contrast                       # design-token contrast check
npm run perf31                         # large-tenant latency/concurrency measurement
```
Last recorded results are in `FINAL_QA_REPORT_3.1.md`.

## Layout
```
packages/engine/    deterministic calculation engine + golden/property tests (unchanged)
apps/api/src/       HTTP core, schema DSL (102 resources), db facade (SQLite/PG), own PG client (pg/), modules/*
apps/api/migrations/ 000–005 (+ migrations/pg for PostgreSQL triggers)
apps/web/           React SPA (customer app, owner console, analytics), service worker, e2e scripts
scripts/            build-web, backup/restore, gen-docs, contrast, perf31
deploy/             nginx, systemd, logrotate, backup cron
docs/               architecture, ERD, data dictionary, permissions, openapi.json, threat model, billing, performance, backup/restore, archive-3.0
```

## Not claimed
No SOC 2 / ISO 27001 / GDPR or other certification; no independent penetration test; no live payment processing; no live AI verification; no horizontal scalability; no Docker verification.
