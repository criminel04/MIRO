// SITEBID PRO 3.1 chart kit. SVG + d3-scale/d3-shape. Every chart: hover/focus tooltip, clickable marks (onPoint), toggleable legend,
// draw/grow animation (disabled by prefers-reduced-motion in CSS), a "View as table" alternative and CSV export. Charts never invent data:
// callers pass recorded values; an empty dataset renders an explicit empty state.
import { useEffect, useMemo, useRef, useState } from 'react';
import { scaleBand, scaleLinear, scalePoint, scaleSqrt } from 'd3-scale';
import { arc as d3arc, area as d3area, line as d3line, pie as d3pie, curveMonotoneX } from 'd3-shape';
import { t } from './i18n.ts';
import { Icon } from './ui.tsx';

export const PALETTE = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const toCsv = (cols: string[], rows: (string | number | null)[][]) => { const cell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }; return [cols, ...rows].map((r) => r.map(cell).join(',')).join('\n'); };
export function download(name: string, text: string, type = 'text/csv') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }

/** Number that eases to its new value (skipped when the user prefers reduced motion). */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const [v, setV] = useState(reduced() ? value : 0); const from = useRef(0);
  useEffect(() => { if (reduced()) { setV(value); return; } const a = from.current, t0 = performance.now(), d = 700; let id = 0; const step = (t: number) => { const k = Math.min(1, (t - t0) / d), e = 1 - (1 - k) ** 3; setV(a + (value - a) * e); if (k < 1) id = requestAnimationFrame(step); else from.current = value; }; id = requestAnimationFrame(step); return () => cancelAnimationFrame(id); }, [value]);
  return <>{format(v)}</>;
}

interface Tip { x: number; y: number; title: string; lines?: string[] }
function useTip() { const box = useRef<HTMLDivElement>(null); const [tip, setTip] = useState<Tip | null>(null);
  // Charts are drawn in a 640-unit viewBox and scale down in narrow cards; keep axis text at a readable size by enlarging it in proportion.
  useEffect(() => { const el = box.current; if (!el || typeof ResizeObserver === 'undefined') return; const ro = new ResizeObserver(() => { const w = el.clientWidth || 640; el.style.setProperty('--k', String(Math.min(2, Math.max(1, 640 / w)).toFixed(2))); }); ro.observe(el); return () => ro.disconnect(); }, []); const show = (e: { clientX: number; clientY: number } | SVGElement, title: string, lines?: string[]) => { const r = box.current!.getBoundingClientRect(); let x: number, y: number; if ('clientX' in e) { x = e.clientX - r.left; y = e.clientY - r.top; } else { const b = e.getBoundingClientRect(); x = b.left + b.width / 2 - r.left; y = b.top - r.top; } setTip({ x, y, title, lines }); }; return { box, tip, show, hide: () => setTip(null), node: tip && <div className="chart-tip" role="status" style={{ left: tip.x, top: tip.y }}><b>{tip.title}</b>{tip.lines?.map((l, i) => <small key={i}>{l}</small>)}</div> }; }

