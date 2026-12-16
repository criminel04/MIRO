# Security report and threat model

**Status: not independently audited. No penetration test was performed. No SOC 2, ISO 27001, GDPR, UK GDPR or other certification or compliance is claimed.** This document lists the controls that exist in code, how each was checked, and what is missing.

## Controls implemented (and how verified)
| Area | Control | Evidence |
|---|---|---|
| Passwords | scrypt (N=16384, r=8, p=1), per-user salt, strength check, constant-time compare | core.test |
| Sessions | random token, stored hashed; cookie `sb_session` HttpOnly + SameSite=Strict (+Secure in production); fixed expiry (no idle timeout); list/revoke own sessions | core/security tests (cookie flags asserted) |
| CSRF | cookie-authenticated mutations require `X-SB-CSRF: 1` and a same-origin `Origin`; Bearer/API-key calls are not cookie-bound | security 9c |
| Brute force | per-IP login throttling (10/min default) and per-account lockout (5 failures → 15 min); API rate limit per key/user | core.test (rate limit test) |
| MFA | TOTP (RFC 6238) with AES-256-GCM encrypted seed. **No recovery codes** (a user who loses the authenticator cannot self-recover) | core.test |
| **Passkeys / WebAuthn** | **NOT IMPLEMENTED** | — |
| **SSO/SAML/OIDC** | **NOT IMPLEMENTED** | — |
| RBAC | 15 system roles + custom roles, 335 permissions, per-resource guards, branch scoping, field-level protection of internal costs (`estimates:view_costs`, `finance:view_profit`, `documents:view_confidential`) | rbac tests, security 9c |
| Tenant isolation | `tenant_id` from principal only; composite FKs; triggers; identifier manipulation on every resource with data; foreign references; spoofed `tenant_id` in bodies; custom routes; search/export; switch-tenant to a non-member refused | security 9a/9b |
| Portal isolation | portal users limited to `/portal/*` and their own customer organisation | finance_portal test (Scenario 6) |
| Platform functions | separate `auth:'platform'` mode (`is_platform_admin`), never reachable by tenant users | platform/security tests |
| API keys | `sbk_…` shown once, stored hashed, scopes ⊂ creator's permissions, revocable/rotatable, expiry | core/security tests |
| Webhooks | https + public-host policy checked at creation and again at delivery (SSRF guard), HMAC-SHA256 signature with timestamp, retry with backoff, dead letter | dataplane tests |
| Injection | all SQL parameterised; identifier names come from the schema allow-list; stored XSS payloads are data (JSON + `nosniff` + CSP); CSV export is formula-safe | security 9c |
| Headers | CSP (`default-src 'self'`, no inline script), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, COOP/CORP, HSTS in production, `Cache-Control: no-store` on API | security 9c |
| Input limits | 1 MB JSON, 25 MB raw upload; 413 closes the connection; invalid JSON → 422 | security 9c |
| Audit | append-only, hash-chained audit log (chain verification endpoint + UI), old/new values, actor, request id | core/dataops tests |
| Customer-document privacy | proposals/PDFs are generated from a customer-safe projection and then **scanned** for internal cost, margin, overhead, labor-rate and supplier figures; a hit blocks creation | proposals tests |
| AI safety | server-side credentials only; refusal gate (chemical mixing/dilution, invented competitor/market data, permission bypass, arbitrary SQL, etc.); drafts require human approval; internal financials never in prompt context and scanned in output; adversarial evaluation endpoint | ai tests |
| Files | MIME allow-list with magic-byte checks for some types, 20 MB limit, SHA-256, optional external scanner hook; **unscanned files are hidden from customers** | proposals/portal tests |
| Data lifecycle | tenant export, verified restore into a new tenant, owner-initiated deletion with confirmation, platform purge of closed tenants only | dataops tests (Scenario 10) |
| Secrets | none in source; `SITEBID_ENC_KEY` required in production; AI/provider keys read from environment on the server | `.env.example` contains no values; ZIP scanned (see QA report) |

## Threat model (STRIDE-oriented, abbreviated)
| Threat | Asset | Mitigation | Residual risk |
|---|---|---|---|
| Spoofing: credential stuffing, session theft | accounts | scrypt, lockout, rate limits, HttpOnly/SameSite cookies, MFA optional | MFA is not enforced by policy; no passkeys; no breach-password check |
| Tampering: editing another tenant's rows by guessing ids | tenant data | principal-derived tenant filter, composite FKs, triggers, tests | SQLite has no row-level security; a code defect in a new route could bypass the filter — review every new route |
| Tampering: silent change of rates/financial assumptions | pricing | rate versions immutable; estimate versions hash-locked; audit chain; closed-period triggers | DB-level administrator can still edit the file (detectable via audit-chain verification only for audited paths) |
| Repudiation | actions | audit log with actor/IP/request id | log lives in the same DB; ship to an external immutable store in production |
| Information disclosure: internal margins in customer documents | proposals | projection + privacy scan + tests | scan is pattern/figure based; a novel free-text leak typed by a user into a customer-facing field could pass |
| Information disclosure: cross-tenant via search/export/AI | all | tenant-filtered queries; AI context is built from the caller's tenant only | no formal verification |
| Denial of service | availability | rate limits, body caps, 413 handling | single process; no WAF, no distributed rate limit; not load-tested beyond the local perf script |
| Elevation: custom role granting more than the creator | RBAC | escalation refused (tested); API-key scope ⊂ creator | — |
| SSRF via webhooks / integrations | internal network | https + public host check at create and at delivery | DNS rebinding not specifically handled |
| Malicious uploads | files | allow-list, size limit, hidden until scanned (when scanner configured) | no scanner bundled; if `SITEBID_SCANNER_CMD` is unset files are not scanned and are treated accordingly (see limitations) |
| Supply chain | build | API/engine have zero third-party runtime dependencies | web bundle depends on react/react-dom/esbuild; `npm audit` not run (offline) |
| Data loss | backups | verified export/restore; SQLite file can be copied (WAL checkpoint) | no automated backup schedule; restore tested in-process, not on a different host |

## Not done / needs review before real customer data
Independent penetration test; dependency audit; secrets-management integration; encryption at rest of the SQLite file and uploads (use disk/volume encryption); log shipping; formal privacy review (retention schedule, DPA, subject-request process — export/deletion tools exist but no legal process is provided); passkeys; enforced MFA policy; load and soak tests; PostgreSQL port with row-level security.
