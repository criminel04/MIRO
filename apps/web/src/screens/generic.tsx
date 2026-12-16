import { useEffect, useState } from 'react';
import { del, get, patch, post, qs } from '../api.ts';
import { Btn, Card, Empty, ErrorBox, Field, Modal, Skeleton, Status, Table, useAsync, useToast } from '../ui.tsx';
import { date, dateTime, label, money, num } from '../format.ts';
import { useMe } from '../session.tsx';

let metaCache: any[] | null = null;
export const loadMeta = async () => (metaCache ??= (await get('/meta/resources')).data);
export const refName = (r: any) => r.name ?? r.number ?? r.full_name ?? r.title ?? r.sku ?? r.subject ?? String(r.id).slice(0, 8);
const MONEY = /(cost|price|amount|total|subtotal|tax|value|threshold_cents|charge|fee|salary)$/;

export function RefSelect({ res, value, onChange, filter }: { res: string; value: any; onChange: (v: string) => void; filter?: Record<string, string> }) {
  const { data } = useAsync(() => get(`/${res}${qs({ limit: 200, ...Object.fromEntries(Object.entries(filter ?? {}).map(([k, v]) => ['f_' + k, v])) })}`).then((r) => r.data as any[]).catch(() => []), [res, JSON.stringify(filter)]);
  return <select value={value ?? ''} onChange={(e: any) => onChange(e.target.value)}><option value="">— none —</option>{(data ?? []).map((r) => <option key={r.id} value={r.id}>{refName(r)}</option>)}</select>;
}
export function FormFields({ cols, values, set, skip = [], errors = {} }: any) {
  return <div className="grid2">{cols.filter((c: any) => !skip.includes(c.name)).map((c: any) => {
    const v = values[c.name] ?? ''; const id = 'f_' + c.name; const lbl = label(c.name.replace(/_id$/, '')) + (c.required ? ' *' : '');
    let input;
    if (c.kind === 'enum') input = <select id={id} value={v} onChange={(e: any) => set(c.name, e.target.value)}><option value="">{c.required ? 'Select…' : '— none —'}</option>{c.enum.map((x: string) => <option key={x}>{x}</option>)}</select>;
    else if (c.kind === 'ref') input = <RefSelect res={c.ref} value={v} onChange={(x) => set(c.name, x)} />;
    else if (c.kind === 'bool') input = <input id={id} type="checkbox" checked={!!v && v !== '0'} onChange={(e: any) => set(c.name, e.target.checked ? 1 : 0)} />;
    else if (c.kind === 'date') input = <input id={id} type="date" value={v} onChange={(e: any) => set(c.name, e.target.value)} />;
    else if (c.kind === 'int' || c.kind === 'num') input = <input id={id} type="number" step={c.kind === 'int' ? 1 : 'any'} value={v} onChange={(e: any) => set(c.name, e.target.value === '' ? undefined : Number(e.target.value))} />;
    else if (c.kind === 'json') input = <textarea id={id} rows={3} value={typeof v === 'string' ? v : JSON.stringify(v)} onChange={(e: any) => set(c.name, e.target.value)} />;
    else input = <input id={id} type="text" value={v} onChange={(e: any) => set(c.name, e.target.value)} />;
    return <Field key={c.name} id={id} label={lbl} error={errors[c.name]} hint={MONEY.test(c.name) && c.kind === 'int' ? 'Enter minor units (e.g. cents)' : undefined}>{input}</Field>;
  })}</div>;
}
const SYSTEM = new Set(['id', 'tenant_id', 'version', 'created_at', 'updated_at', 'created_by', 'deleted_at']);
export function ResourceScreen({ name }: { name: string }) {
  const toast = useToast(); const { me } = useMe();
  const meta = useAsync(loadMeta, []); const r = meta.data?.find((x: any) => x.name === name);
  const [q, setQ] = useState(''); const [offset, setOffset] = useState(0); const [edit, setEdit] = useState<any>(null);
  useEffect(() => { setOffset(0); setQ(''); }, [name]);
  const list = useAsync(() => get(`/${name}${qs({ q, offset, limit: 25 })}`), [name, q, offset]);
  if (meta.loading) return <Skeleton />; if (meta.error) return <ErrorBox e={meta.error} retry={meta.reload} />;
  if (!r) return <Empty title="Not available" hint="This section does not exist or your role cannot view it." />;
  const cols = r.cols.filter((c: any) => !['json'].includes(c.kind)).slice(0, 6);
  const rows = list.data?.data ?? []; const total = list.data?.page?.total ?? 0;
  const cell = (row: any, c: any) => { const v = row[c.name]; if (v == null || v === '') return '—'; if (c.name === 'status' || c.kind === 'enum') return <Status s={v} />; if (c.kind === 'bool') return v ? 'Yes' : 'No'; if (c.kind === 'ts') return dateTime(v); if (c.kind === 'date') return date(v); if (c.kind === 'int' && MONEY.test(c.name)) return money(v); if (c.kind === 'num') return num(v, 2); if (c.kind === 'ref') return <span className="mono">{String(v).slice(0, 8)}</span>; return String(v); };
  return <div className="stack">
    <div className="row between wrap gap"><div><h1>{label(name)}</h1><p className="muted">{label(r.module)} · {total} record{total === 1 ? '' : 's'}</p></div>
      <div className="row gap">{r.search && <input className="search-in" type="search" placeholder="Search…" aria-label={`Search ${name}`} value={q} onChange={(e: any) => { setQ(e.target.value); setOffset(0); }} />}{r.can_write && <Btn kind="primary" onClick={() => setEdit({})}>New</Btn>}</div></div>
    <Card pad={false}>{list.loading && !list.data ? <div className="card-b"><Skeleton /></div> : list.error ? <div className="card-b"><ErrorBox e={list.error} retry={list.reload} /></div> :
      <Table cols={[...cols.map((c: any) => ({ k: c.name, h: label(c.name.replace(/_id$/, '')), r: (row: any) => cell(row, c) }))]} rows={rows} onRow={r.can_write ? (row: any) => setEdit(row) : undefined} empty={`No ${label(name).toLowerCase()} yet.`} />}
      <div className="pager row between"><span className="muted">{total ? `${offset + 1}–${Math.min(offset + 25, total)} of ${total}` : ''}</span><div className="row gap"><Btn disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>Previous</Btn><Btn disabled={offset + 25 >= total} onClick={() => setOffset(offset + 25)}>Next</Btn></div></div></Card>
    {edit && <EditModal r={r} row={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload(); toast('Saved'); }} />}
  </div>;
}
function EditModal({ r, row, onClose, onSaved }: any) {
  const [v, setV] = useState<any>({ ...row }); const [busy, setBusy] = useState(false); const [err, setErr] = useState<any>(null); const isNew = !row.id;
  const set = (k: string, x: any) => setV((s: any) => ({ ...s, [k]: x }));
  const save = async () => { setBusy(true); setErr(null); try { const body: any = {}; for (const c of r.cols) if (v[c.name] !== undefined && v[c.name] !== '' && (isNew || v[c.name] !== row[c.name])) body[c.name] = c.kind === 'json' && typeof v[c.name] === 'string' ? JSON.parse(v[c.name]) : v[c.name]; if (isNew) await post(`/${r.name}`, body); else await patch(`/${r.name}/${row.id}`, { ...body, version: row.version }); onSaved(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const remove = async () => { if (!confirm('Delete this record?')) return; setBusy(true); try { await del(`/${r.name}/${row.id}`); onSaved(); } catch (e) { setErr(e); setBusy(false); } };
  return <Modal title={`${isNew ? 'New' : 'Edit'} ${label(r.name).toLowerCase()}`} onClose={onClose} wide>
    {err && <ErrorBox e={err} />}<FormFields cols={r.cols} values={v} set={set} />
    <div className="row between" style={{ marginTop: 16 }}><div>{!isNew && r.can_delete && <Btn kind="danger" onClick={remove}>Delete</Btn>}</div><div className="row gap"><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>Save</Btn></div></div>
  </Modal>;
}
const isMoneyKey = (k: string) => /(cost|price|amount|total|profit|revenue|bid|value|invoiced|paid|balance|outstanding)/i.test(k) && !/(per|pct|margin|ppm|count|rate|ratio)/i.test(k);
export const fmtAuto = (k: string, v: any) => v == null ? '—' : typeof v === 'number' ? (isMoneyKey(k) && Number.isInteger(v) ? money(v) : /(margin|pct|Ratio$|_ratio|share)/.test(k) && Math.abs(v) <= 2 ? `${(v * 100).toFixed(1)}%` : /ppm/i.test(k) ? `${(v / 10000).toFixed(2)}%` : num(v, 2)) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? JSON.stringify(v) : String(v);
export function AutoTable({ rows, skip = [] }: { rows: any[]; skip?: string[] }) { if (!rows?.length) return <Empty title="No rows" />; const keys = Object.keys(rows[0]).filter((k) => !skip.includes(k) && typeof rows[0][k] !== 'object'); return <Table cols={keys.map((k) => ({ k, h: label(k), right: typeof rows[0][k] === 'number', r: (r: any) => fmtAuto(k, r[k]) }))} rows={rows} />; }
export function KV({ data, skip = [] }: { data: Record<string, any>; skip?: string[] }) { return <dl className="kv">{Object.entries(data).filter(([k, v]) => !skip.includes(k) && v !== null && typeof v !== 'object').map(([k, v]) => <div key={k}><dt>{label(k)}</dt><dd>{fmtAuto(k, v)}</dd></div>)}</dl>; }
