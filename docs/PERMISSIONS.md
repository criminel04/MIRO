# Roles and permissions

15 system roles (14 staff roles + the external customer-portal role) plus unlimited custom roles per workspace. 335 permissions exist (read/write/delete per resource + special permissions). Generated from `apps/api/src/rbac.ts`.

| role | key | permissions | description |
|---|---|---|---|
| Owner | owner | 335 | Full control of the workspace including restore and demo reset. |
| Super Administrator | super_admin | 334 | Everything except destructive restore. |
| Company Administrator | company_admin | 333 | Manages users, roles, settings and data. |
| Branch Manager | branch_manager | 251 | Runs one branch end-to-end (data limited to their branch). |
| Operations Manager | operations_manager | 124 | Jobs, scheduling, crews, equipment and inventory. |
| Estimator | estimator | 97 | Sites, estimates, bids and proposals. |
| Sales Manager | sales_manager | 69 | CRM, pipeline, proposals and win/loss analytics. |
| Finance Manager | finance_manager | 82 | Invoices, payments, expenses, budgets and profitability. |
| Accountant | accountant | 62 | Records financial data; no operational editing. |
| Crew Supervisor | crew_supervisor | 61 | Field jobs, time, actuals and quality. |
| Field Technician | field_technician | 22 | Assigned jobs, time capture and photos only. |
| Inventory Manager | inventory_manager | 64 | Stock, suppliers, purchasing and chemicals records. |
| Customer Support | customer_support | 56 | Customers, tickets and communications. |
| Read-Only Auditor | auditor | 108 | Read access to everything including the audit log; cannot change anything. |
| Customer (portal) | customer_portal | 0 | External customer user: only the portal endpoints, only their own organisation. |