export interface TableAlt { cols: string[]; rows: (string | number | null)[][] }
/** Frame: title, definition line, legend, table alternative, CSV export, sample-size / basis notes. */
export function ChartFrame({ title, sub, basis, n, legend, hidden, toggle, table, children, empty, notes, filename }: { title: string; sub?: string; basis?: string; n?: number; legend?: { name: string; color: string }[]; hidden?: Set<string>; toggle?: (name: string) => void; table?: TableAlt; children: any; empty?: string | false; notes?: string[]; filename?: string }) {
  const [asTable, setAsTable] = useState(false);
  return <section className="card" aria-label={title}><div className="card-b">
    <div className="chart-h"><div><h4>{title}</h4>{sub && <div className="chart-sub">{sub}</div>}</div>
      <div className="row gap">{basis && <span className={`basis ${basis}`}>{basis}</span>}{n != null && <span className="chart-sub">n = {n}</span>}
        {table && !empty && <><button className="btn ghost sm" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? t('common.chart') : t('common.table')}</button><button className="btn ghost sm" aria-label={`Export ${title} as CSV`} onClick={() => download(`${filename ?? title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`, toCsv(table.cols, table.rows))}><Icon n="file" size={14} /> CSV</button></>}</div></div>
    {empty ? <div className="chart-empty" role="status">{empty}</div> : asTable && table ? <div className="sr-table"><table><thead><tr>{table.cols.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v ?? '—'}</td>)}</tr>)}</tbody></table></div> : children}
    {!empty && !asTable && legend && legend.length > 1 && <div className="legend" role="group" aria-label="Legend">{legend.map((l) => <button key={l.name} aria-pressed={!hidden?.has(l.name)} onClick={() => toggle?.(l.name)}><i style={{ background: l.color }} />{l.name}</button>)}</div>}
    {notes?.map((x, i) => <div key={i} className="chart-note">{x}</div>)}
  </div></section>;
}
export function useLegend() { const [hidden, set] = useState<Set<string>>(new Set()); return { hidden, toggle: (n: string) => set((h) => { const x = new Set(h); x.has(n) ? x.delete(n) : x.add(n); return x; }) }; }

const W = 640, M = { t: 14, r: 16, b: 30, l: 56 };
const ticks = (max: number, min = 0, n = 4) => { const span = max - min; if (Number.isInteger(max) && Number.isInteger(min) && span > 0 && span < n) n = span; return Array.from({ length: n + 1 }, (_, i) => min + (span * i) / n); };
const short = (s: string) => (s.length > 10 ? s.slice(5) : s);
const compact = (f: (n: number) => string) => f;

