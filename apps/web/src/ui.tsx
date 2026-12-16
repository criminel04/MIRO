import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { ApiError } from './api.ts';

const ICONS: Record<string, string> = {
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2', home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', users: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0', map: 'M9 3l6 2 6-2v16l-6 2-6-2-6 2V5zM9 3v16M15 5v16', calc: 'M5 3h14v18H5zM8 7h8M8 12h2M12 12h2M16 12h0M8 16h2M12 16h2M16 16h0', file: 'M6 3h9l4 4v14H6zM14 3v5h5', brief: 'M3 8h18v12H3zM9 8V5h6v3', truck: 'M2 6h11v10H2zM13 9h5l3 3v4h-8zM6 19a1.5 1.5 0 1 0 0-.01M17 19a1.5 1.5 0 1 0 0-.01', box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10', dollar: 'M12 2v20M17 6H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H7', bolt: 'M13 2L4 14h7l-1 8 9-12h-7z', spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z', gear: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM3 12h3M18 12h3M12 3v3M12 18v3', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5', bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4', plus: 'M12 5v14M5 12h14', menu: 'M4 6h16M4 12h16M4 18h16', sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2', moon: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z', x: 'M6 6l12 12M18 6L6 18', chev: 'M9 6l6 6-6 6', wifi: 'M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0M12 20h0', camera: 'M4 7h3l2-3h6l2 3h3v13H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', shield: 'M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z', help: 'M9 9a3 3 0 1 1 4 3c-1 .6-1 1.4-1 2M12 18h0', check: 'M5 12l5 5 9-10', alert: 'M12 3l10 18H2zM12 10v5M12 18h0', play: 'M7 4l13 8-13 8z', pause: 'M7 4h3v16H7zM14 4h3v16h-3z',
};
export const Icon = ({ n, size = 18 }: { n: string; size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[n] ?? ICONS.help} /></svg>;

export function Btn({ children, kind = 'default', busy, ...p }: any) { return <button {...p} className={`btn ${kind} ${p.className ?? ''}`} disabled={p.disabled || busy} aria-busy={busy ? 'true' : undefined}>{busy ? <span className="spin" aria-hidden="true" /> : null}{children}</button>; }
export const Card = ({ title, actions, children, className = '', pad = true }: any) => <section className={`card ${className}`}>{(title || actions) && <header className="card-h"><h3>{title}</h3><div className="row gap">{actions}</div></header>}<div className={pad ? 'card-b' : ''}>{children}</div></section>;
export const Badge = ({ tone = 'neutral', children }: any) => <span className={`badge ${tone}`}>{children}</span>;
export const statusTone = (s: string) => /^(ok|active|paid|won|approved|completed|applied|clean|accepted|connected|done|resolved)$/i.test(s) ? 'good' : /^(warning|partial|pending|pending_approval|draft|in_review|on_hold|sent|trial|queued|open|scheduled|in_progress|prospect|new|sandbox)$/i.test(s) ? 'warn' : /^(critical|lost|rejected|void|overdue|failed|dead|cancelled|conflict|suspended|closed|infected|terminated|expired)$/i.test(s) ? 'bad' : 'neutral';
export const Status = ({ s }: { s: string }) => <Badge tone={statusTone(s)}>{String(s).replace(/_/g, ' ')}</Badge>;
export const Skeleton = ({ rows = 4 }: { rows?: number }) => <div className="skel" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="skel-row" style={{ width: `${90 - i * 9}%` }} />)}</div>;
export const Empty = ({ title, hint, action }: any) => <div className="empty"><div className="empty-ic"><Icon n="box" size={28} /></div><strong>{title}</strong>{hint && <p>{hint}</p>}{action}</div>;
export const ErrorBox = ({ e, retry }: { e: unknown; retry?: () => void }) => { const err = e as ApiError; return <div className="errbox" role="alert"><strong>{err?.status === 403 ? 'You do not have access to this.' : err?.status === 0 ? 'You are offline.' : 'Something went wrong.'}</strong><p>{(err as Error)?.message ?? String(e)}</p>{(err as ApiError)?.details?.findings && <pre>{JSON.stringify((err as ApiError).details.findings, null, 1)}</pre>}{retry && <Btn onClick={retry}>Try again</Btn>}</div>; };

export function useAsync<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [state, set] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true }); const n = useRef(0);
  const run = () => { const id = ++n.current; set((s: any) => ({ ...s, loading: true, error: undefined })); fn().then((data) => { if (id === n.current) set({ data, loading: false }); }, (error) => { if (id === n.current) set({ error, loading: false }); }); };
  useEffect(run, deps); return { ...state, reload: run };
}

