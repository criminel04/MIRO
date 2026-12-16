# Customer user guide (3.1)

## Getting started
1. **Create a workspace** on the sign-in page ("Create a new company workspace"): company, your name, email, a password of 12+ characters with upper case, lower case and a digit. Your workspace is private to your company.
2. **Onboarding checklist** on the Dashboard walks through region/units, rates, first customer/property, first estimate. "Load fictional demo workspace" creates clearly labelled sample data (it is never mixed with real data and can be reset).
3. **Language and theme**: the language selector (English, Français, Deutsch, Español, العربية) is in the top bar and on the sign-in page; Arabic switches the layout to right-to-left. The moon/sun button switches light and dark.

## Core workflow
Lead → Opportunity → Customer/Property → Site inspection → **Estimate** (the deterministic calculation engine prices labour, materials, equipment, travel and overhead per zone; "Explain" shows the calculation trace and "Sensitivity" shows how price responds to inputs) → **Bid Advisor** (health verdict and advisory suggestions; advice never changes your rates) → **Proposal** (customer-facing; internal costs and margins are never shown) → **Contract** (multi-property allocation, multi-year projections, renewals) → **Job** (work orders, checklists, crews, time entries, actuals) → **Invoice and payment records** (payment *records*: the platform does not process card payments) → **Analytics**.

## Analytics (Overview → Analytics)
Five tabs: Financial, Sales, Operations, Estimating, Customers. Choose Today, 7 days, 30 days, 90 days, 12 months or a custom range; each KPI shows the previous-period comparison, a basis tag (Actual / Estimated / Projected / Simulated) and its sample size (n). Rates (win rate, on-time, retention) are withheld below 10 observations and say so. The revenue forecast appears only when there are at least 12 months of history with enough non-zero months and a statistically significant trend; otherwise it says why it is withheld. Every chart has a **Table** view (accessible alternative) and **CSV** export; clicking a mark opens the underlying records. "Include test payments" is off by default.

## AI assistant
AI features work only when the platform operator has connected and verified a provider and your workspace administrator has given consent in Workspace settings → AI. Until then the screens say "unavailable" or "mock only". AI drafts go to an **approval queue**; nothing the AI writes is sent or saved as a fact without a person approving it, and calculations always come from the calculation engine, not the AI.

## Team, roles and security
Administration → Team & roles. Turn on two-factor authentication (authenticator app) under your account; keep the recovery codes safe. Sessions expire after inactivity (default 8 hours; administrators can shorten it). Suspicious sign-ins create alerts.

## Offline field use
The Field screen works offline on a phone; changes are queued on the device and synced when you reconnect. If someone changed the same record meanwhile, you see a visible conflict to resolve — nothing is silently overwritten.

## Support
Administration → Support creates a ticket to the platform operator. Internal notes written by the operator are never shown to you.