export interface Series { name: string; values: (number | null)[]; color?: string; dash?: boolean; area?: boolean }
/** Line / area / stacked area, optional forecast band (lo/hi arrays aligned to labels; null where absent). Clicking a point calls onPoint(label, seriesName). */
export function LineArea({ labels, series, hidden, fmt, height = 240, stacked, band, onPoint, unit }: { labels: string[]; series: Series[]; hidden?: Set<string>; fmt: (n: number) => string; height?: number; stacked?: boolean; band?: { lo: (number | null)[]; hi: (number | null)[]; name: string }; onPoint?: (label: string, series: string) => void; unit?: string }) {
  const tip = useTip(); const vis = series.filter((s) => !hidden?.has(s.name)); const H = height;
  const stackedVals = useMemo(() => { if (!stacked) return null; const acc = labels.map(() => 0); return vis.map((s) => s.values.map((v, i) => { const y0 = acc[i]!; acc[i] = y0 + (v ?? 0); return [y0, acc[i]!] as [number, number]; })); }, [stacked, vis.map((s) => s.name).join('|'), labels.join('|'), series]);
  const all = stackedVals ? stackedVals.flat().map((x) => x[1]) : [...vis.flatMap((s) => s.values), ...(band?.hi ?? []), ...(band?.lo ?? [])].filter((v): v is number => v != null);
  const max = Math.max(1, ...all), min = Math.min(0, ...all);
  const x = scalePoint<string>().domain(labels).range([M.l, W - M.r]).padding(labels.length > 1 ? 0.02 : 0.5); const y = scaleLinear().domain([min, max]).nice().range([H - M.b, M.t]);
  const step = Math.ceil(labels.length / 8);
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide}><svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${series.map((s) => s.name).join(', ')} over ${labels.length} periods. Use the Table view for exact values.`}>
    {y.ticks(4).map((t) => <g key={t}><line className="gl" x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} /><text x={M.l - 8} y={y(t) + 4} textAnchor="end">{fmt(t)}</text></g>)}
    {labels.map((l, i) => i % step === 0 && <text key={l} x={x(l)!} y={H - 8} textAnchor="middle">{short(l)}</text>)}
    {band && <path className="band" fill="var(--c-forecast)" d={(d3area<number>().defined((_, i) => band.lo[i] != null && band.hi[i] != null).x((_, i) => x(labels[i]!)!).y0((_, i) => y(band.lo[i]!)).y1((_, i) => y(band.hi[i]!)).curve(curveMonotoneX)(labels.map((_, i) => i)) ?? '')}><title>{band.name}</title></path>}
    {vis.map((s, k) => { const col = s.color ?? PALETTE[series.indexOf(s) % 6]!; const ln = d3line<number | null>().defined((v) => v != null).x((_, i) => x(labels[i]!)!).y((v) => y(v!)).curve(curveMonotoneX);
      const sv = stackedVals?.[k]; const path = sv ? d3area<[number, number]>().x((_, i) => x(labels[i]!)!).y0((d) => y(d[0])).y1((d) => y(d[1])).curve(curveMonotoneX)(sv) : s.area ? d3area<number | null>().defined((v) => v != null).x((_, i) => x(labels[i]!)!).y0(y(0)).y1((v) => y(v!)).curve(curveMonotoneX)(s.values) : null;
      return <g key={s.name}>{path && <path className="ar" d={path} fill={col} />}{!sv && <path className={`ln ${s.dash ? 'dash' : ''}`} pathLength={s.dash ? undefined : 1} d={ln(s.values) ?? ''} stroke={col} />}
        {s.values.map((v, i) => v != null && <circle key={i} className="pt" cx={x(labels[i]!)!} cy={y(sv ? sv[i]![1] : v)} r={labels.length > 40 ? 0 : 3.5} fill={col} tabIndex={0} role="button" aria-label={`${s.name}, ${labels[i]}: ${fmt(v)}`} onMouseEnter={(e: any) => tip.show(e.currentTarget, labels[i]!, [`${s.name}: ${fmt(v)}${unit ?? ''}`])} onFocus={(e: any) => tip.show(e.currentTarget, labels[i]!, [`${s.name}: ${fmt(v)}${unit ?? ''}`])} onBlur={tip.hide} onClick={() => onPoint?.(labels[i]!, s.name)} onKeyDown={(e: any) => { if (e.key === 'Enter') onPoint?.(labels[i]!, s.name); }} style={onPoint ? undefined : { cursor: 'default' }} />)}</g>; })}
    {labels.length > 40 && <rect className="hit" x={M.l} y={M.t} width={W - M.l - M.r} height={H - M.t - M.b} onMouseMove={(e: any) => { const r = (e.currentTarget as SVGRectElement).getBoundingClientRect(); const i = Math.min(labels.length - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * (labels.length - 1)))); tip.show(e, labels[i]!, vis.map((s) => `${s.name}: ${s.values[i] == null ? '—' : fmt(s.values[i]!)}`)); }} />}
  </svg>{tip.node}</div>;
}

/** Vertical/horizontal, grouped or stacked bars. */
export function BarChart({ labels, series, hidden, fmt, height = 240, stacked, horizontal, onBar, colors }: { labels: string[]; series: Series[]; hidden?: Set<string>; fmt: (n: number) => string; height?: number; stacked?: boolean; horizontal?: boolean; onBar?: (label: string, series: string) => void; colors?: string[] }) {
  const tip = useTip(); const vis = series.filter((s) => !hidden?.has(s.name)); const H = horizontal ? Math.max(height, labels.length * 30 + 40) : height; const ml = horizontal ? 110 : M.l;
  const tot = labels.map((_, i) => vis.reduce((s, v) => s + (v.values[i] ?? 0), 0)); const max = Math.max(1, ...(stacked ? tot : vis.flatMap((s) => s.values.map((v) => v ?? 0)))), min = Math.min(0, ...vis.flatMap((s) => s.values.map((v) => v ?? 0)));
  const cat = scaleBand<string>().domain(labels).range(horizontal ? [M.t, H - M.b] : [ml, W - M.r]).padding(0.22); const val = scaleLinear().domain([min, max]).nice().range(horizontal ? [ml, W - M.r - 40] : [H - M.b, M.t]);
  const inner = scaleBand<string>().domain(vis.map((s) => s.name)).range([0, cat.bandwidth()]).padding(0.08); const step = Math.ceil(labels.length / (horizontal ? 99 : 10));
  const acc = labels.map(() => 0);
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide}><svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Bar chart of ${series.map((s) => s.name).join(', ')} by ${labels.length} categories. Use the Table view for exact values.`}>
    {val.ticks(4).map((t) => horizontal ? <g key={t}><line className="gl" y1={M.t} y2={H - M.b} x1={val(t)} x2={val(t)} /><text x={val(t)} y={H - 10} textAnchor="middle">{fmt(t)}</text></g> : <g key={t}><line className="gl" x1={ml} x2={W - M.r} y1={val(t)} y2={val(t)} /><text x={ml - 8} y={val(t) + 4} textAnchor="end">{fmt(t)}</text></g>)}
    {labels.map((l, i) => horizontal ? <text key={l} x={ml - 8} y={cat(l)! + cat.bandwidth() / 2 + 4} textAnchor="end">{l.length > 16 ? l.slice(0, 15) + '…' : l}</text> : i % step === 0 && <text key={l} x={cat(l)! + cat.bandwidth() / 2} y={H - 8} textAnchor="middle">{short(l)}</text>)}
    {vis.map((s, k) => <g key={s.name}>{s.values.map((v0, i) => { const v = v0 ?? 0; const col = colors?.[i] ?? s.color ?? PALETTE[series.indexOf(s) % 6]!; const y0 = stacked ? acc[i]! : 0; if (stacked) acc[i]! += v; const b0 = val(y0), b1 = val(y0 + v); const key = `${s.name}-${i}`;
      const geo = horizontal ? { x: Math.min(b0, b1), y: (cat(labels[i]!) ?? 0) + (stacked ? 0 : inner(s.name)!), width: Math.abs(b1 - b0), height: stacked ? cat.bandwidth() : inner.bandwidth() } : { x: (cat(labels[i]!) ?? 0) + (stacked ? 0 : inner(s.name)!), y: Math.min(b0, b1), width: stacked ? cat.bandwidth() : inner.bandwidth(), height: Math.abs(b1 - b0) };
      return <g key={key}><rect className={`bar ${horizontal ? 'h' : ''}`} {...geo} rx={3} fill={col} tabIndex={0} role="button" aria-label={`${labels[i]}, ${s.name}: ${fmt(v)}`} style={{ animationDelay: `${i * 25}ms`, cursor: onBar ? 'pointer' : 'default' }} onMouseEnter={(e: any) => tip.show(e.currentTarget, labels[i]!, [`${s.name}: ${fmt(v)}`])} onFocus={(e: any) => tip.show(e.currentTarget, labels[i]!, [`${s.name}: ${fmt(v)}`])} onBlur={tip.hide} onClick={() => onBar?.(labels[i]!, s.name)} onKeyDown={(e: any) => { if (e.key === 'Enter') onBar?.(labels[i]!, s.name); }} />{horizontal && !stacked && k === vis.length - 1 && <text x={geo.x + geo.width + 6} y={geo.y + geo.height / 2 + 4}>{fmt(v)}</text>}</g>; })}</g>)}
  </svg>{tip.node}</div>;
}

