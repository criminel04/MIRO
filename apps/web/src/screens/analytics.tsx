// Customer analytics: five datasets from /analytics/*, date presets + custom range, previous-period comparison, basis tags, sample sizes,
// data-quality warnings, drill-down to records, table alternatives and CSV export. All numbers come from the API; nothing is computed from guesses here.
import { useState } from 'react';
import { get, qs } from '../api.ts';
import { ErrorBox, Skeleton, Tabs, useAsync } from '../ui.tsx';
import { money, num, pct } from '../format.ts';
import { nav } from '../session.tsx';
import { t } from '../i18n.ts';
import type { Key } from '../i18n.ts';
import { BarChart, ChartFrame, CountUp, Donut, Funnel, Gauge, Heatmap, LineArea, Radar, Scatter, Waterfall, toCsv, download, useLegend } from '../charts.tsx';

interface Kpi { key: string; label: string; value: number | null; previous: number | null; unit: 'money' | 'count' | 'ratio' | 'hours' | 'days'; basis: string; sample_size: number; note?: string; na?: string }
const RANGES = ['today', '7d', '30d', '90d', '12m', 'custom'] as const;
const fmtOf = (u: Kpi['unit']) => (u === 'money' ? (n: number) => money(Math.round(n)) : u === 'ratio' ? (n: number) => pct(n) : u === 'hours' ? (n: number) => num(n, 1) + ' h' : u === 'days' ? (n: number) => num(n, 1) + ' d' : (n: number) => num(n, 0));
const moneyShort = (n: number) => { const a = Math.abs(n) / 100; const s = a >= 1e6 ? (a / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k' : String(Math.round(a)); return (n < 0 ? '−' : '') + s; };

function Delta({ k }: { k: Kpi }) {
  if (k.value == null || k.previous == null) return null; const d = k.value - k.previous; if (k.unit === 'ratio') { const p = d * 100; return <span className={`delta ${Math.abs(p) < 0.05 ? 'flat' : p > 0 ? 'up' : 'down'}`} title={`${t('an.previous')}: ${fmtOf(k.unit)(k.previous)}`}>{p >= 0 ? '▲' : '▼'} {Math.abs(p).toFixed(1)} pp</span>; }
  if (k.previous === 0) return k.value === 0 ? null : <span className="delta flat">{t('an.previous')}: 0</span>; const r = d / Math.abs(k.previous);
  return <span className={`delta ${Math.abs(r) < 0.0005 ? 'flat' : r > 0 ? 'up' : 'down'}`} title={`${t('an.previous')}: ${fmtOf(k.unit)(k.previous)}`}>{r >= 0 ? '▲' : '▼'} {Math.abs(r * 100).toFixed(1)}%</span>;
}
export function KpiTile({ k }: { k: Kpi; key?: string }) {
  const f = fmtOf(k.unit); return <div className="kpi" role="group" aria-label={k.label}><div className="kpi-l"><span>{k.label}</span><span className={`basis ${k.basis}`}>{t(`an.${k.basis}` as Key)}</span></div>
    {k.value == null ? <div className="kpi-v na">{k.na ?? t('an.na')}</div> : <div className="kpi-v"><CountUp value={k.value} format={f} /></div>}
    <div className="kpi-d"><Delta k={k} /><span className="kpi-n">n = {k.sample_size}</span></div>{k.note && <div className="kpi-n">{k.note}</div>}</div>;
}
const allZero = (xs: (number | null)[]) => xs.every((v) => !v);
const noData = () => t('an.nodata');

function Financial({ d, hidden, toggle }: any) {
  const labels: string[] = d.trend.map((x: any) => x.key); const inv = d.trend.map((x: any) => x.invoiced), rec = d.trend.map((x: any) => x.received); const L = (n: string) => d.kpis.find((k: Kpi) => k.key === n) as Kpi;
  const fc = d.forecast; const fcLabels = fc.status === 'projected' ? [...fc.history.map((h: any) => h.m), ...fc.points.map((p: any) => p.month)] : [];
  return <div className="stack">
    <div className="kpis">{d.kpis.map((k: Kpi) => <KpiTile key={k.key} k={k} />)}</div>
    <div className="grid2 top">
      <ChartFrame title={t('an.invoiced')} sub={d.period.granularity} basis="actual" n={L('invoiced').sample_size + L('received').sample_size} legend={[{ name: 'Invoiced', color: 'var(--c1)' }, { name: 'Received', color: 'var(--c2)' }]} hidden={hidden} toggle={toggle} empty={allZero([...inv, ...rec]) && noData()} table={{ cols: ['Period', 'Invoiced', 'Received'], rows: d.trend.map((x: any) => [x.key, x.invoiced / 100, x.received / 100]) }} notes={[t('an.drill')]}>
        <LineArea labels={labels} hidden={hidden} fmt={moneyShort} series={[{ name: 'Invoiced', values: inv, area: true, color: 'var(--c1)' }, { name: 'Received', values: rec, color: 'var(--c2)' }]} onPoint={() => nav('/finance')} /></ChartFrame>
      <ChartFrame title={t('an.aging')} basis="actual" n={d.ar_aging.length} empty={allZero(d.ar_aging.map((b: any) => b.amount)) && noData()} table={{ cols: ['Bucket', 'Amount'], rows: d.ar_aging.map((b: any) => [b.label, b.amount / 100]) }}>
        <BarChart labels={d.ar_aging.map((b: any) => b.label)} series={[{ name: 'Open balance', values: d.ar_aging.map((b: any) => b.amount) }]} fmt={moneyShort} colors={['var(--c4)', 'var(--c2)', 'var(--c2)', 'var(--c5)', 'var(--bad)', 'var(--c6)']} onBar={() => nav('/finance')} /></ChartFrame>
      <ChartFrame title={t('an.expenses')} basis="actual" n={d.expenses_by_category.reduce((s: number, e: any) => s + e.n, 0)} empty={!d.expenses_by_category.length && noData()} table={{ cols: ['Category', 'Amount', 'Entries'], rows: d.expenses_by_category.map((e: any) => [e.category, e.amount / 100, e.n]) }}>
        <Donut items={d.expenses_by_category.map((e: any) => ({ label: e.category, value: e.amount }))} fmt={moneyShort} onSlice={() => nav('/r/expenses')} /></ChartFrame>
      <ChartFrame title={t('an.waterfall')} basis="actual" n={d.waterfall?.sample_size} empty={!d.waterfall && 'No completed job with recorded actuals in this period.'} table={d.waterfall && { cols: ['Step', 'Amount'], rows: d.waterfall.steps.map((s: any) => [s.label, s.value / 100]) }}>
        {d.waterfall && <Waterfall steps={d.waterfall.steps} fmt={moneyShort} />}</ChartFrame>
      <ChartFrame title={t('an.collect')} sub="Payments received ÷ invoiced in the same period" basis="actual" n={L('collection').sample_size}><Gauge value={L('collection').value} label={t('an.collect')} fmt={(n) => pct(n)} goodAbove={0.8} /></ChartFrame>
      <ChartFrame title={t('an.forecast')} sub="Monthly invoiced totals, last 24 months" basis={fc.status === 'projected' ? 'projected' : 'actual'} n={fc.history.length} empty={fc.status !== 'projected' && `${t('an.forecast_withheld')}: ${fc.reason}`}
        table={fc.status === 'projected' ? { cols: ['Month', 'Actual', 'Forecast', 'Low (95%)', 'High (95%)'], rows: [...fc.history.map((h: any) => [h.m, h.v / 100, null, null, null]), ...fc.points.map((p: any) => [p.month, null, p.fit / 100, p.lo / 100, p.hi / 100])] } : undefined} notes={fc.status === 'projected' ? [fc.method, fc.caveat, `R² = ${fc.r2.toFixed(2)}, t = ${fc.t_statistic.toFixed(1)}`] : undefined}>
        {fc.status === 'projected' && <LineArea labels={fcLabels} fmt={moneyShort} series={[{ name: 'Actual', values: [...fc.history.map((h: any) => h.v), ...fc.points.map(() => null)], color: 'var(--c1)' }, { name: 'Projected', dash: true, color: 'var(--c-forecast)', values: [...fc.history.map((_: any, i: number) => (i === fc.history.length - 1 ? fc.history[i].v : null)), ...fc.points.map((p: any) => p.fit)] }]} band={{ name: '95% prediction interval', lo: [...fc.history.map(() => null), ...fc.points.map((p: any) => p.lo)], hi: [...fc.history.map(() => null), ...fc.points.map((p: any) => p.hi)] }} />}</ChartFrame>
    </div></div>;
}
function Sales({ d, hidden, toggle }: any) {
  const L = (n: string) => d.kpis.find((k: Kpi) => k.key === n) as Kpi;
  return <div className="stack"><div className="kpis">{d.kpis.map((k: Kpi) => <KpiTile key={k.key} k={k} />)}</div>
    <div className="grid2 top">
      <ChartFrame title={t('an.funnel')} basis="actual" n={d.funnel[0].value} empty={allZero(d.funnel.map((f: any) => f.value)) && noData()} notes={[d.funnel_note]} table={{ cols: ['Step', 'Count'], rows: d.funnel.map((f: any) => [f.label, f.value]) }}><Funnel items={d.funnel} fmt={(n) => num(n, 0)} onStep={(l) => nav(l.startsWith('Lead') ? '/r/leads' : l.startsWith('Opp') || l === 'Won' ? '/r/opportunities' : '/estimates')} /></ChartFrame>
      <ChartFrame title={t('an.pipeline')} basis="actual" n={L('pipeline').sample_size} empty={!d.pipeline_by_stage.length && noData()} table={{ cols: ['Stage', 'Opportunities', 'Value'], rows: d.pipeline_by_stage.map((s: any) => [s.stage, s.count, s.value / 100]) }}><BarChart labels={d.pipeline_by_stage.map((s: any) => s.stage)} series={[{ name: 'Open value', values: d.pipeline_by_stage.map((s: any) => s.value) }]} fmt={moneyShort} onBar={() => nav('/r/opportunities')} /></ChartFrame>
      <ChartFrame title={t('an.outcomes')} basis="actual" n={L('win_rate').sample_size} legend={[{ name: 'Won', color: 'var(--c4)' }, { name: 'Lost', color: 'var(--bad)' }]} hidden={hidden} toggle={toggle} empty={allZero(d.outcomes.flatMap((o: any) => [o.won, o.lost])) && noData()} table={{ cols: ['Period', 'Won', 'Lost'], rows: d.outcomes.map((o: any) => [o.key, o.won / 100, o.lost / 100]) }}><BarChart labels={d.outcomes.map((o: any) => o.key)} hidden={hidden} fmt={moneyShort} series={[{ name: 'Won', color: 'var(--c4)', values: d.outcomes.map((o: any) => o.won) }, { name: 'Lost', color: 'var(--bad)', values: d.outcomes.map((o: any) => o.lost) }]} /></ChartFrame>
      <ChartFrame title={t('an.lost')} basis="actual" n={d.lost_reasons.reduce((s: number, r: any) => s + r.n, 0)} empty={!d.lost_reasons.length && noData()} table={{ cols: ['Reason', 'Lost', 'of which lost on price'], rows: d.lost_reasons.map((r: any) => [r.reason, r.n, r.price]) }}><BarChart horizontal labels={d.lost_reasons.map((r: any) => r.reason)} series={[{ name: 'Bids lost', values: d.lost_reasons.map((r: any) => r.n) }]} fmt={(n) => num(n, 0)} onBar={() => nav('/r/opportunities')} /></ChartFrame>
      <ChartFrame title={t('an.sources')} basis="actual" n={d.lead_sources.reduce((s: number, r: any) => s + r.n, 0)} empty={!d.lead_sources.length && noData()} table={{ cols: ['Source', 'Leads'], rows: d.lead_sources.map((r: any) => [r.source, r.n]) }}><Donut items={d.lead_sources.map((r: any) => ({ label: r.source, value: r.n }))} fmt={(n) => num(n, 0)} onSlice={() => nav('/r/leads')} /></ChartFrame>
    </div></div>;
}
function Operations({ d }: any) {
  const radarRows = d.crews.filter((c: any) => c.on_time != null && c.hours_variance != null && c.rework_share != null);
  return <div className="stack"><div className="kpis">{d.kpis.map((k: Kpi) => <KpiTile key={k.key} k={k} />)}</div>
    <div className="grid2 top">
      <ChartFrame title={t('an.completed')} basis="actual" n={d.kpis[0].sample_size} empty={allZero(d.completed_trend.map((x: any) => x.jobs)) && noData()} table={{ cols: ['Period', 'Jobs'], rows: d.completed_trend.map((x: any) => [x.key, x.jobs]) }}><BarChart labels={d.completed_trend.map((x: any) => x.key)} series={[{ name: 'Jobs completed', values: d.completed_trend.map((x: any) => x.jobs) }]} fmt={(n) => num(n, 0)} onBar={() => nav('/r/jobs')} /></ChartFrame>
      <ChartFrame title="Jobs by current status" basis="actual" n={d.jobs_by_status.reduce((s: number, x: any) => s + Number(x.n), 0)} empty={!d.jobs_by_status.length && noData()} table={{ cols: ['Status', 'Jobs'], rows: d.jobs_by_status.map((x: any) => [x.status, Number(x.n)]) }}><Donut items={d.jobs_by_status.map((x: any) => ({ label: String(x.status).replace(/_/g, ' '), value: Number(x.n) }))} fmt={(n) => num(n, 0)} onSlice={() => nav('/r/jobs')} /></ChartFrame>
      <ChartFrame title={t('an.heatmap')} basis="actual" n={d.time_heatmap.sample_size} empty={allZero(d.time_heatmap.values.flat()) && 'No time entries with a start time in this period.'} notes={[d.time_heatmap.note]} table={{ cols: ['Day', ...d.time_heatmap.cols], rows: d.time_heatmap.rows.map((r: string, i: number) => [r, ...d.time_heatmap.values[i]]) }}><Heatmap rows={d.time_heatmap.rows} cols={d.time_heatmap.cols} values={d.time_heatmap.values} fmt={(n) => num(n, 1) + ' h'} /></ChartFrame>
      <ChartFrame title={t('an.crews')} basis="actual" n={d.crews.reduce((s: number, c: any) => s + c.sample_size, 0)} empty={!d.crews.length && noData()} notes={[d.crew_radar ? 'Radar axes are normalised 0–1: on-time rate; cost-hours accuracy = 1 − |hours variance|; low rework = 1 − 5 × rework share.' : 'Radar withheld: it needs at least 3 crews with 3 or more completed jobs with actuals each. The table shows the available figures.']}
        table={{ cols: ['Crew', 'Jobs', 'On time', 'Hours variance', 'Rework share'], rows: d.crews.map((c: any) => [c.crew, c.jobs, c.on_time == null ? '—' : pct(c.on_time), c.hours_variance == null ? '—' : pct(c.hours_variance), c.rework_share == null ? '—' : pct(c.rework_share)]) }}>
        {d.crew_radar ? <Radar axes={['On time', 'Hours accuracy', 'Low rework']} fmt={(n) => num(n, 2)} series={radarRows.map((c: any) => ({ name: c.crew, values: [c.on_time, 1 - Math.min(1, Math.abs(c.hours_variance)), 1 - Math.min(1, c.rework_share * 5)] }))} /> : <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Crew</th><th className="r">Jobs</th><th className="r">On time</th></tr></thead><tbody>{d.crews.map((c: any) => <tr key={c.crew}><td>{c.crew}</td><td className="r">{c.jobs}</td><td className="r">{c.on_time == null ? '—' : pct(c.on_time)}</td></tr>)}</tbody></table></div>}</ChartFrame>
    </div></div>;
}
function Estimating({ d }: any) {
  const acc = d.accuracy.points;
  return <div className="stack"><div className="kpis">{d.kpis.map((k: Kpi) => <KpiTile key={k.key} k={k} />)}</div>
    <div className="grid2 top">
      <ChartFrame title={t('an.histogram')} sub="(selected price − estimated cost) ÷ selected price" basis="estimated" n={d.kpis[0].value} empty={allZero(d.margin_histogram.map((b: any) => b.count)) && noData()} table={{ cols: ['Margin band', 'Estimates'], rows: d.margin_histogram.map((b: any) => [b.label, b.count]) }}><BarChart labels={d.margin_histogram.map((b: any) => b.label)} series={[{ name: 'Estimates', values: d.margin_histogram.map((b: any) => b.count) }]} fmt={(n) => num(n, 0)} colors={d.margin_histogram.map((b: any, i: number) => (i < 2 ? 'var(--bad)' : i < 4 ? 'var(--c2)' : 'var(--c4)'))} /></ChartFrame>
      <ChartFrame title={t('an.scatter')} sub="Bubble size = selected price. Click a bubble to open the estimate." basis="estimated" n={d.margin_scatter.length} empty={!d.margin_scatter.length && noData()} table={{ cols: ['Estimate', 'Estimated cost', 'Margin', 'Selected price', 'Status'], rows: d.margin_scatter.map((p: any) => [p.label, p.x / 100, p.y == null ? null : +(p.y * 100).toFixed(1), p.size / 100, p.status]) }}><Scatter bubble points={d.margin_scatter.filter((p: any) => p.y != null)} xfmt={moneyShort} yfmt={(n) => pct(n)} xLabel="Estimated cost" yLabel="Margin" onPoint={(id) => nav(`/estimates/${id}`)} /></ChartFrame>
      <ChartFrame title={t('an.winband')} basis="actual" n={d.win_by_margin.reduce((s: number, b: any) => s + b.decided, 0)} empty={allZero(d.win_by_margin.map((b: any) => b.decided)) && 'No won or lost estimates in this period.'} notes={['A rate is shown only with at least 10 decided estimates in the band; the table shows the counts.']} table={{ cols: ['Margin band', 'Decided', 'Won', 'Win rate'], rows: d.win_by_margin.map((b: any) => [b.label, b.decided, b.won, b.win_rate == null ? 'n < 10' : pct(b.win_rate)]) }}><BarChart labels={d.win_by_margin.map((b: any) => `${b.label} (n=${b.decided})`)} series={[{ name: 'Win rate', values: d.win_by_margin.map((b: any) => b.win_rate ?? 0) }]} fmt={(n) => pct(n)} /></ChartFrame>
      <ChartFrame title={t('an.accuracy')} sub="Completed jobs without scope change. Points on the diagonal were estimated exactly." basis="actual" n={d.accuracy.sample_size} empty={!acc.length && 'No completed jobs with actual costs in this period.'} table={{ cols: ['Job', 'Estimated', 'Actual'], rows: acc.map((p: any) => [p.label, p.estimated / 100, p.actual / 100]) }}><Scatter points={acc.map((p: any) => ({ label: p.label, x: p.estimated, y: p.actual }))} xfmt={moneyShort} yfmt={moneyShort} xLabel="Estimated cost" yLabel="Actual cost" /></ChartFrame>
      <ChartFrame title="Bid health verdicts" basis="estimated" n={d.verdicts.reduce((s: number, v: any) => s + Number(v.n), 0)} empty={!d.verdicts.length && noData()} table={{ cols: ['Verdict', 'Estimates'], rows: d.verdicts.map((v: any) => [v.verdict, Number(v.n)]) }}><Donut items={d.verdicts.map((v: any) => ({ label: v.verdict, value: Number(v.n) }))} fmt={(n) => num(n, 0)} /></ChartFrame>
    </div></div>;
}
function Customers({ d }: any) {
  return <div className="stack"><div className="kpis">{d.kpis.map((k: Kpi) => <KpiTile key={k.key} k={k} />)}</div>
    <div className="grid2 top">
      <ChartFrame title={t('an.top')} basis="actual" n={d.top_customers.length} empty={!d.top_customers.length && noData()} table={{ cols: ['Customer', 'Revenue', 'Invoices', 'Share'], rows: d.top_customers.map((c: any) => [c.name, c.revenue / 100, c.invoices, c.share == null ? '—' : pct(c.share)]) }}><BarChart horizontal labels={d.top_customers.map((c: any) => c.name)} series={[{ name: 'Revenue', values: d.top_customers.map((c: any) => c.revenue) }]} fmt={moneyShort} onBar={() => nav('/r/customers')} /></ChartFrame>
      <ChartFrame title={t('an.segments')} basis="actual" n={d.segments.length} empty={allZero(d.segments.map((s: any) => s.revenue)) && noData()} table={{ cols: ['Segment', 'Customers', 'Revenue'], rows: d.segments.map((s: any) => [s.segment, s.customers, s.revenue / 100]) }}><Donut items={d.segments.map((s: any) => ({ label: s.segment, value: s.revenue }))} fmt={moneyShort} /></ChartFrame>
      <ChartFrame title={t('an.newcust')} basis="actual" n={d.kpis[1].value ?? 0} empty={allZero(d.new_customers_trend.map((x: any) => x.customers)) && noData()} table={{ cols: ['Period', 'New customers'], rows: d.new_customers_trend.map((x: any) => [x.key, x.customers]) }}><BarChart labels={d.new_customers_trend.map((x: any) => x.key)} series={[{ name: 'New customers', values: d.new_customers_trend.map((x: any) => x.customers) }]} fmt={(n) => num(n, 0)} onBar={() => nav('/r/customers')} /></ChartFrame>
    </div></div>;
}

export function Analytics() {
  const [tab, setTab] = useState('financial'); const [range, setRange] = useState<(typeof RANGES)[number]>('30d'); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [applied, setApplied] = useState({ from: '', to: '' }); const [test, setTest] = useState(false); const lg = useLegend();
  const ds = useAsync(() => get('/analytics/datasets'), []);
  const q = qs({ range, ...(range === 'custom' ? applied : {}), include_test: test ? 1 : undefined });
  const r = useAsync(() => (range === 'custom' && !applied.from ? Promise.resolve(null) : get(`/analytics/${tab}${q}`)), [tab, q]);
  const avail: Record<string, boolean> = Object.fromEntries((ds.data?.datasets ?? []).map((x: any) => [x.key, x.available]));
  const tabs = (['financial', 'sales', 'operations', 'estimating', 'customers'] as const).filter((k) => ds.data ? avail[k] : true).map((k) => [k, t(`an.${k}` as Key)] as [string, string]);
  const d = r.data;
  const exportKpis = () => d && download(`analytics-${tab}-${d.period.from}_${d.period.to}.csv`, toCsv(['KPI', 'Value', 'Previous period', 'Unit', 'Basis', 'Sample size'], d.kpis.map((k: Kpi) => [k.label, k.value == null ? '' : k.unit === 'money' ? k.value / 100 : k.value, k.previous == null ? '' : k.unit === 'money' ? k.previous / 100 : k.previous, k.unit, k.basis, k.sample_size])));
  return <div className="stack page"><div className="row between wrap gap"><div><h1>{t('an.title')}</h1><p className="muted">{t('an.sub')}</p></div><button className="btn" onClick={exportKpis} disabled={!d}>{t('common.export')} KPI CSV</button></div>
    <div className="toolbar" role="group" aria-label="Period"><div className="seg">{RANGES.map((x) => <button key={x} aria-pressed={range === x} onClick={() => setRange(x)}>{t(`an.${x}` as Key)}</button>)}</div>
      {range === 'custom' && <form className="toolbar" onSubmit={(e: any) => { e.preventDefault(); if (from && to) setApplied({ from, to }); }}><label className="row gap small">{t('an.from')}<input type="date" required value={from} onChange={(e: any) => setFrom(e.target.value)} style={{ width: 150 }} /></label><label className="row gap small">{t('an.to')}<input type="date" required value={to} min={from} onChange={(e: any) => setTo(e.target.value)} style={{ width: 150 }} /></label><button className="btn primary sm" type="submit">{t('an.apply')}</button></form>}
      {tab === 'financial' && <label className="row gap small"><input type="checkbox" checked={test} onChange={(e: any) => setTest(e.target.checked)} />{t('an.include_test')}</label>}
      {d && <span className="muted small">{d.period.from} → {d.period.to} · {t('an.compare')}: {d.previous_period.from} → {d.previous_period.to}</span>}</div>
    <Tabs tabs={tabs} value={tab} onChange={setTab} />
    {(r.loading && !d) || (d && d.domain !== tab) ? <Skeleton rows={6} /> : r.error ? <ErrorBox e={r.error} retry={r.reload} /> : !d ? <p className="muted">{t('an.apply')}</p> : <>
      {d.warnings.length > 0 && <div role="note" aria-label={t('an.warnings')}><ul className="warnlist">{d.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul></div>}
      <div key={tab + q} className="page">{tab === 'financial' && <Financial d={d} {...lg} />}{tab === 'sales' && <Sales d={d} {...lg} />}{tab === 'operations' && <Operations d={d} />}{tab === 'estimating' && <Estimating d={d} />}{tab === 'customers' && <Customers d={d} />}</div>
      <p className="chart-note">{d.basis_note}</p></>}
  </div>;
}
