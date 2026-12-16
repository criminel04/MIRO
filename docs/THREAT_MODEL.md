# Threat model and security test matrix (3.1)

Scope: the SITEBID PRO application (API, web app, owner console, PostgreSQL/SQLite storage, local/S3 file storage, optional AI provider). Method: asset/actor/boundary review (STRIDE-style) done by the development team. **This is a self-review. No independent penetration test, audit, or certification (SOC 2, ISO 27001, GDPR attestation, PCI) has been performed, and none is claimed.**

## Assets
Customer business data (estimates, rates, margins, contracts, invoices), credentials and session tokens, MFA seeds and recovery codes, API keys, integration secrets, audit log integrity, uploaded files, the platform-owner capability, AI provider key.

## Actors and trust boundaries
Anonymous internet user → customer-workspace user (role-based, one tenant) → customer-portal user (one customer's records) → API key holder (scoped) → platform owner (all tenants, MFA-gated) → operator with host/database access (out of scope: has full access by definition).
Boundaries: browser ↔ API (cookie/Bearer + CSRF header), API ↔ database (tenant-scoped queries + composite FKs), API ↔ storage (tenant-prefixed keys), API ↔ AI provider (server-side key, HTTPS only), API ↔ webhooks/URLs (SSRF controls), reverse proxy ↔ app (trusted-hop X-Forwarded-For only).

## Threats, mitigations and where they are tested
| # | Threat | Mitigation in code | Test (file) |
|---|---|---|---|
| T1 | Cross-tenant read/write | tenant_id on every table, composite tenant FKs, every query scoped by the principal's tenant, caller-scoped AI context | `core.test.ts`, `security.test.ts`, `analytics.test.ts` (tenant B sees nothing of A), e2e: tenant B empty |
| T2 | Customer reaches owner APIs / registration grants owner | `platform` route class requires `is_platform_admin` (set only by the server-side CLI), MFA enrolled and verified in the session; registration cannot set it | `owner.test.ts`, `platform.test.ts`, e2e owner-separation checks |
| T3 | Credential stuffing / brute force | scrypt hashes, per-IP and per-account throttling, generic errors, suspicious-login alerts | `security.test.ts`, `security31.test.ts` |
| T4 | Session theft / fixation / idle sessions | HttpOnly+SameSite cookies, Secure in production, idle timeout (30 min owner, 480 default), revocation lists, revoke-other-sessions | `security31.test.ts` |
| T5 | MFA loss / bypass | TOTP, one-time recovery codes (hashed), owner MFA mandatory for `/platform/*` | `security31.test.ts`, `owner.test.ts` |
| T6 | CSRF | `X-SB-CSRF` header required on cookie-authenticated mutations | `security.test.ts` |
| T7 | XSS | React escaping, strict CSP (`script-src 'self'`), no `dangerouslySetInnerHTML`; uploaded files served with `nosniff`/attachment | `security.test.ts`, e2e no-console-errors |
| T8 | SQL injection | parameterised queries only; dialect translator never concatenates values; LIKE wildcards escaped | `security.test.ts` |
| T9 | SSRF via webhooks/AI base URL | private/loopback ranges blocked for webhooks (override only by explicit env); AI base URL must be https, no embedded credentials | `automation.test.ts`, `aiprovider.test.ts` |
| T10 | Malicious uploads / path traversal / cross-tenant file access | type + size validation, optional scanner, storage keys must be `<tenant>/<doc>.<ext>` and start with the caller's tenant id | `dataplane.test.ts`, `storage.test.ts` |
| T11 | Webhook forgery / replay | HMAC signature verification, `(provider,event_id)` idempotency | `owner.test.ts` (billing), `automation.test.ts` |
| T12 | Prompt injection / data exfiltration through the AI | injection scans on prompt and data, `<untrusted_data>` framing, output secret/leak scans, per-agent permission scopes using the caller's principal, human approval queue, no AI write path to the database | `ai.test.ts`, `aiprovider.test.ts` |
| T13 | Audit tampering | hash-chained audit log, chain verification in owner tenant view | `core.test.ts` |
| T14 | Secret leakage | secrets only from environment; encrypted-at-rest integration secrets/MFA seeds with `SITEBID_ENC_KEY`; startup refuses production without it; secret scan of the release ZIP | release checklist |
| T15 | Spoofed client IP behind a proxy | `X-Forwarded-For` ignored unless `SITEBID_TRUST_PROXY=N`, then the Nth entry from the right | `security31.test.ts` |
| T16 | Data retention / deletion | configurable retention for logs; tenant close → confirmed purge; export/restore | `platform.test.ts`, `dataops.test.ts` |

## Known gaps (not mitigated)
- Database connections have **no TLS** (own PostgreSQL client): keep the database on loopback/private network.
- No automated dependency-vulnerability scan could be run (no network); the API has no third-party runtime dependencies, but the web build pulls React/d3/esbuild from npm — run `npm audit` in CI.
- No WAF, no DDoS protection, no per-tenant encryption keys, no field-level encryption of business data; at-rest encryption depends on the host/volume.
- Rate limits and AI hourly counters are partly in process memory → not shared across instances.
- No independent security assessment.