export function Donut({ items, fmt, onSlice, size = 220 }: { items: { label: string; value: number }[]; fmt: (n: number) => string; onSlice?: (label: string) => void; size?: number }) {
  const tip = useTip(); const total = items.reduce((s, i) => s + i.value, 0); const r = size / 2; const arcs = d3pie<{ label: string; value: number }>().value((d) => d.value).sort(null).padAngle(0.012)(items.filter((i) => i.value > 0)); const gen = d3arc<any>().innerRadius(r * 0.62).outerRadius(r - 4).cornerRadius(3);
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide} style={{ maxWidth: size + 20, margin: '0 auto' }}><svg className="chart-svg" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Share chart, total ${fmt(total)}`}><g transform={`translate(${r},${r})`}>
    {arcs.map((a, i) => <path key={a.data.label} className="slice" d={gen(a)!} fill={PALETTE[i % 6]} tabIndex={0} role="button" aria-label={`${a.data.label}: ${fmt(a.data.value)} (${Math.round((a.data.value / total) * 100)}%)`} style={{ animationDelay: `${i * 60}ms`, cursor: onSlice ? 'pointer' : 'default' }} onMouseEnter={(e: any) => tip.show(e.currentTarget, a.data.label, [`${fmt(a.data.value)} · ${Math.round((a.data.value / total) * 100)}%`])} onFocus={(e: any) => tip.show(e.currentTarget, a.data.label, [`${fmt(a.data.value)} · ${Math.round((a.data.value / total) * 100)}%`])} onBlur={tip.hide} onClick={() => onSlice?.(a.data.label)} onKeyDown={(e: any) => { if (e.key === 'Enter') onSlice?.(a.data.label); }} />)}
    <text textAnchor="middle" y={-2} style={{ fontSize: 20, fontWeight: 700, fill: 'var(--text)' }}>{fmt(total)}</text><text textAnchor="middle" y={16}>total</text></g></svg>{tip.node}</div>;
}

export function Funnel({ items, fmt, onStep }: { items: { label: string; value: number }[]; fmt: (n: number) => string; onStep?: (label: string) => void }) {
  const tip = useTip(); const max = Math.max(1, ...items.map((i) => i.value)); const H = items.length * 44 + 8;
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide}><svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Funnel: ${items.map((i) => `${i.label} ${fmt(i.value)}`).join(', ')}`}>
    {items.map((it, i) => { const w = Math.max(6, (it.value / max) * (W - 200)); const prev = i ? items[i - 1]!.value : null; const rate = prev ? (prev > 0 ? Math.round((it.value / prev) * 100) + '% of previous' : '—') : '';
      return <g key={it.label} transform={`translate(0,${i * 44 + 4})`}><text x={150} y={25} textAnchor="end" style={{ fill: 'var(--text)' }}>{it.label}</text><rect className="bar h" x={160} y={4} width={w} height={32} rx={5} fill={PALETTE[0]} opacity={1 - i * 0.13} tabIndex={0} role="button" aria-label={`${it.label}: ${fmt(it.value)} ${rate}`} style={{ animationDelay: `${i * 80}ms`, cursor: onStep ? 'pointer' : 'default' }} onMouseEnter={(e: any) => tip.show(e.currentTarget, it.label, [fmt(it.value), rate].filter(Boolean))} onFocus={(e: any) => tip.show(e.currentTarget, it.label, [fmt(it.value), rate].filter(Boolean))} onBlur={tip.hide} onClick={() => onStep?.(it.label)} onKeyDown={(e: any) => { if (e.key === 'Enter') onStep?.(it.label); }} /><text x={168 + w} y={25}>{fmt(it.value)}</text></g>; })}
  </svg>{tip.node}</div>;
}

