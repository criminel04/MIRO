# Integration setup

> **Note (3.1):** written for 3.0 and only partly refreshed. Where it disagrees with `FEATURE_COMPLETION_MATRIX_3.1.md`, `KNOWN_LIMITATIONS_3.1.md` or `docs/BILLING.md`, those win.

**Provider documentation was NOT reviewed in this build.** The directive requires re-checking official API documentation, pricing, regional eligibility, rate limits and terms before implementing any external integration. No external provider integration was built, so that research was not performed; every provider row reports `docs_verified: false`. Do the research below before writing an adapter. Nothing here is a statement about any provider's current capabilities.

| Provider | Status in this build | Label | To activate |
|---|---|---|---|
| Public REST API + OpenAPI | `GET /api/v1/openapi.json` generated from the route table (`docs/openapi.json`); API keys with scopes | COMPLETE (tested) | Create a key in Admin → API keys; send `Authorization: Bearer sbk_…` |
| Signed webhooks | HMAC-SHA256 `X-SiteBid-Signature: t=<ts>,v1=<hex>` over `"<ts>.<body>"`, retry with backoff, dead letter, manual retry, secret rotation, https/public-host only | COMPLETE (tested against a local receiver) | Admin → Integrations → add subscription; verify signature and reject old timestamps |
| Email | Sandbox adapter: messages recorded, never sent | MOCK ONLY | Implement an SMTP/provider adapter; check provider docs, sender-domain verification, limits |
| AI language model | Mock provider; OpenAI-compatible adapter via `SITEBID_AI_API_KEY/BASE_URL/MODEL` (server env only) | MOCK ONLY / ADAPTER READY (never run against a live provider) | Set env vars, `SITEBID_AI_MOCK=0`, run the safety evaluation endpoint and review outputs before enabling agents |
| E-signature | Interface only | NOT IMPLEMENTED (interface) | Choose a provider; needs account, identity/legal configuration, callbacks, tests |
| Maps / geocoding / ETA | Interface only; no data produced | NOT IMPLEMENTED | Needs provider key, billing, terms review (caching/attribution rules) |
| Satellite / aerial measurement | Interface only | NOT IMPLEMENTED | Needs licensed imagery, accuracy validation; must not be shown as functional before |
| Stripe / other payments | none | NOT IMPLEMENTED | Needs legal business set-up, tax config, webhook idempotency tests |
| QuickBooks / Xero | none (CSV exports exist) | NOT IMPLEMENTED | OAuth app registration; map chart of accounts |
| SMS, calendar, cloud storage, Zapier/Make | none (webhooks + REST API can be used by Zapier/Make-style tools; not tested with them) | NOT IMPLEMENTED | — |
| Malware scanner | Hook `SITEBID_SCANNER_CMD` | ADAPTER READY (hook code only; not exercised by any test) | Install e.g. ClamAV and point the hook at it |

## Per-provider record template (complete before building any adapter)
Official documentation URL · API capabilities · authentication method · pricing · regional availability · commercial-use restrictions · rate limits · data sent · data returned · failure behaviour · required credentials · date reviewed.

Rule kept throughout the code: an integration is never shown as connected unless a credential check succeeded, and no external action is reported as successful unless the provider confirmed it.
