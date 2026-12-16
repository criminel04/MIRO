# Final QA report — SITEBID PRO 3.1 Enterprise

**Verdict: 3.1 is a substantial, tested upgrade but is NOT declared "complete" or "production ready".** Items that could not be tested in this environment are listed in "Not tested" and in `KNOWN_LIMITATIONS_3.1.md`. Everything below was run in this session on the final code; numbers are copied from the actual output.

## Environment
Single cloud container (2 vCPU, 8 GB), Node 22, real PostgreSQL 16.15 started locally, headless Chromium via Playwright. No network (no package installs, no live AI/payment/S3), no Docker daemon.

## Automated results (final regression, final code)
| Suite | Result |
|---|---|
| TypeScript (`tsc -p tsconfig.json`) | exit 0, no errors |
| Engine + API tests on SQLite | **200 tests: 199 pass, 0 fail, 1 skipped** (skipped = the PostgreSQL-only backup test) |
| API tests on real PostgreSQL 16.15 | **88 tests: 88 pass, 0 fail, 0 skipped** (includes migrations, tenant isolation, owner authorization, billing sandbox/webhooks, AI provider, storage, backup/restore, analytics, security) |
| Original browser suite `apps/web/e2e/run.mjs` | **28/28 pass** (unchanged baseline) |
| 3.1 browser suite `apps/web/e2e/run31.mjs` | **54/54 pass** |
| Colour contrast `scripts/contrast.mjs` | **72/72 pairs** meet WCAG AA thresholds (text 4.5:1, chart colours 3:1), customer + owner × light + dark |

Baseline preservation: the 3.0 baseline was 174 node tests + 28 browser checks. All are still present and passing; no test was removed or weakened. One existing test list (`migrations.test.ts`) gained the new migration filename `005_perf_indexes.sql` — an addition, not a relaxation. Engine tests (112) are untouched and the calculation engine was not modified.

## Coverage of the required journeys
* **Customer journey** (browser + API): registration → onboarding → estimate → proposal → contract → job → invoice → payment status → analytics. API-level scenarios are in the estimating/proposals/contracts/operations/finance tests; the browser suites cover registration, demo workspace load, analytics, field mobile, offline queue.
* **Owner journey** (browser): CLI owner provisioning → login → MFA enrolment gate → recovery codes → Overview → Tenants (filter/sort/drawer) → Plans → Subscriptions → Billing → Platform → Security → Support → Content → AI provider → audit.
* **Two tenants + owner**: tenant B sees none of tenant A's data in analytics and lists; customer sees no owner UI and gets 403 from owner APIs; internal support notes are invisible to the customer.
* **Responsive**: desktop, tablet and 390 px mobile checks with no horizontal overflow (customer analytics and owner pages). Arabic RTL and French render without overflow. Dark mode checked. Reduced-motion: animations resolve to 0 ms.
* **Accessibility**: keyboard order (skip link first), visible focus indicators, `aria-sort` on sortable tables, table alternatives for charts, contrast script. **No axe-core or screen-reader audit was run** (not installable offline) — accessibility is PARTIAL.
* Screenshots: `docs/qa-screenshots/` (28-check suite: 21 images; 3.1 suite: 26 images; desktop, tablet, mobile, dark, RTL, owner).

## Performance (measured, local; see `docs/PERFORMANCE.md`)
Large tenant (SQLite 10k customers/30k invoices; PG 5k/15k): list endpoints p50 8–21 ms; analytics endpoints 94–205 ms; concurrency flat at ≈21–27 req/s regardless of client count because both back-ends run a single synchronous connection; at 50 clients 821/1000 requests were rejected by the rate limiter. **No claim of horizontal scalability is made**: the app keeps rate-limit/AI counters in process memory, and the PostgreSQL client is single-connection and un-pooled.

## Defects found by this QA and fixed in this release
1. Customer-segment analytics query took 56.7 s on a large tenant → rewritten with SQL pre-aggregation (≈170 ms); new indexes in migration 005.
2. Switching analytics tabs rendered stale data and crashed → guarded by dataset check.
3. Mobile and RTL horizontal scroll (language selector; skip-link offset) → CSS fixed.
4. Stray "0" rendered above the shell (`is_demo` falsy render) → fixed.
5. Drawer mis-positioned inside an animated container → animation fill mode corrected.
6. Unreadable 5 px chart axis text and duplicate integer ticks → scaled text, tick thinning.
7. Customers had no UI for AI drafts, AI consent or support tickets (found by docs-vs-UI review) → screens added.
8. Proxy IP spoofing: X-Forwarded-For was not controllable → `SITEBID_TRUST_PROXY`.
9. `/ready` readiness threshold updated for the added migration.
Test-harness artifacts (timing races, password policy in the test registrant) were fixed in the tests themselves, not by loosening assertions. One earlier run of `run31.mjs` timed out waiting for demo-workspace load and passed on rerun; that wait polls the API now, but a timing sensitivity may remain.

## Not tested / not claimed
* **Docker image build and Compose stack: UNTESTED** (no daemon). Only `docker compose config` syntax validation passed. Nginx, systemd and logrotate files not executed.
* **Live AI provider: never called.** Provider code is ADAPTER READY; no "LIVE - verified" state was reached.
* **Live payment provider: none.** Billing is sandbox only; no real payment, refund or cancellation was processed.
* **S3 storage**: tested only against a local fake S3.
* PostgreSQL tested with the project's **own client** (single connection, no pooling, no TLS), not a maintained driver, because none could be installed.
* No dependency vulnerability scan, no axe-core, no Firefox/Safari/real-device runs, no load test beyond the local figures above, no independent penetration test.
* Translations (fr/de/es/ar) are first-pass and unreviewed by native speakers.
* Email delivery is not connected.

## Release hygiene checks
See the final section appended below (ZIP secret scan, clean-directory extraction run, v1.1.1 workbook hashes).

## Release hygiene results (run on the final ZIP)
* **Secret scan** of the extracted ZIP: no matches for private-key headers, `sk_live`/`sk_test`, AWS access-key IDs, Slack/GitHub tokens, OpenAI-style keys, and none of the throwaway test-database credentials used during QA. No `.env`, database, log or backup files are packaged (`.env.example` contains variable names only). This is a pattern scan, not a guarantee.
* **Clean-directory run**: the ZIP was extracted into an empty directory and `node --test packages/engine/test/*.test.ts apps/api/test/*.test.ts` run there with no `node_modules`: **200 tests, 199 pass, 0 fail, 1 skipped** (PG-only test). The prebuilt `apps/web/dist` is included. Rebuilding the web bundle or running browser suites needs `npm install`, which was not possible offline in the extracted copy.
* **v1.1.1 workbooks**: SHA-256 of `SITEBID_PRO_FINAL.zip`, `SITEBID_PRO_FINAL_FIXED.zip`, `SITEBID_PRO_MASTER.xlsx`, `SITEBID_PRO_DEMO.xlsx` re-verified identical to the recorded values.
