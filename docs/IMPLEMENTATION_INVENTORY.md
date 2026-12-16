# Implementation inventory and reuse (Part 14 first actions)

> **Note (3.1):** written for 3.0 and only partly refreshed. Where it disagrees with `FEATURE_COMPLETION_MATRIX_3.1.md`, `KNOWN_LIMITATIONS_3.1.md` or `docs/BILLING.md`, those win.

**Inspected at start of the build:** 9 planning documents in `SITEBID_PRO_2_PLANNING/` (research + architecture, planning only) and the v1.1.1 Excel product (4 files kept byte-identical; hashes re-verified at the end of this build, see FINAL_QA_REPORT). No prior runnable software existed, so this repository is a new build.

**Reused from earlier work:** (1) the workbook's calculation logic as the reference for engine behaviour — 86 golden cases extracted by `scripts/extract_golden.py` and asserted by `packages/engine/test/golden.test.ts`; (2) the customer-safe/seller-only document separation rules (reimplemented as the proposal privacy scanner in `apps/api/src/privacy.ts` with tests); (3) the planning documents' module list and honest-label conventions.

**Not reused:** workbook formulas as code (the engine was written from scratch in integer minor units, so results are compared to workbook outputs rather than shared); no Excel is required at runtime.

**Counting reconciliation (kept separate on purpose):**
| Suite | Count | Where |
|---|---|---|
| v1.1.1 workbook checks, TEST 1–13 | 264 | earlier QA artifacts (not re-run here) |
| v1.1.1 customer-package checks, TEST 14 | 50 | earlier QA artifacts (not re-run here) |
| Earlier aggregate | 314 = 264 + 50 (an older baseline of 299 = 264 + 35 predates the extra package checks) | earlier QA artifacts |
| **This repository: engine tests** | **112** | `npm run test:engine` |
| **This repository: API tests** | **62** | `npm run test:api` |
| This repository: browser e2e checks | 28 (separate script, not part of `npm test`) | `npm run e2e` |
Workbook checks and package tests test different artifacts and must not be added together.