export function Scatter({ points, xfmt, yfmt, xLabel, yLabel, onPoint, bubble, height = 280 }: { points: { id?: string; label: string; x: number; y: number; size?: number }[]; xfmt: (n: number) => string; yfmt: (n: number) => string; xLabel: string; yLabel: string; onPoint?: (id: string) => void; bubble?: boolean; height?: number }) {
  const tip = useTip(); const H = height; const xs = points.map((p) => p.x), ys = points.map((p) => p.y); const x = scaleLinear().domain([Math.min(0, ...xs), Math.max(1, ...xs)]).nice().range([M.l, W - M.r]); const y = scaleLinear().domain([Math.min(0, ...ys), Math.max(0.01, ...ys)]).nice().range([H - M.b - 12, M.t]); const sz = scaleSqrt().domain([0, Math.max(1, ...points.map((p) => p.size ?? 1))]).range([4, 20]);
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide}><svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Scatter of ${yLabel} against ${xLabel}, ${points.length} points`}>
    {y.ticks(4).map((t) => <g key={t}><line className="gl" x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} /><text x={M.l - 8} y={y(t) + 4} textAnchor="end">{yfmt(t)}</text></g>)}{x.ticks(5).map((t) => <text key={t} x={x(t)} y={H - 16} textAnchor="middle">{xfmt(t)}</text>)}
    <text x={(M.l + W - M.r) / 2} y={H - 2} textAnchor="middle">{xLabel}</text><text transform={`translate(12,${H / 2}) rotate(-90)`} textAnchor="middle">{yLabel}</text>
    {points.map((p, i) => <circle key={p.id ?? i} className="pt" cx={x(p.x)} cy={y(p.y)} r={bubble ? sz(p.size ?? 1) : 5} fill="var(--c1)" fillOpacity={0.55} stroke="var(--c1)" tabIndex={0} role="button" aria-label={`${p.label}: ${xLabel} ${xfmt(p.x)}, ${yLabel} ${yfmt(p.y)}`} onMouseEnter={(e: any) => tip.show(e.currentTarget, p.label, [`${xLabel}: ${xfmt(p.x)}`, `${yLabel}: ${yfmt(p.y)}`])} onFocus={(e: any) => tip.show(e.currentTarget, p.label, [`${xLabel}: ${xfmt(p.x)}`, `${yLabel}: ${yfmt(p.y)}`])} onBlur={tip.hide} onClick={() => p.id && onPoint?.(p.id)} onKeyDown={(e: any) => { if (e.key === 'Enter' && p.id) onPoint?.(p.id); }} />)}
  </svg>{tip.node}</div>;
}

export function Heatmap({ rows, cols, values, fmt }: { rows: string[]; cols: string[]; values: number[][]; fmt: (n: number) => string }) {
  const tip = useTip(); const max = Math.max(0.0001, ...values.flat());
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide}><div className="heat" role="table" aria-label="Heat map" style={{ gridTemplateColumns: `34px repeat(${cols.length},1fr)` }}>
    <div />{cols.map((c, i) => <div key={c} style={{ textAlign: 'center', color: 'var(--muted)' }}>{i % 3 === 0 ? c.slice(0, 2) : ''}</div>)}
    {rows.map((r, ri) => [<div key={r} style={{ color: 'var(--muted)', alignSelf: 'center' }}>{r}</div>, ...cols.map((c, ci) => { const v = values[ri]![ci]!; return <div key={r + c} className="c" role="cell" tabIndex={v ? 0 : -1} aria-label={`${r} ${c}: ${fmt(v)}`} style={{ background: v ? `color-mix(in srgb,var(--c1) ${Math.round(12 + (v / max) * 88)}%,var(--panel2))` : 'var(--panel2)' }} onMouseEnter={(e: any) => tip.show(e.currentTarget, `${r} ${c}`, [fmt(v)])} onFocus={(e: any) => tip.show(e.currentTarget, `${r} ${c}`, [fmt(v)])} onBlur={tip.hide} />; })])}
  </div>{tip.node}</div>;
}

export function Waterfall({ steps, fmt }: { steps: { label: string; value: number; kind: 'total' | 'delta' }[]; fmt: (n: number) => string }) {
  const tip = useTip(); const H = 260; let run = 0; const bars = steps.map((s) => { const from = s.kind === 'total' ? 0 : run; const to = s.kind === 'total' ? s.value : run + s.value; run = to; return { ...s, from, to }; });
  const hi = Math.max(1, ...bars.flatMap((b) => [b.from, b.to])), lo = Math.min(0, ...bars.flatMap((b) => [b.from, b.to])); const x = scaleBand<string>().domain(bars.map((b) => b.label)).range([M.l, W - M.r]).padding(0.25); const y = scaleLinear().domain([lo, hi]).nice().range([H - M.b, M.t]);
  return <div className="chart-box" ref={tip.box} onMouseLeave={tip.hide}><svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Waterfall: ${bars.map((b) => `${b.label} ${fmt(b.value)}`).join(', ')}`}>
    {y.ticks(4).map((t) => <g key={t}><line className="gl" x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} /><text x={M.l - 8} y={y(t) + 4} textAnchor="end">{fmt(t)}</text></g>)}
    {bars.map((b, i) => <g key={b.label}><rect className="bar" x={x(b.label)} y={Math.min(y(b.from), y(b.to))} width={x.bandwidth()} height={Math.max(2, Math.abs(y(b.from) - y(b.to)))} rx={3} fill={b.kind === 'total' ? 'var(--c1)' : b.value < 0 ? 'var(--bad)' : 'var(--good)'} tabIndex={0} role="img" aria-label={`${b.label}: ${fmt(b.value)}`} style={{ animationDelay: `${i * 70}ms` }} onMouseEnter={(e: any) => tip.show(e.currentTarget, b.label, [fmt(b.value), `running total ${fmt(b.to)}`])} onFocus={(e: any) => tip.show(e.currentTarget, b.label, [fmt(b.value)])} onBlur={tip.hide} /><text x={x(b.label)! + x.bandwidth() / 2} y={H - 12} textAnchor="middle">{b.label.length > 11 ? b.label.slice(0, 10) + '…' : b.label}</text></g>)}
  </svg>{tip.node}</div>;
}

