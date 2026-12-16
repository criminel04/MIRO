# Final QA report

All numbers below come from commands actually run at the end of the build (Node v22.23.5, Linux, 2026-12-12). Nothing is estimated. Raw outputs: `npm test`, `node apps/web/e2e/run.mjs`, `node scripts/perf.mjs` (JSON written outside the repo to a temp dir).

## 1. Automated test results
| Suite | Command | Tests | Pass | Fail |
|---|---|---|---|---|
| Engine | `npm run test:engine` | 112 | 112 | 0 |
| API / integration / security | `npm run test:api` | 62 | 62 | 0 |
| **Total (node:test)** | `npm test` | **174** | **174** | **0** |
| Typecheck | `npm run typecheck` (tsc 6.0.3) | clean (React typed through local shims) | | |
| Browser e2e (Chromium via Playwright, separate script) | `npm run e2e` | 28 checks | 28 | 0 |

Engine 112 = golden 86 + properties 14 + analysis 9 + aggregate 3. API 62 includes migration (1), core/auth/RBAC/tenant/audit (≈15), estimating (4), proposals (4), contracts (3), operations (3), finance/portal (3), automation (7), data plane (4), AI (5), CRM (4), data ops (2), platform (3), demo (1), security (3).

### Reconciliation of historical counts (kept separate)
* v1.1.1 **workbook** checks TEST 1–13 = **264**; customer-package checks TEST 14 = **50**; earlier aggregate **314** (264 + 50). An older baseline of **299** = 264 + 35 (before 15 further package checks were added). These were produced by the earlier workbook QA phase and were **not re-run** here (the workbooks were not modified).
* This repository's **174** node:test cases + **28** browser checks test different software. They must not be added to the workbook numbers or to each other. The 86 engine golden cases were derived from workbook outputs (`scripts/extract_golden.py`), which is the link between the two worlds.

### Directive test categories → what exists
| Category | Status |
|---|---|
| Unit, integration, API, database | yes (engine/API suites; migration test; composite-FK and trigger tests) |
| Calculation golden, property-based/invariant, boundary/rounding, multi-property, shared-cost allocation, multi-year | yes (engine suites; API scenarios 2/3). "Property-based" = seeded randomised invariants written without a library (no fast-check available) |
| End-to-end | yes (browser script; not part of `npm test`) |
| Permission, tenant isolation, security | yes (core RBAC tests; security 9a/9b/9c) |
| Offline synchronisation | yes for the matrix in `MOBILE_TESTING.md` only |
| Import/export | yes (CRM CSV import/export; tenant export/restore) |
| Migration | partial: apply/idempotent/schema-match test; PostgreSQL load verified manually once; no upgrade-path test (only one schema version exists) |
| Performance | local measurement script only, no load test |
| Accessibility | heuristic checks only (no axe/Lighthouse, no manual audit) |
| AI evaluation | adversarial safety set + citation checks against the **mock** provider and rule-based extractor; no evaluation of a real model |
| Provider adapters | webhooks tested; email sandbox honesty tested; AI live adapter and all other providers untested |
| PDF/document privacy | yes (PDF text scan; privacy scan of user text) |

### The ten end-to-end scenarios
| # | Scenario | Evidence | Result |
|---|---|---|---|
| 1 | Commercial estimate | estimating test "SCENARIO 1" + browser | pass |
| 2 | Multi-property contract | contracts test | pass |
| 3 | Multi-year contract | contracts test | pass |
| 4 | Actual performance / learning | operations test | pass |
| 5 | Finance | finance_portal test | pass |
| 6 | Customer portal isolation | finance_portal test | pass |
| 7 | Offline sync + conflict | dataplane test + browser | pass |
| 8 | AI RFP analysis (rule-based extractor, mock provider) | ai test | pass; no live AI involved |
| 9 | Security | security 9a/9b/9c | pass |
| 10 | Export and recovery | dataops test | pass |

