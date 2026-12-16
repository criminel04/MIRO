import { RESOURCES } from './schema.ts';

export const ACTIONS = ['read', 'write', 'delete'] as const;
/** Special (non-CRUD) permissions. */
export const SPECIAL_PERMISSIONS = [
  'estimates:calculate', 'estimates:approve', 'contracts:approve_change', 'estimates:view_costs', 'proposals:send', 'proposals:approve', 'contracts:analyze',
  'jobs:complete', 'learning:adopt', 'finance:record_payment', 'finance:view_profit', 'workflows:run', 'ai:use', 'ai:approve', 'ai:configure',
  'admin:users', 'admin:roles', 'admin:audit', 'admin:settings', 'admin:api_keys', 'admin:integrations', 'data:export', 'data:restore',
  'reports:view', 'search:global', 'sync:push', 'portal:manage', 'demo:reset', 'documents:view_confidential',
] as const;

export const ALL_PERMISSIONS: string[] = [
  ...RESOURCES.flatMap((r) => ACTIONS.map((a) => `${r.name}:${a}`)),
  ...SPECIAL_PERMISSIONS,
];
export const MODULES = [...new Set(RESOURCES.map((r) => r.module))];
const resIn = (mods: string[]) => RESOURCES.filter((r) => mods.includes(r.module)).map((r) => r.name);
const rd = (mods: string[]) => resIn(mods).map((n) => `${n}:read`);
const wr = (mods: string[]) => resIn(mods).flatMap((n) => [`${n}:read`, `${n}:write`, `${n}:delete`]);
const some = (names: string[], acts: string[]) => names.flatMap((n) => acts.map((a) => `${n}:${a}`));

export interface SystemRole { key: string; name: string; description: string; perms: string[]; }
const ADMIN_SPECIAL = ['admin:users', 'admin:roles', 'admin:audit', 'admin:settings', 'admin:api_keys', 'admin:integrations', 'data:export', 'data:restore', 'demo:reset'];
const ALL_BUT_RESTORE = ALL_PERMISSIONS.filter((p) => p !== 'data:restore');