export function Radar({ axes, series, fmt }: { axes: string[]; series: { name: string; values: number[] }[]; fmt: (n: number) => string }) {
  const S = 260, c = S / 2, R = c - 34; const ang = (i: number) => (Math.PI * 2 * i) / axes.length - Math.PI / 2; const pt = (i: number, v: number) => [c + Math.cos(ang(i)) * R * v, c + Math.sin(ang(i)) * R * v];
  return <svg className="chart-svg" viewBox={`0 0 ${S} ${S}`} style={{ maxWidth: 320, margin: '0 auto' }} role="img" aria-label={`Radar of ${axes.join(', ')}. Values are normalised 0 to 1 per axis; see the Table view.`}>
    {[0.25, 0.5, 0.75, 1].map((g) => <polygon key={g} points={axes.map((_, i) => pt(i, g).join(',')).join(' ')} fill="none" stroke="var(--line)" />)}{axes.map((a, i) => <g key={a}><line x1={c} y1={c} x2={pt(i, 1)[0]} y2={pt(i, 1)[1]} stroke="var(--line)" /><text x={pt(i, 1.16)[0]} y={pt(i, 1.16)[1] + 4} textAnchor="middle">{a}</text></g>)}
    {series.map((s, k) => <polygon key={s.name} className="slice" points={s.values.map((v, i) => pt(i, Math.max(0, Math.min(1, v))).join(',')).join(' ')} fill={PALETTE[k % 6]} fillOpacity={0.2} stroke={PALETTE[k % 6]} strokeWidth={2}><title>{`${s.name}: ${s.values.map((v, i) => `${axes[i]} ${fmt(v)}`).join(', ')}`}</title></polygon>)}</svg>;
}

export function Gauge({ value, label, fmt, goodAbove, size = 200 }: { value: number | null; label: string; fmt: (n: number) => string; goodAbove?: number; size?: number }) {
  if (value == null) return <div className="chart-empty">Not enough data for “{label}”.</div>;
  const v = Math.max(0, Math.min(1, value)); const r = size / 2 - 12; const gen = d3arc<any>().innerRadius(r - 14).outerRadius(r).cornerRadius(7); const col = goodAbove != null && v < goodAbove ? 'var(--warn)' : 'var(--good)';
  return <svg className="chart-svg" viewBox={`0 0 ${size} ${size / 2 + 28}`} style={{ maxWidth: size + 40, margin: '0 auto' }} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}><g transform={`translate(${size / 2},${size / 2})`}><path d={gen({ startAngle: -Math.PI / 2, endAngle: Math.PI / 2 })!} fill="var(--panel3)" /><path className="slice" d={gen({ startAngle: -Math.PI / 2, endAngle: -Math.PI / 2 + Math.PI * v })!} fill={col} /><text textAnchor="middle" y={-6} style={{ fontSize: 26, fontWeight: 700, fill: 'var(--text)' }}>{fmt(value)}</text><text textAnchor="middle" y={16}>{label}</text></g></svg>;
}
