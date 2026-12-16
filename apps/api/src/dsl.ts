/** Tiny schema DSL: "name:kind[(arg)][!][=default]". kinds: text int num bool date ts json enum ref */
export type Kind = 'text' | 'int' | 'num' | 'bool' | 'date' | 'ts' | 'json' | 'enum' | 'ref';
export interface Col { name: string; kind: Kind; required: boolean; enumValues?: string[]; ref?: string; def?: string; }
export interface Resource {
  name: string;               // API path segment and permission prefix
  table: string;
  module: string;             // permission/UI grouping
  cols: Col[];
  search: string[];
  soft: boolean;              // soft delete (deleted_at)
  branchScoped: boolean;      // rows carry branch_id and Branch Manager sees own branch only
  immutable: boolean;         // no update/delete through API (append-only or versioned)
  noDelete: boolean;
  tenantOwned: boolean;
  unique?: string[][];        // extra unique constraints (tenant_id is prepended automatically)
  customerVisible?: boolean;  // may be exposed to portal users via portal endpoints
}
export function parseCol(s: string): Col {
  const m = /^([a-z_0-9]+):([a-z]+)(?:\(([^)]*)\))?(!)?(?:=(.*))?$/.exec(s);
  if (!m) throw new Error('bad column spec: ' + s);
  const [, name, kind, arg, bang, def] = m;
  const c: Col = { name: name!, kind: kind as Kind, required: !!bang };
  if (kind === 'enum') c.enumValues = arg!.split('|');
  if (kind === 'ref') c.ref = arg!;
  if (def !== undefined) c.def = def;
  return c;
}
export interface Opts { search?: string[]; soft?: boolean; branch?: boolean; immutable?: boolean; noDelete?: boolean; unique?: string[][]; portal?: boolean; }
export function res(name: string, module: string, cols: string[], o: Opts = {}): Resource {
  return { name, table: name.replace(/-/g, '_'), module, cols: cols.map(parseCol), search: o.search ?? [], soft: o.soft ?? false, branchScoped: o.branch ?? false, immutable: o.immutable ?? false, noDelete: o.noDelete ?? false, tenantOwned: true, unique: o.unique, customerVisible: o.portal };
}