export const SYSTEM_ROLES: SystemRole[] = [
  { key: 'owner', name: 'Owner', description: 'Full control of the workspace including restore and demo reset.', perms: [...ALL_PERMISSIONS] },
  { key: 'super_admin', name: 'Super Administrator', description: 'Everything except destructive restore.', perms: ALL_BUT_RESTORE },
  { key: 'company_admin', name: 'Company Administrator', description: 'Manages users, roles, settings and data.', perms: ALL_BUT_RESTORE.filter((p) => p !== 'demo:reset') },
  { key: 'branch_manager', name: 'Branch Manager', description: 'Runs one branch end-to-end (data limited to their branch).', perms: ['contracts:approve_change', ...wr(['crm', 'sites', 'catalog', 'estimating', 'proposals', 'contracts', 'operations', 'resources', 'documents', 'company']).filter((p) => !/^(branches|approval-rules|tags):(write|delete)/.test(p)), ...rd(['finance', 'analytics']), 'estimates:calculate', 'estimates:approve', 'estimates:view_costs', 'proposals:send', 'jobs:complete', 'reports:view', 'search:global', 'sync:push', 'finance:view_profit'] },
  { key: 'operations_manager', name: 'Operations Manager', description: 'Jobs, scheduling, crews, equipment and inventory.', perms: [...wr(['operations', 'resources']), ...rd(['company', 'sites', 'crm', 'catalog', 'contracts', 'documents']), ...some(['crews', 'crew-members', 'crew-availability', 'employees'], ['write']), 'jobs:complete', 'reports:view', 'search:global', 'sync:push', 'learning:adopt', 'workflows:run'] },
  { key: 'estimator', name: 'Estimator', description: 'Sites, estimates, bids and proposals.', perms: [...wr(['sites', 'estimating', 'proposals']), ...rd(['crm', 'catalog', 'contracts', 'documents']), ...some(['customers', 'contacts', 'documents', 'rfp-documents', 'rfp-requirements', 'evidence'], ['write']), 'estimates:calculate', 'estimates:view_costs', 'proposals:send', 'contracts:analyze', 'reports:view', 'search:global', 'ai:use'] },
  { key: 'sales_manager', name: 'Sales Manager', description: 'CRM, pipeline, proposals and win/loss analytics.', perms: ['contracts:approve_change', ...wr(['crm']), ...rd(['sites', 'estimating', 'proposals', 'contracts', 'catalog', 'analytics']), ...some(['estimates', 'proposals', 'proposal-options'], ['write']), 'estimates:approve', 'proposals:send', 'proposals:approve', 'reports:view', 'search:global', 'ai:use'] },
  { key: 'finance_manager', name: 'Finance Manager', description: 'Invoices, payments, expenses, budgets and profitability.', perms: [...wr(['finance']), ...rd(['crm', 'contracts', 'operations', 'resources', 'estimating', 'analytics', 'sites']), ...some(['suppliers', 'supplier-invoices', 'purchase-orders'], ['write']), 'finance:record_payment', 'finance:view_profit', 'estimates:view_costs', 'reports:view', 'search:global', 'data:export', 'estimates:approve'] },
  { key: 'accountant', name: 'Accountant', description: 'Records financial data; no operational editing.', perms: [...wr(['finance']), ...rd(['crm', 'contracts', 'operations', 'resources']), 'finance:record_payment', 'finance:view_profit', 'reports:view', 'search:global', 'data:export'] },
  { key: 'crew_supervisor', name: 'Crew Supervisor', description: 'Field jobs, time, actuals and quality.', perms: [...rd(['sites', 'catalog', 'company']), ...some(['jobs', 'work-orders', 'work-order-tasks', 'time-entries', 'job-actuals', 'job-zone-actuals', 'job-incidents', 'job-quality-inspections', 'customer-signoffs', 'evidence', 'documents', 'equipment-usage', 'inventory-movements', 'zones', 'zone-measurements'], ['read', 'write']), 'jobs:complete', 'search:global', 'sync:push', 'ai:use'] },
  { key: 'field_technician', name: 'Field Technician', description: 'Assigned jobs, time capture and photos only.', perms: [...some(['jobs', 'work-orders', 'work-order-tasks', 'properties', 'zones', 'buildings', 'equipment', 'job-assignments', 'documents', 'customers', 'contacts'], ['read']), ...some(['time-entries', 'job-zone-actuals', 'job-incidents', 'evidence', 'equipment-usage'], ['read', 'write']), 'sync:push'] },
  { key: 'inventory_manager', name: 'Inventory Manager', description: 'Stock, suppliers, purchasing and chemicals records.', perms: [...wr(['resources']), ...rd(['operations', 'company']), 'reports:view', 'search:global'] },
  { key: 'customer_support', name: 'Customer Support', description: 'Customers, tickets and communications.', perms: [...wr(['crm']).filter((p) => !p.startsWith('leads:') && !p.startsWith('opportunities:') && !p.startsWith('pipeline')), ...rd(['sites', 'contracts', 'operations', 'finance', 'proposals']), 'search:global', 'ai:use', 'portal:manage'] },
  { key: 'auditor', name: 'Read-Only Auditor', description: 'Read access to everything including the audit log; cannot change anything.', perms: [...RESOURCES.map((r) => `${r.name}:read`), 'admin:audit', 'reports:view', 'search:global', 'data:export', 'estimates:view_costs', 'finance:view_profit'] },
  { key: 'customer_portal', name: 'Customer (portal)', description: 'External customer user: only the portal endpoints, only their own organisation.', perms: [] },
];
export function permissionsForRole(key: string): string[] { return SYSTEM_ROLES.find((r) => r.key === key)?.perms ?? []; }
export function describePermissions() {
  return { actions: ACTIONS, resources: RESOURCES.map((r) => ({ name: r.name, module: r.module })), special: SPECIAL_PERMISSIONS };
}
