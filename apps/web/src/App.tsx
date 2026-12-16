import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, get, post } from './api.ts';
import { MeCtx, nav, useMe } from './session.tsx';
import type { Me } from './session.tsx';
import { Badge, Btn, Card, ErrorBox, Field, Icon, Modal, Skeleton, ToastHost, useToast } from './ui.tsx';
import { isRtl, setFmt } from './format.ts';
import { ResourceScreen } from './screens/generic.tsx';
import { EstimateDetail, EstimatesScreen } from './screens/estimates.tsx';
import { ContractDetail, Contracts, Dashboard, Dispatch, Field_, Finance } from './screens/ops.tsx';
import { Admin, AiHub, Automation, Help, Integrations, Inventory, PortalHome, Platform } from './screens/admin.tsx';
import { syncNow, listOps } from './offline.ts';
import { LANGS, LOCALES, getLang, setLang, t } from './i18n.ts';
import type { Key, Lang } from './i18n.ts';

// Heavy, rarely-first-visited screens are split into their own chunks (d3 charts load only with Analytics / the owner console).
const Analytics = lazy(() => import('./screens/analytics.tsx').then((m) => ({ default: m.Analytics })));
const OwnerApp = lazy(() => import('./screens/owner.tsx').then((m) => ({ default: m.OwnerApp })));
const useLang = () => { const [l, set] = useState<Lang>(getLang()); useEffect(() => { const f = () => set(getLang()); window.addEventListener('sb-lang', f); return () => window.removeEventListener('sb-lang', f); }, []); return l; };

