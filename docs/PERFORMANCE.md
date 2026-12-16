# Performance measurements (3.1)

All numbers were measured on one small shared container (2 vCPU Intel Xeon 2.1 GHz, 8 GB RAM) with the client, server and database on the same machine, using `scripts/perf31.mjs` (HTTP against a real server, real database, seeded large tenant). They show relative behaviour and regressions. **They are not a capacity claim and say nothing about a production server.**

## Large-tenant API latency (single sequential client)
Seed: SQLite 10,000 customers / 30,000 invoices / 15,000 payments. PostgreSQL 16 (own client): 5,000 / 15,000 / 7,500. Times in ms.

| Request | SQLite p50 | SQLite p95 | PostgreSQL p50 | PostgreSQL p95 |
|---|---|---|---|---|
| GET /customers?limit=50 | 10.7 | 22.2 | 8.2 | 16.2 |
| GET /customers?limit=50&offset=9000 (deep page) | 21.5 | 24.3 | 14.2 | 16.4 |
| GET /customers?q=harbor (text search, LIKE) | 9.5 | 11.6 | 20.7 | 34.8 |
| GET /invoices?limit=50 | 15.3 | 17.9 | 12.4 | 16.9 |
| GET /invoices?status=overdue&limit=50 | 14.8 | 17.1 | 11.9 | 14.3 |
| GET /analytics/financial?range=12m | 205 | 236 | 151 | 175 |
| GET /analytics/customers?range=12m | 171 | 181 | 94 | 5,688 (first call only) |
| GET /analytics/sales?range=12m | 2.4 | 3.8 | 8.9 | 18.2 |
| GET /search?q=harbor | 19.2 | 24.9 | 18.9 | 27.3 |

* The PostgreSQL 5.7 s outlier is the first analytics call right after bulk loading, before the planner had statistics (no `ANALYZE` yet). Run `ANALYZE` after a bulk import; autovacuum does this on a live system.
* Analytics endpoints cost 100–240 ms at this tenant size because they read and bucket rows in application code, and on SQLite they block the event loop while they run.

## Concurrent users (mixed list + analytics requests, SQLite)
| Clients | Throughput (req/s) | p50 ms | p95 ms |
|---|---|---|---|
| 1 | 21 | 15 | 164 |
| 10 | 22 | 238 | 1,411 |
| 25 | 22 | 691 | 2,262 |
| 50 | 110 | 52 | 1,866 — **821 of 1,000 requests rejected (HTTP 429)** by the API rate limiter, so this row measures rejection speed, not capacity |

PostgreSQL (own client, one connection): 1 client 26 req/s, 10 clients 27 req/s (p95 922 ms), 25 clients 27 req/s (p95 1,708 ms). Throughput is flat because both back-ends are **serialised through one synchronous connection per process**: more clients only add queueing delay.

## What was found and fixed because of these measurements
* The customer-segment analytics query joined every customer to the invoice index and took **56.7 s** on the 10k/30k tenant once new indexes existed. It now pre-aggregates invoices per customer (≈ 170 ms total endpoint time). Migration `005_perf_indexes.sql` adds the indexes that the analytics date filters need.

## Frontend load (built bundle, gzip)
Initial load: `app.js` 81 KB + `app.css` 7.5 KB. Analytics and the owner console are code-split: the chart/d3 chunks (≈ 23 KB + 17 KB gzip) and the owner chunk (≈ 11 KB gzip) load only when those screens are opened. Browser load timings from the older `scripts/perf.mjs` (3.0 build, unthrottled localhost): dashboard content in ~150 ms; "Fast 3G-like" profile ~855 ms.

## Not measured
Background-job throughput under load, multi-instance behaviour (not supported), PostgreSQL with a pooled driver (not implemented), memory growth over long runs, mobile device rendering performance.

## Scalability statement
**Single instance only.** Rate limiters, AI hourly counters, API metrics and the maintenance flag cache live in process memory; the SQLite path is single-writer; the PostgreSQL path uses one synchronous connection; local file storage is per host. Running several instances is **not supported** and horizontal scalability is **not claimed**. The S3 storage adapter and PostgreSQL remove two of the blockers; shared rate-limit/session state and a pooled driver remain.