const ToastCtx = createContext<(m: string, tone?: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastHost({ children }: any) {
  const [items, set] = useState<{ id: number; m: string; tone: string }[]>([]);
  const push = (m: string, tone = 'good') => { const id = Date.now() + Math.random(); set((a: any[]) => [...a, { id, m, tone }]); setTimeout(() => set((a: any[]) => a.filter((x) => x.id !== id)), 4500); };
  return <ToastCtx.Provider value={push}>{children}<div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.tone}`}>{t.m}</div>)}</div></ToastCtx.Provider>;
}

export function Modal({ title, onClose, children, wide }: any) {
  const ref = useRef<HTMLDivElement>(null); const prev = useRef<Element | null>(null);
  useEffect(() => { prev.current = document.activeElement; const el = ref.current!; const f = el.querySelector<HTMLElement>('input,select,textarea,button'); f?.focus(); const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === 'Tab') { const all = [...el.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input,select,textarea,[tabindex="0"]')]; if (!all.length) return; const first = all[0]!, last = all[all.length - 1]!; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } } }; document.addEventListener('keydown', key); return () => { document.removeEventListener('keydown', key); (prev.current as HTMLElement | null)?.focus?.(); }; }, []);
  return <div className="modal-bg" onMouseDown={(e: any) => e.target === e.currentTarget && onClose()}><div ref={ref} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}><header className="card-h"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon n="x" /></button></header><div className="card-b">{children}</div></div></div>;
}
export const Field = ({ label, hint, error, children, id }: any) => <label className="field" htmlFor={id}><span className="lbl">{label}</span>{children}{hint && <span className="hint">{hint}</span>}{error && <span className="err" role="alert">{error}</span>}</label>;

export function Tabs({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (k: string) => void }) { return <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={value === k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>; }

export function Table({ cols, rows, onRow, empty = 'Nothing here yet.' }: { cols: { k: string; h: string; r?: (row: any) => any; right?: boolean }[]; rows: any[]; onRow?: (r: any) => void; empty?: string }) {
  if (!rows.length) return <Empty title={empty} />;
  return <div className="tbl-wrap"><table className="tbl"><thead><tr>{cols.map((c) => <th key={c.k} scope="col" className={c.right ? 'r' : ''}>{c.h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={r.id ?? i} tabIndex={onRow ? 0 : undefined} onClick={onRow ? () => onRow(r) : undefined} onKeyDown={onRow ? (e: any) => { if (e.key === 'Enter') onRow(r); } : undefined}>{cols.map((c) => <td key={c.k} className={c.right ? 'r' : ''}>{c.r ? c.r(r) : String(r[c.k] ?? '—')}</td>)}</tr>)}</tbody></table></div>;
}
export const Stat = ({ label, value, sub, tone }: any) => <div className="stat"><div className="stat-l">{label}</div><div className={`stat-v ${tone ?? ''}`}>{value}</div>{sub && <div className="stat-s">{sub}</div>}</div>;

/** Minimal accessible SVG charts (data table fallback via aria-label). */
export function LineChart({ points, labels, fmt, height = 160 }: { points: number[][]; labels: string[]; fmt: (n: number) => string; height?: number }) {
  if (labels.length < 2) return <Bars items={labels.map((l, i) => ({ label: l, value: points[0]?.[i] ?? 0 }))} fmt={fmt} />;
  const W = 560, H = height, P = 28; const all = points.flat(); const max = Math.max(1, ...all), min = Math.min(0, ...all); const x = (i: number) => P + (i * (W - 2 * P)) / Math.max(1, labels.length - 1); const y = (v: number) => H - P - ((v - min) / (max - min || 1)) * (H - 2 * P);
  const colors = ['var(--c1)', 'var(--c2)', 'var(--c3)'];
  return <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`Line chart. ${labels.map((l, i) => `${l}: ${points.map((s) => fmt(s[i] ?? 0)).join(' / ')}`).join('; ')}`}>
    {[0, 0.5, 1].map((t) => <g key={t}><line x1={P} x2={W - P} y1={y(min + t * (max - min))} y2={y(min + t * (max - min))} className="grid" /><text x={2} y={y(min + t * (max - min)) + 4} className="axis">{fmt(min + t * (max - min))}</text></g>)}
    {points.map((s, k) => <polyline key={k} fill="none" stroke={colors[k]} strokeWidth="2.2" points={s.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />)}
    {points.map((s, k) => s.map((v, i) => <circle key={`${k}-${i}`} cx={x(i)} cy={y(v)} r="3" fill={colors[k]}><title>{`${labels[i]}: ${fmt(v)}`}</title></circle>))}
    {labels.map((l, i) => (labels.length < 9 || i % 2 === 0) && <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="axis">{l}</text>)}
  </svg>;
}
export function Bars({ items, fmt }: { items: { label: string; value: number }[]; fmt: (n: number) => string }) { const max = Math.max(1, ...items.map((i) => i.value)); return <div className="bars" role="list">{items.map((i) => <div key={i.label} className="bar-row" role="listitem"><span className="bar-l">{i.label}</span><span className="bar-t"><span className="bar-f" style={{ width: `${(i.value / max) * 100}%` }} /></span><span className="bar-v">{fmt(i.value)}</span></div>)}</div>; }
export const Json = ({ v }: { v: unknown }) => <pre className="json">{JSON.stringify(v, null, 2)}</pre>;