const NAV: { group: string; items: { to: string; label: string; icon: string; perm?: string; platform?: boolean }[] }[] = [
  { group: 'Overview', items: [{ to: '/dashboard', label: 'Dashboard', icon: 'home' }, { to: '/analytics', label: 'Analytics', icon: 'chart', perm: 'reports:view' }, { to: '/field', label: 'Field (mobile)', icon: 'camera', perm: 'sync:push' }] },
  { group: 'Sales', items: [{ to: '/r/leads', label: 'Leads', icon: 'users', perm: 'leads:read' }, { to: '/r/opportunities', label: 'Opportunities', icon: 'dollar', perm: 'opportunities:read' }, { to: '/r/customers', label: 'Customers', icon: 'users', perm: 'customers:read' }] },
  { group: 'Sites', items: [{ to: '/r/properties', label: 'Properties', icon: 'map', perm: 'properties:read' }, { to: '/r/zones', label: 'Zones', icon: 'map', perm: 'zones:read' }, { to: '/r/site-inspections', label: 'Inspections', icon: 'check', perm: 'site-inspections:read' }] },
  { group: 'Estimating', items: [{ to: '/estimates', label: 'Estimates', icon: 'calc', perm: 'estimates:read' }, { to: '/r/proposals', label: 'Proposals', icon: 'file', perm: 'proposals:read' }, { to: '/r/rate-cards', label: 'Rate cards', icon: 'dollar', perm: 'rate-cards:read' }, { to: '/r/services', label: 'Services', icon: 'box', perm: 'services:read' }] },
  { group: 'Contracts', items: [{ to: '/contracts', label: 'Contracts', icon: 'brief', perm: 'contracts:read' }] },
  { group: 'Operations', items: [{ to: '/r/jobs', label: 'Jobs', icon: 'truck', perm: 'jobs:read' }, { to: '/dispatch', label: 'Dispatch', icon: 'map', perm: 'jobs:read' }, { to: '/r/crews', label: 'Crews', icon: 'users', perm: 'crews:read' }, { to: '/r/employees', label: 'Employees', icon: 'users', perm: 'employees:read' }] },
  { group: 'Resources', items: [{ to: '/r/equipment', label: 'Equipment', icon: 'truck', perm: 'equipment:read' }, { to: '/r/chemicals', label: 'Chemicals', icon: 'box', perm: 'chemicals:read' }, { to: '/inventory', label: 'Inventory', icon: 'box', perm: 'inventory-items:read' }, { to: '/r/suppliers', label: 'Suppliers', icon: 'brief', perm: 'suppliers:read' }, { to: '/r/purchase-orders', label: 'Purchase orders', icon: 'file', perm: 'purchase-orders:read' }] },
  { group: 'Finance', items: [{ to: '/finance', label: 'Invoices & AR', icon: 'dollar', perm: 'invoices:read' }, { to: '/r/expenses', label: 'Expenses', icon: 'dollar', perm: 'expenses:read' }] },
  { group: 'Platform', items: [{ to: '/ai', label: 'AI & insights', icon: 'spark', perm: 'ai:use' }, { to: '/automation', label: 'Workflows', icon: 'bolt', perm: 'workflows:read' }, { to: '/integrations', label: 'Integrations', icon: 'gear', perm: 'admin:integrations' }, { to: '/admin', label: 'Administration', icon: 'shield', perm: 'admin:settings' }, { to: '/owner', label: 'Owner console', icon: 'shield', platform: true }, { to: '/help', label: 'Help', icon: 'help' }] },
];
const NAVKEY: Record<string, Key> = { '/dashboard': 'nav.dashboard', '/analytics': 'nav.analytics', '/field': 'nav.field', '/r/leads': 'nav.leads', '/r/opportunities': 'nav.opportunities', '/r/customers': 'nav.customers', '/r/properties': 'nav.properties', '/r/zones': 'nav.zones', '/r/site-inspections': 'nav.inspections', '/estimates': 'nav.estimates', '/r/proposals': 'nav.proposals', '/r/rate-cards': 'nav.rates', '/r/services': 'nav.services', '/contracts': 'nav.contracts', '/r/jobs': 'nav.jobs', '/dispatch': 'nav.dispatch', '/r/crews': 'nav.crews', '/r/employees': 'nav.employees', '/r/equipment': 'nav.equipment', '/r/chemicals': 'nav.chemicals', '/inventory': 'nav.inventory', '/r/suppliers': 'nav.suppliers', '/r/purchase-orders': 'nav.purchase', '/finance': 'nav.invoices', '/r/expenses': 'nav.expenses', '/ai': 'nav.ai', '/automation': 'nav.workflows', '/integrations': 'nav.integrations', '/admin': 'nav.admin', '/owner': 'nav.owner', '/help': 'nav.help' };
const GROUPKEY: Record<string, Key> = { Overview: 'nav.overview', Sales: 'nav.sales', Sites: 'nav.sites', Estimating: 'nav.estimating', Operations: 'nav.operations', Resources: 'nav.resources', Finance: 'nav.finance', Platform: 'nav.platform' };
const navLabel = (to: string, fallback: string) => (NAVKEY[to] ? t(NAVKEY[to]!) : fallback);
const route = () => (location.hash.replace(/^#/, '') || '/dashboard');
function useRoute() { const [r, set] = useState(route()); useEffect(() => { const f = () => set(route()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []); return r; }

function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'in' | 'up'>('in'); const [v, setV] = useState<any>({ country: 'US', currency: 'USD' }); const [err, setErr] = useState<any>(null); const [busy, setBusy] = useState(false); const [mfa, setMfa] = useState(false);
  const submit = async (e: any) => { e.preventDefault(); setBusy(true); setErr(null); try { if (mode === 'up') await post('/auth/register', v); await post('/auth/login', { email: v.email, password: v.password, ...(v.mfa_code ? { mfa_code: v.mfa_code } : {}) }); onDone(); } catch (x: any) { if (x.code === 'MFA_REQUIRED') setMfa(true); setErr(x); } finally { setBusy(false); } };
  const f = (k: string) => ({ value: v[k] ?? '', onChange: (e: any) => setV({ ...v, [k]: e.target.value }) });
  return <main className="login"><form onSubmit={submit} className="login-card" aria-labelledby="lt"><div className="logo big">SB</div><h1 id="lt">SITEBID PRO</h1><p className="muted">{t('login.title')}</p><LangMenu />{err && <ErrorBox e={err} />}
    {mode === 'up' && <><Field label={t('login.company')}><input required {...f('company')} /></Field><Field label={t('login.yourname')}><input required {...f('name')} /></Field></>}
    <Field label={t('login.email')}><input type="email" required autoComplete="username" {...f('email')} /></Field><Field label={t('login.password')} hint={mode === 'up' ? 'At least 12 characters, not a common password.' : undefined}><input type="password" required autoComplete={mode === 'up' ? 'new-password' : 'current-password'} {...f('password')} /></Field>
    {mode === 'up' && <div className="grid2"><Field label="Country (ISO)"><input maxLength={2} {...f('country')} /></Field><Field label="Currency"><select {...f('currency')}><option>USD</option><option>GBP</option><option>EUR</option></select></Field></div>}
    {mfa && <Field label={t('login.mfa')}><input inputMode="numeric" autoComplete="one-time-code" {...f('mfa_code')} /></Field>}
    <Btn kind="primary" type="submit" busy={busy} className="wide">{mode === 'in' ? t('login.signin') : t('login.create')}</Btn><button type="button" className="link" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setErr(null); }}>{mode === 'in' ? t('login.new') : t('login.have')}</button></form></main>;
}

function Palette({ onClose }: { onClose: () => void }) {
  const { me } = useMe(); const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]); const [i, setI] = useState(0); const can = (p?: string) => !p || me.permissions.includes(p);
  const pages = NAV.flatMap((g) => g.items).filter((x) => can(x.perm) && (!x.platform || me.user.is_platform_admin)).map((x) => ({ title: navLabel(x.to, x.label), subtitle: 'Go to', link: x.to, type: 'page' }));
  useEffect(() => { if (q.length < 2) { setHits([]); return; } const t = setTimeout(() => get(`/search?q=${encodeURIComponent(q)}`).then((r) => setHits(r.results)).catch(() => setHits([])), 150); return () => clearTimeout(t); }, [q]);
  const items = [...pages.filter((p) => p.title.toLowerCase().includes(q.toLowerCase())).slice(0, 8), ...hits.map((h) => ({ ...h, subtitle: `${h.type} · ${h.subtitle ?? ''}`, link: h.type === 'estimates' ? `/estimates/${h.id}` : h.type === 'contracts' ? `/contracts/${h.id}` : `/r/${h.type}` }))];
  const go = (it: any) => { nav(it.link); onClose(); };
  return <div className="modal-bg top" onMouseDown={(e: any) => e.target === e.currentTarget && onClose()}><div className="palette" role="dialog" aria-modal="true" aria-label="Command palette"><input autoFocus role="combobox" aria-expanded="true" aria-controls="pal-list" placeholder="Search records or jump to a page…" value={q} onChange={(e: any) => { setQ(e.target.value); setI(0); }} onKeyDown={(e: any) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(i + 1, items.length - 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(i - 1, 0)); } if (e.key === 'Enter' && items[i]) go(items[i]); }} /><ul id="pal-list" role="listbox">{items.map((it, k) => <li key={k} role="option" aria-selected={k === i} className={k === i ? 'on' : ''} onMouseEnter={() => setI(k)} onClick={() => go(it)}><strong>{it.title}</strong><span className="muted small">{it.subtitle}</span></li>)}{!items.length && <li className="muted">No matches</li>}</ul></div></div>;
}