## 2. Performance measurements (local, single client — not a load test)
Setup: server in-process, SQLite, demo company plus 600 extra customers, 60 sequential requests per endpoint, HTTP over localhost.
| Endpoint | p50 ms | p95 ms | max ms | errors |
|---|---|---|---|---|
| GET /customers?limit=50 | 2.1 | 2.8 | 4.6 | 0 |
| GET /customers?q=… (LIKE scan, 600+ rows) | 2.2 | 2.9 | 5.9 | 0 |
| GET /search?q=… | 1.9 | 3.0 | 3.6 | 0 |
| GET /analytics/dashboard | 1.6 | 3.1 | 3.7 | 0 |
| POST /estimates/:id/calculate | 3.5 | 5.5 | 10.2 | 0 |
| GET /estimates/:id/explain | 1.2 | 1.6 | 2.0 | 0 |
| GET /reports/profitability | 1.2 | 5.3 | 9.9 | 0 |
| GET /sync/pull | 1.2 | 1.9 | 3.6 | 0 |

Browser (mobile viewport, Chromium, service-worker cache warm so only ~12 KB transferred in that run): time to dashboard content 80 ms unthrottled (FCP 72 ms); 831 ms (FCP 248 ms) with an emulated 1.6 Mbps / 150 ms RTT profile. First-ever load transfers roughly 275 KB JS + 13 KB CSS (uncompressed bundle sizes as built). These say nothing about multi-user concurrency, large tenants, or real devices. No targets were formally set beyond "measure, don't claim".

## 3. Defects found and fixed during the build (selected)
Reply-envelope detection bug; unpriced scenarios returned zeros (now 422); `/usage-events` custom route clobbered CRUD (moved to `/analytics/events` + guard); privacy scanner false positive on street numbers (demo addresses changed — note the scanner is figure-based and can still produce false positives for addresses equal to internal amounts); 413 responses left keep-alive sockets corrupt (server now closes the connection); header CSS class clash; field-view conflict UI missed conflicts consumed by the shell sync (added `sb-synced` event); contract multi-year used the wrong response field. The security and tenant tests found no cross-tenant read/write in the routes covered.

## 4. Environment limits affecting QA
No network package installs; no Docker daemon; no PostgreSQL Node driver; only headless Chromium; no live provider credentials. See `KNOWN_LIMITATIONS.md`.

## 5. Integrity of earlier deliverables
The four v1.1.1 files in `/home/claude` (`SITEBID_PRO_FINAL.zip`, `SITEBID_PRO_FINAL_FIXED.zip`, `SITEBID_PRO_MASTER.xlsx`, `SITEBID_PRO_DEMO.xlsx`) were checked against the SHA-256 values recorded at the end of the earlier phase: re-computed at the end of this build; all four SHA-256 values are identical to the ones recorded earlier (FINAL.zip 3ceb1f1f…fe3f2c, FINAL_FIXED.zip 277ad46c…c5846, MASTER.xlsx 662097fe…78191, DEMO.xlsx c412394c…97052). The files were not modified.

## 6. Package verification
The source ZIP was built from the repository directory excluding `node_modules`, `data`, database files and `.env*` (only `.env.example`, which contains no values). A pattern scan for API-key/private-key/token formats over all text files found no matches. The prebuilt `apps/web/dist` bundle is included for convenience and can be rebuilt with `npm run build:web`. The ZIP was extracted into an empty directory on the build machine: `npm test` there gave 174/174 passing and the server started from the extracted files and served `/api/v1/health`, the SPA and `app.js`. It was not run on a different machine or with network access.

## 7. Production-readiness statement
**Not production-ready.** No independent security review or penetration test, no load/soak test, no restore drill on a second host, no accessibility audit, no real-device mobile test, no live provider integration, Docker/CI unverified, and a database layer (`node:sqlite`) that Node still marks experimental. The software is suitable for evaluation, internal pilots on synthetic data, and as a base for the remaining work listed in the limitations report. No claims are made about market position, adoption or superiority.
