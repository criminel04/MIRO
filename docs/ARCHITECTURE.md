# Architecture

## Shape
A **modular monolith** in TypeScript. One Node process serves the JSON API (`/api/v1/*`), the static React PWA, and runs an optional in-process queue worker.

```
Browser (React SPA + service worker + IndexedDB queue)
   │  HTTPS, cookie session / Bearer / API key, CSRF header
   ▼
core.ts  HTTP framework: routing, auth modes (none|user|tenant|platform|portal), rate limits, security headers, body caps, error envelope
   ├─ crud.ts + schema.ts   metadata-driven CRUD for 102 resources (validation, RBAC, branch scoping, optimistic concurrency, audit)
   ├─ modules/*             custom business routes: auth, estimating, proposals, contracts, operations, finance, portal,
   │                        automation, dataplane (sync/search/webhooks), ai, crm, dataops (export/restore/purge), platform, owner (3.1 owner console API),
   │                        analytics (3.1 customer analytics), demo
   ├─ audit.ts              hash-chained audit log
   ├─ packages/engine       pure deterministic calculation library (no I/O)
   ├─ db.ts                 dialect facade: node:sqlite (WAL, FK ON) OR PostgreSQL through pg/ (own wire-protocol client, worker-thread sync bridge, ONE connection per process)
   ├─ storage.ts            file storage adapters: local disk | S3-compatible (SigV4); keys bound to <tenant>/<doc>.<ext>
   ├─ aiprovider.ts         OpenAI-compatible provider adapter, health check, retries, usage/cost
   ├─ billing.ts            provider-adapter seam (sandbox only), idempotent signed webhooks
   └─ migrations/           000_core, 001_tenant_tables, 002 (sqlite|pg triggers), 003_v31_platform, 004_ai_controls, 005_perf_indexes
```

### Multi-tenancy
Shared database, shared schema. Every tenant table has `tenant_id`; child rows use **composite foreign keys** `(tenant_id, parent_id)` so a row cannot reference another tenant's parent. Triggers pin `tenant_id` on update, enforce append-only/immutable tables (134 triggers), and protect closed periods. Every query in custom routes is parameterised with `tenant_id` from the authenticated principal, never from the request. Tested by `security.test.ts` (identifier manipulation across all resources that have rows).

### Calculation engine (`packages/engine`)
Money is integer minor units; percentages/margins are parts-per-million; rounding is half-up and centralised. `priceForMargin` prices to a target margin (not markup); round-up step and minimum-charge floor are applied in a fixed order; 11 health checks produce OK/WARNING/CRITICAL; sensitivity, break-even and competitor-price analysis are deterministic and never invent competitor data; the SHA-256 of the canonical input is stored with each estimate version so any result can be re-derived (`explain` endpoint). Multi-property aggregation (`costProperties`, largest-remainder apportionment), multi-year projections with per-category cost growth and price escalators, recurring-visit pricing, and the learning gate (≥5 samples from ≥3 jobs before a production rate may even be proposed; adoption creates a **new rate version**, never an overwrite) live here. Nothing in the engine is called "AI".

### Offline model
Field UI caches the assigned jobs, queues mutations in IndexedDB with idempotency keys, and pushes them to `POST /sync/push`. Each operation carries the base `version` of the row; if the server row changed, the operation is stored as a **conflict** and is shown to the user, who explicitly picks "Apply my change" or "Keep server version". See `docs/MOBILE_TESTING.md` for exactly what was tested.

### Security layers
See `SECURITY_AUDIT_3.1.md` and `docs/THREAT_MODEL.md`.

### Data export / restore
Versioned JSON bundle with per-file SHA-256 and a content checksum; restore always creates a **new** tenant with remapped ids (never overwrites). See `docs/BACKUP_RESTORE.md`.

## Decisions (ADR summary)
| # | Decision | Reason | Consequence |
|---|---|---|---|
| 1 | Node 22 built-ins only for API/engine (native TS, `node:http`, `node:sqlite`, `node:test`) | Package installs were blocked in the build environment (`npm`/`pip` refused) | Not NestJS/Next/Prisma. `node:sqlite` is **experimental** in Node 22. Dependency surface and supply-chain risk are minimal. |
| 2 | SQLite (dev/small installs) **and** PostgreSQL 16 (production) behind one `Db` facade | No Node PostgreSQL driver could be installed (no network), so a PostgreSQL wire-protocol client was written (SCRAM-SHA-256, extended protocol) | The whole API suite passes on real PostgreSQL 16, but the client has ONE connection, NO pooling, NO TLS, no COPY/LISTEN. A maintained driver (`pg` + pool) should replace it when installs are possible; the facade is the only seam. |
| 3 | React 19 + esbuild SPA with hash routing instead of Next.js | Same reason | No SSR; PWA features are hand-written service worker + IndexedDB. |
| 4 | Metadata-driven CRUD (schema DSL → migrations, API, OpenAPI, forms, data dictionary, ERD) | 102 resources with consistent RBAC/audit/tenant rules without 102 hand-written controllers | Single source of truth, but generic screens are less polished than bespoke ones. |
| 5 | Integer minor units + ppm | Avoid float drift | Display formatting only at the edge (`Intl`). |
| 6 | Deterministic features never labelled AI; AI layer separate, human-approval gate, server-side credentials | Directive | AI output is stored as a draft awaiting approval; no AI action writes data without a person approving. |
| 7 | In-process queue (DB-backed) instead of Redis | No Redis available | Webhook/email/workflow queue survives restarts (state in DB); single-instance only. |
| 8 | Files behind a `StorageAdapter`: local disk (default) or S3-compatible object storage | Production needs shared storage | S3 adapter (own SigV4, verified against the AWS test vector) was tested only against a local fake S3 — UNVERIFIED against a live service. Local storage is per host. |
| 9 | Owner console is a separate React shell (`#/owner`) behind server-side `platform` auth + MFA | Directive: owner UI/API distinct from customer workspaces | UI routing is cosmetic; every `/platform/*` route re-checks `is_platform_admin` and session MFA on the server. |
| 10 | Analytics computed from live rows per request (no warehouse, no cache) | Keep numbers traceable to records | 100–240 ms at 30k invoices per tenant; synchronous on SQLite (blocks the event loop). |
| 11 | Code-split web bundle (esbuild `splitting`) | Keep first load small (~81 KB gz) | Charts/owner chunks load on demand. |