function LangMenu() {
  const l = useLang();
  return <label className="lang"><span className="sr-only">{t('common.language')}</span><select aria-label={t('common.language')} value={l} onChange={(e: any) => { setLang(e.target.value as Lang); setFmt({ locale: LOCALES[e.target.value as Lang] }); }}>{(Object.keys(LANGS) as Lang[]).map((k) => <option key={k} value={k}>{LANGS[k]}</option>)}</select></label>;
}
function Shell({ children, route: r }: any) {
  const { me, refresh, logout } = useMe(); const toast = useToast(); useLang();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sb_collapsed') === '1'); const [mobileNav, setMobileNav] = useState(false); const [pal, setPal] = useState(false); const [theme, setTheme] = useState(() => localStorage.getItem('sb_theme') ?? 'auto'); const [notes, setNotes] = useState<any[]>([]); const [showN, setShowN] = useState(false); const [queued, setQueued] = useState(0); const [online, setOnline] = useState(navigator.onLine); const [ws, setWs] = useState(false);
  useEffect(() => { document.documentElement.dataset.theme = theme === 'auto' ? '' : theme; try { localStorage.setItem('sb_theme', theme); } catch { /* */ } }, [theme]);
  useEffect(() => { try { localStorage.setItem('sb_collapsed', collapsed ? '1' : '0'); } catch { /* */ } }, [collapsed]);
  useEffect(() => { setMobileNav(false); }, [r]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPal(true); } else if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) { e.preventDefault(); setPal(true); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  useEffect(() => { const upd = async () => setQueued((await listOps()).filter((o) => o.status === 'queued').length); upd(); const on = () => { setOnline(true); syncNow().then(upd); }; const off = () => setOnline(false); window.addEventListener('sb-queue', upd); window.addEventListener('online', on); window.addEventListener('offline', off); return () => { window.removeEventListener('sb-queue', upd); window.removeEventListener('online', on); window.removeEventListener('offline', off); }; }, []);
  useEffect(() => { if (me.permissions.includes('notifications:read')) get('/notifications?limit=10').then((x) => setNotes(x.data)).catch(() => {}); }, [r]);
  const can = (p?: string) => !p || me.permissions.includes(p);
  const switchTo = async (id: string) => { await post('/auth/switch-tenant', { tenant_id: id }); await refresh(); nav('/dashboard'); toast('Workspace switched'); setWs(false); };
  const NavList = <nav aria-label="Main">{NAV.map((g) => { const items = g.items.filter((i) => can(i.perm) && (!i.platform || me.user.is_platform_admin)); return items.length ? <div key={g.group} className="nav-g">{!collapsed && <div className="nav-h">{GROUPKEY[g.group] ? t(GROUPKEY[g.group]!) : g.group}</div>}{items.map((i) => <a key={i.to} href={`#${i.to}`} className={r === i.to || r.startsWith(i.to + '/') ? 'on' : ''} title={navLabel(i.to, i.label)} aria-current={r === i.to ? 'page' : undefined}><Icon n={i.icon} />{!collapsed && <span>{navLabel(i.to, i.label)}</span>}</a>)}</div> : null; })}</nav>;
  const quick = [['New estimate', '/estimates'], ['New customer', '/r/customers'], ['New lead', '/r/leads']].filter(([, to]) => can(to === '/estimates' ? 'estimates:write' : to.includes('customers') ? 'customers:write' : 'leads:write'));
  const [qc, setQc] = useState(false);
  return <div className={`shell ${collapsed ? 'collapsed' : ''}`}>
    <a href="#main" className="skip">{t('common.skip')}</a>
    <aside className={`side ${mobileNav ? 'open' : ''}`}><div className="brand"><div className="logo">SB</div>{!collapsed && <strong>SITEBID PRO</strong>}</div>{NavList}<button className="collapse" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Icon n="chev" /></button></aside>
    {mobileNav && <div className="scrim" onClick={() => setMobileNav(false)} />}
    <div className="main-col">
      {!!me.tenant.is_demo && <div className="demo-banner" role="status">DEMO WORKSPACE — fictional data. <button className="link" onClick={async () => { if (confirm('Reset the demo workspace? All demo data will be replaced.')) { try { const x = await post('/demo/reset'); await post('/auth/switch-tenant', { tenant_id: x.tenant_id }); location.reload(); } catch (e: any) { toast(e.message, 'bad'); } } }}>Reset demo</button></div>}
      {!online && <div className="demo-banner warn" role="status">You are offline. Field changes are saved on this device{queued ? ` (${queued} waiting)` : ''}.</div>}
      <header className="topbar">
        <button className="icon-btn mob" onClick={() => setMobileNav(true)} aria-label="Open menu"><Icon n="menu" /></button>
        <button className="search-btn" onClick={() => setPal(true)} aria-label="Search (Ctrl+K)"><Icon n="search" /><span>{t('common.search')}</span><kbd>Ctrl K</kbd></button>
        <div className="grow" />
        <div className="menu-wrap"><Btn onClick={() => setQc(!qc)} aria-haspopup="menu" aria-expanded={qc}><Icon n="plus" /> <span className="hide-s">Create</span></Btn>{qc && <div className="menu" role="menu">{quick.map(([l, to]) => <a key={to} role="menuitem" href={`#${to}`} onClick={() => setQc(false)}>{l}</a>)}</div>}</div>
        {can('ai:use') && <a className="btn" href="#/ai"><Icon n="spark" /> <span className="hide-s">AI</span></a>}
        {queued > 0 && <Badge tone="warn">{queued} to sync</Badge>}
        <LangMenu /><div className="menu-wrap"><button className="icon-btn" aria-label={`Notifications (${notes.filter((n) => !n.read_at).length} unread)`} onClick={() => setShowN(!showN)}><Icon n="bell" />{notes.some((n) => !n.read_at) && <span className="pip" />}</button>{showN && <div className="menu wide" role="dialog" aria-label="Notifications">{notes.length ? notes.map((n) => <div key={n.id} className="note"><strong>{n.title}</strong><span className="muted small">{n.body}</span></div>) : <div className="note muted">No notifications</div>}</div>}</div>
        <button className="icon-btn" aria-label={t('common.theme')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon n={theme === 'dark' ? 'sun' : 'moon'} /></button>
        <div className="menu-wrap"><button className="avatar" onClick={() => setWs(!ws)} aria-haspopup="menu" aria-expanded={ws} aria-label="Account and workspace">{(me.user.name || me.user.email)[0]!.toUpperCase()}</button>{ws && <div className="menu wide" role="menu"><div className="note"><strong>{me.user.name}</strong><span className="muted small">{me.user.email} · {me.role}</span></div><div className="nav-h">Workspaces</div>{me.tenants.map((t: any) => <button key={t.id ?? t.tenant_id} role="menuitem" onClick={() => switchTo(t.id ?? t.tenant_id)}>{t.name ?? t.tenant_name} {(t.id ?? t.tenant_id) === me.tenant.id && '✓'}</button>)}<button role="menuitem" onClick={logout}>{t('common.signout')}</button></div>}</div>
      </header>
      <main id="main" tabIndex={-1} className="content"><div key={r.split('/').slice(0, 2).join('/')} className="page">{children}</div></main>
      <nav className="bottom" aria-label="Quick">{[['/dashboard', 'Home', 'home'], ['/field', 'Jobs', 'truck'], ['/estimates', 'Bids', 'calc'], ['/r/customers', 'People', 'users']].map(([to, l, ic]) => <a key={to} href={`#${to}`} className={r === to ? 'on' : ''}><Icon n={ic!} /><span>{l}</span></a>)}</nav>
    </div>{pal && <Palette onClose={() => setPal(false)} />}</div>;
}

function Router({ r }: { r: string }) {
  const parts = r.split('/').filter(Boolean); const [a, b] = parts;
  switch (a) { case 'dashboard': return <Dashboard />; case 'r': return <ResourceScreen name={b!} />; case 'estimates': return b ? <EstimateDetail id={b} /> : <EstimatesScreen />; case 'contracts': return b ? <ContractDetail id={b} /> : <Contracts />; case 'field': return <Field_ />; case 'dispatch': return <Dispatch />; case 'finance': return <Finance />; case 'inventory': return <Inventory />; case 'ai': return <AiHub />; case 'automation': return <Automation />; case 'integrations': return <Integrations />; case 'admin': return <Admin />; case 'platform': return <Platform />; case 'analytics': return <Suspense fallback={<Skeleton rows={6} />}><Analytics /></Suspense>; case 'help': return <Help />; case 'portal': return <PortalHome />; default: return <Card title="Page not found"><p>That page does not exist.</p><a href="#/dashboard">Go to dashboard</a></Card>; }
}
export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined); const r = useRoute();
  const refresh = async () => { try { const m = await get('/auth/me'); setFmt({ locale: m.tenant?.locale ?? 'en-US', currency: m.tenant?.currency ?? 'USD', timeZone: m.tenant?.timezone ?? 'UTC', unit: m.tenant?.unit_system ?? 'imperial' }); document.documentElement.lang = m.tenant?.locale ?? 'en'; document.documentElement.dir = isRtl(m.tenant?.locale ?? 'en') ? 'rtl' : 'ltr'; if (m.tenant?.brand_color) document.documentElement.style.setProperty('--brand', m.tenant.brand_color); setMe(m); } catch (e: any) { if (e.status === 0) { setMe((x: any) => x ?? null); } else setMe(null); } };
  useEffect(() => { refresh(); }, []);
  const logout = async () => { try { await post('/auth/logout'); } catch { /* */ } setMe(null); nav('/dashboard'); };
  useEffect(() => { if (me && me.role === 'customer_portal' && !r.startsWith('/portal')) nav('/portal'); }, [me, r]);
  if (me === undefined) return <div className="login"><Skeleton /></div>;
  if (me === null) return <Login onDone={refresh} />;
  if (!me.tenant?.id) return <main className="login"><div className="login-card"><h1>No workspace</h1><p>Your account has no active workspace.</p><Btn onClick={logout}>Sign out</Btn></div></main>;
  if (r.startsWith('/owner')) {
    if (!me.user.is_platform_admin) return <MeCtx.Provider value={{ me, refresh, logout }}><Shell route="/dashboard"><Card title={t('common.notfound')}><p>This area is not available to your account.</p><a href="#/dashboard">{t('nav.dashboard')}</a></Card></Shell></MeCtx.Provider>;
    return <MeCtx.Provider value={{ me, refresh, logout }}><Suspense fallback={<div className="login"><Skeleton /></div>}><OwnerApp route={r} me={me} logout={logout} /></Suspense></MeCtx.Provider>;
  }
  return <MeCtx.Provider value={{ me, refresh, logout }}><Shell route={r}><Router r={r} /></Shell></MeCtx.Provider>;
}
export const Root = () => <ToastHost><Suspense fallback={null}><App /></Suspense></ToastHost>;
