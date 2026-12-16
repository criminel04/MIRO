// Customer-side screens for features that were API-only in the first 3.1 cut: AI drafts + workspace AI settings, and support tickets.
import { useState } from 'react';
import { get, post } from '../api.ts';
import { Badge, Btn, Card, ErrorBox, Field, Skeleton, Status, Table, useAsync, useToast } from '../ui.tsx';
import { dateTime } from '../format.ts';
import { useCan } from '../session.tsx';

/** Draft generation through POST /ai/draft. Output is always shown as an unverified suggestion and waits for a person's decision. */
export function AiDrafts({ status }: { status: any }) {
  const toast = useToast(); const can = useCan(); const [agent, setAgent] = useState('business_analyst'); const [prompt, setPrompt] = useState(''); const [busy, setBusy] = useState(false); const [res, setRes] = useState<any>(null); const [err, setErr] = useState<any>(null); const [decided, setDecided] = useState<string | null>(null);
  const agents: any[] = status?.agents ?? []; const prov = status?.provider;
  const run = async () => { setBusy(true); setErr(null); setRes(null); setDecided(null); try { setRes(await post('/ai/draft', { agent, prompt })); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const decide = async (d: 'approved' | 'rejected') => { try { await post(`/ai/approvals/${res.approval_id}/decide`, { decision: d }); setDecided(d); toast(d === 'approved' ? 'Draft approved (recorded in the audit log)' : 'Draft rejected'); } catch (e) { setErr(e); } };
  return <Card title="AI drafts (human approval required)">
    <div className={`errbox ${prov?.live_verified ? 'ok' : 'warn'}`} role="note"><strong>{prov?.label ?? 'Provider status unknown'}</strong> {prov?.mock ? 'Mock output is canned text, not a language model.' : ''}{status && !status.workspace?.data_consent && !prov?.mock ? ' Workspace consent is required before data is sent to a provider (see Agents & provider).' : ''}</div>
    <div className="grid2"><Field label="Agent"><select value={agent} onChange={(e: any) => setAgent(e.target.value)}>{agents.map((a) => <option key={a.agent} value={a.agent} disabled={!a.enabled}>{a.agent.replace(/_/g, ' ')}{a.enabled ? '' : ' (disabled)'}</option>)}</select></Field></div>
    <Field label="Request" hint="The agent only sees records your own permissions allow. Do not paste secrets."><textarea rows={4} maxLength={8000} value={prompt} onChange={(e: any) => setPrompt(e.target.value)} /></Field>
    <Btn kind="primary" busy={busy} disabled={!prompt.trim() || !can('ai:use')} onClick={run}>Generate draft</Btn>
    {err && <ErrorBox e={err} />}
    {res?.refused && <div className="errbox warn" role="alert"><strong>Not sent: {String(res.rule).replace(/_/g, ' ')}.</strong> {res.message}</div>}
    {res?.draft && <div className="stack" style={{ marginTop: 16 }}><div className="row gap wrap"><Badge tone="warn">AI-generated suggestion — not a verified fact</Badge>{res.is_mock && <Badge tone="bad">MOCK</Badge>}{!res.is_mock && !res.provider_live_verified && <Badge tone="warn">provider not verified</Badge>}</div>
      <pre className="json" style={{ whiteSpace: 'pre-wrap' }}>{res.draft}</pre>
      {res.sources?.length > 0 && <details><summary>Sources used ({res.sources.length})</summary><pre className="json">{JSON.stringify(res.sources, null, 2)}</pre></details>}
      <p className="chart-note">Tokens in/out: {res.usage?.input_tokens ?? '—'} / {res.usage?.output_tokens ?? '—'}{res.usage?.usage_reported_by_provider ? '' : ' (estimated)'}; cost: {res.usage?.cost_micros == null ? 'unknown' : `${res.usage.cost_micros / 1e6} USD`}.</p>
      {decided ? <Status s={decided} /> : can('ai:approve') ? <div className="row gap"><Btn kind="primary" onClick={() => decide('approved')}>Approve draft</Btn><Btn onClick={() => decide('rejected')}>Reject</Btn></div> : <p className="muted small">An approver with ai:approve permission must decide on this draft.</p>}</div>}
  </Card>;
}

/** Workspace-level AI controls: data consent and limits (POST /ai/workspace-settings, needs ai:configure). */
export function AiWorkspaceSettings({ status, reload }: { status: any; reload: () => void }) {
  const toast = useToast(); const can = useCan(); const w = status?.workspace; const [err, setErr] = useState<any>(null);
  if (!w) return null;
  const save = async (b: any) => { try { await post('/ai/workspace-settings', b); toast('Saved'); reload(); } catch (e) { setErr(e); } };
  return <Card title="Workspace AI settings">{err && <ErrorBox e={err} />}
    <dl className="kv"><div><dt>Data consent</dt><dd>{w.data_consent ? <Badge tone="good">given {w.consent_at ? dateTime(w.consent_at) : ''}</Badge> : <Badge tone="warn">not given</Badge>}</dd></div><div><dt>Requests this hour</dt><dd>{w.requests_last_hour} / {w.requests_per_hour}</dd></div><div><dt>Tokens this month</dt><dd>{w.tokens_used_this_month} / {w.monthly_token_limit}</dd></div><div><dt>Max output tokens</dt><dd>{w.max_output_tokens}</dd></div></dl>
    {can('ai:configure') ? <div className="row gap wrap" style={{ marginTop: 12 }}>
      <Btn onClick={() => { if (w.data_consent || confirm('Confirm: excerpts of this workspace’s records may be sent to the configured AI provider when people use AI agents. You can withdraw consent at any time.')) save({ data_consent: !w.data_consent }); }}>{w.data_consent ? 'Withdraw consent' : 'Give consent'}</Btn>
      <Btn onClick={() => { const v = prompt('Requests per hour (1–10000):', String(w.requests_per_hour)); if (v) save({ ai_requests_per_hour: Number(v) }); }}>Change hourly limit</Btn></div> : <p className="muted small">Only users with ai:configure can change these settings.</p>}
  </Card>;
}

/** Support tickets to the platform operator. Internal operator notes are never returned by the API. */
export function SupportTickets() {
  const toast = useToast(); const list = useAsync(() => get('/support/tickets'), []); const [open, setOpen] = useState<string | null>(null); const [creating, setCreating] = useState(false); const [reply, setReply] = useState('');
  const one = useAsync(() => (open ? get(`/support/tickets/${open}`) : Promise.resolve(null)), [open]);
  const create = async (e: any) => { e.preventDefault(); const f = new FormData(e.target); try { const r = await post('/support/tickets', { subject: String(f.get('subject')), category: String(f.get('category')), body: String(f.get('body')) }); toast('Ticket sent'); setCreating(false); list.reload(); setOpen(r.id ?? r.data?.id ?? null); } catch (x: any) { toast(x.message, 'bad'); } };
  const send = async () => { if (!reply.trim()) return; try { await post(`/support/tickets/${open}/messages`, { body: reply }); setReply(''); one.reload(); list.reload(); } catch (x: any) { toast(x.message, 'bad'); } };
  if (list.loading && !list.data) return <Skeleton />; if (list.error) return <ErrorBox e={list.error} retry={list.reload} />;
  return <div className="stack"><Card title="Support tickets" actions={<Btn kind="primary" className="sm" onClick={() => setCreating(!creating)}>New ticket</Btn>} pad={false}>
    {creating && <form onSubmit={create} className="card-b stack"><Field label="Subject"><input name="subject" required maxLength={200} /></Field><Field label="Category"><select name="category">{['general', 'billing', 'bug', 'feature', 'security', 'data'].map((c) => <option key={c}>{c}</option>)}</select></Field><Field label="Describe the problem"><textarea name="body" rows={4} required maxLength={10000} /></Field><div><Btn kind="primary" type="submit">Send</Btn></div></form>}
    <Table cols={[{ k: 'updated_at', h: 'Updated', r: (r: any) => dateTime(r.updated_at) }, { k: 'subject', h: 'Subject' }, { k: 'category', h: 'Category' }, { k: 'status', h: 'Status', r: (r: any) => <Status s={r.status} /> }]} rows={list.data?.data ?? []} onRow={(r: any) => setOpen(r.id)} empty="No tickets yet." /></Card>
    {open && one.data?.ticket && <Card title={one.data.ticket.subject} actions={<Btn className="sm" onClick={() => setOpen(null)}>Close</Btn>}><div className="stack">{one.data.messages.map((m: any, i: number) => <div key={i} className="note"><strong>{m.author_kind === 'customer' ? 'You' : 'Support'}</strong><span className="small muted">{dateTime(m.created_at)}</span><span>{m.body}</span></div>)}<Field label="Reply"><textarea rows={3} value={reply} onChange={(e: any) => setReply(e.target.value)} /></Field><div><Btn kind="primary" onClick={send}>Send reply</Btn></div></div></Card>}</div>;
}
