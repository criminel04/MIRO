# Security audit — SITEBID PRO 3.1 Enterprise

## Status in one paragraph
This is a **self-review by the development team** of the code as it stands, backed by automated tests that exist in this repository. It is **not** a penetration test, **not** an independent assessment, and **no compliance or certification (SOC 2, ISO 27001, GDPR, PCI, etc.) is claimed or implied.** The full threat table with the test that covers each row is in `docs/THREAT_MODEL.md`; this file summarises the review, the results and the open gaps.

## What was reviewed
Authentication and sessions, authorization (customer/portal/API key/platform owner), MFA, CSRF, XSS, SQL injection, SSRF, uploads and storage, API keys, webhooks, rate limiting, password reset, tenant isolation, exports, deletion, audit log, secret handling, AI prompt-injection and tool authorization, owner-console exposure, forwarded-IP trust.

## Controls found in code and the evidence
| Area | Control | Evidence |
|---|---|---|
| Passwords | scrypt, policy (upper/lower/digit, length), generic login errors, lockout/throttle | `security.test.ts`, `security31.test.ts` |
| Sessions | HttpOnly + SameSite cookie, Secure in production, idle timeout (owner 30 min, tenant 480 min default, configurable), revocation, revoke-other-sessions | `security31.test.ts` |
| MFA | TOTP, hashed one-time recovery codes; **mandatory for all `/platform/*` routes** (enrolled and verified in the current session) | `owner.test.ts`, `security31.test.ts`, e2e owner MFA gate |
| Owner isolation | `platform` route class checked server-side; `is_platform_admin` set only by the server-side CLI; public registration cannot set it; customers get 403 and the UI shows no owner link; no impersonation feature; privileged actions audited | `owner.test.ts`, `platform.test.ts`, e2e "customer cannot see owner UI / API 403" |
| Tenant isolation | tenant_id on tables, composite tenant FKs, every query scoped to principal, tenant-prefixed storage keys; analytics and AI context scoped to the caller | cross-tenant tests on SQLite and real PostgreSQL; e2e with 2 tenants + owner |
| CSRF | `X-SB-CSRF` required on cookie-authenticated mutations | `security.test.ts` |
| XSS | React escaping, CSP `script-src 'self'`, no raw HTML injection, nosniff/attachment on served files | `security.test.ts`, e2e no console errors |
| SQL injection | parameterised queries; LIKE wildcards escaped | `security.test.ts` |
| SSRF | webhook targets block private/loopback ranges; AI base URL must be https with no embedded credentials | `automation.test.ts`, `aiprovider.test.ts` |
| Uploads | type/size validation, optional scanner hook, key must be `<tenant>/<doc>.<ext>` | `dataplane.test.ts`, `storage.test.ts` |
| Webhooks / billing | HMAC signature verification, `(provider,event_id)` idempotency, sandbox flag, no fake success | `owner.test.ts` |
| AI | server-side key, injection scans on input/data/output, untrusted-data framing, caller-permission tool scopes, no write path from the model to the database, approval queue, usage logging, per-tenant consent and limits | `ai.test.ts`, `aiprovider.test.ts` |
| Audit | hash-chained log with chain verification | `core.test.ts` |
| Secrets | only from environment; startup refuses production without encryption key; ZIP scanned for secret patterns (result in `FINAL_QA_REPORT_3.1.md`) | release checklist |
| Proxy trust | X-Forwarded-For ignored unless `SITEBID_TRUST_PROXY=N` | `security31.test.ts` |

## Open gaps (not mitigated)
1. **No TLS between the app and PostgreSQL** (own client). Keep the DB on loopback or a private network.
2. **Own PostgreSQL client**, written in this project, not a maintained driver: it has had no external review or fuzzing. This is a security-relevant risk in itself.
3. **Rate limiting and AI hourly counters are in process memory**: not shared across instances, reset on restart.
4. **No dependency vulnerability scan** was possible (network off). Run `npm audit` and an image scan in CI.
5. No WAF / DDoS protection, no per-tenant encryption keys, no field-level encryption of business data; at-rest encryption depends on host/volume.
6. No SSO, SAML, passkeys; MFA is TOTP only.
7. **No email provider is connected in this build.** The password-reset endpoint stores a hashed single-use token (1 day expiry) but nothing delivers it; the raw token is only returned when the development-only variable `SITEBID_DEV_EXPOSE_TOKENS=1` is set (never set it in production). Until a mail adapter is added, password recovery for customers is not a working self-service flow.
8. Docker, reverse proxy hardening headers and systemd unit were **not executed**.
9. AI provider and S3 adapters never ran against live services, so their TLS/auth behaviour is untested end to end.
10. No independent review of the TOTP, SCRAM or SigV4 implementations beyond published test vectors (SigV4 vector tested).

## Conclusion
The implemented controls are tested and the tests pass on SQLite and real PostgreSQL. That is evidence of **absence of the specific tested failures**, not proof of security. Before exposing an instance to the internet, commission an independent penetration test and close gaps 1–4.
