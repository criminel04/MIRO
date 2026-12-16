# Platform owner guide — SITEBID PRO 3.1

The owner console is for the person who runs the SaaS. It lives at `#/owner` in the same web app but is a separate shell (indigo theme, purple ribbon). **Hiding the link is not the protection**: every `/api/v1/platform/*` request is checked on the server for `is_platform_admin`, an MFA-enrolled account and an MFA-verified session. Customers who open the URL see nothing, and their API calls get 403 (tested).

## 1. Provisioning the first owner (no backdoors)
There is deliberately no public way to become an owner and no default credential.
1. Register an ordinary account in the app (or let `seed-cli` create it).
2. On the server: `SITEBID_SEED_PASSWORD='<long password>' node apps/api/src/seed-cli.ts --platform-admin you@example.com` (Docker: `docker compose exec app node apps/api/src/seed-cli.ts --platform-admin you@example.com`). This sets the flag directly in the database; the password variable is read from the environment and never printed.
3. Sign in, open `#/owner`. You are held at the **MFA gate** until you enrol an authenticator (TOTP) and enter a code. **Save the recovery codes shown once** (each works once; they are stored hashed). The session becomes MFA-verified.
4. Owner sessions expire after 30 minutes of inactivity (`SITEBID_OWNER_IDLE_MINUTES`).

## 2. Screens
| Screen | What it does | Notes |
|---|---|---|
| **Executive overview** | Workspace counts by status, registrations (30 d), users, churn/retention/conversion, MRR, workspace-growth and plan-distribution charts, feature adoption, platform health, recent admin activity | Demo workspaces are excluded and counted separately. **Churn, retention, conversion and MRR show "Not available/Not enough data" until real provider-backed subscriptions exist** — never invented. Feature adoption comes only from workspaces that opted in to usage analytics. |
| **Tenants** | Search, filter, sort, paginate; drawer with usage vs plan limits (users, properties, storage, AI), subscription, feature flags, account history; **Suspend / Reactivate** (reason recorded), **Extend trial** (1–90 days), **Close workspace** (type the slug + reason) | Closing blocks all users but keeps data. Permanent deletion is a separate confirmed purge (`POST /platform/tenants/:id/purge`, closed tenants only, slug confirmation) — not exposed as a one-click button. |
| **Plans & subscriptions** | Create/edit plans: limits, trial days, AI allowance, **stored** monthly/annual price + currency; list subscriptions | **Prices are stored only; nothing is charged.** A downgrade that would breach limits is refused unless forced (audited). |
| **Billing & finance** | Payment transactions (CSV export), webhook events, reconciliation, provider status | Banner: "No live payment provider is connected". Sandbox rows are labelled and excluded from every revenue figure. See `docs/BILLING.md`. |
| **Platform** | Maintenance mode (message to customers; owners and health checks keep working), registration open/closed, API/job/integration monitoring (in-memory for this process since start) | Metrics are not persisted and not aggregated across instances. |
| **Security** | Alerts (acknowledge), sign-in events incl. failures, audit-log search (metadata only), owner account: MFA state, recovery codes left, regenerate codes, active sessions, **revoke other sessions** | Retention: `POST /platform/retention/run`, window set by the `security_retention_days` setting (30–3650). |
| **Support** | Ticket list/filter, detail drawer, status/priority, replies, **internal notes** (checkbox; never returned to customers — tested) | Customers open tickets in Administration → Support. |
| **Content** | Announcements, help articles, release notes, broadcast notification to all workspaces | Broadcasts require a confirmation dialog. |
| **AI provider** | Provider configuration state, **Run live health check**, per-workspace usage | Label is `UNAVAILABLE`, `MOCK ONLY`, `CONFIGURED - not yet verified` or `LIVE - verified` (only after a successful check against the currently configured provider/model). The API key is never shown. |

## 3. Every privileged action is audited
Suspensions, plan changes, flag toggles, closures, settings, owner security actions and ticket replies write to the hash-chained audit log with actor, IP and a reason where one is required. Search it under Security → Audit.

## 4. Operating checklist
* Keep `SITEBID_ENC_KEY` and database credentials in a secret manager; they are not in backups or the ZIP.
* Run `scripts/backup.sh` nightly and test `scripts/backup-verify.sh` (see `DEPLOYMENT_GUIDE_3.1.md`).
* Review open security alerts and failed sign-ins daily; revoke other sessions after using a shared machine.
* Before enabling any paid plan, complete the conditions in `docs/BILLING.md`.
