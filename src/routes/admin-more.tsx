// Admin: Treasury (coverage of Champion payouts), AI agents inbox, WhatsApp, Plans & gifts, user import.
import { get, post } from '../lib/router';
import { translate } from '../lib/i18n';
import { render } from '../views/render';
import { AdminLayout } from '../views/layout';
import { metaPixelId } from '../lib/tracking';
import { runOrRequestJob } from '../lib/jobs';
import { Box, Kpis, Table, Act, F, Form, N, D, S, naira } from '../views/admin/ui';
import { Csrf } from '../views/components';
import { q, now } from '../lib/db';
import { coverage, receivables, latestCash, treasurySnapshot } from '../lib/treasury';
import { AGENTS, ACTION_KINDS, AGENT_JOBS, agentOn, executeAction, rejectAction, opsTrailDraft, opsLotDraft, researchProspects, syncLeads, type AgentName } from '../lib/agents';
import { aiLive, callsToday, agentMode, aiProvider, providerName, providerReady } from '../lib/ai';
import { lessonScore, scoreOutcomes, type Lesson } from '../lib/learning';
import { CHANNELS, CHANNEL_NAMES, CHANNEL_SETUP, channelReady, wantedChannels, runSocial, runEmail, CAMPAIGN_KEYS, publishDueSocial, postIntroSeries, INTRO_TOPICS, type Channel } from '../lib/marketing';
import { savePublicImage as saveImg } from '../lib/uploads';
import { marketOn, openListings, quote, buyUnits, houseUser } from '../lib/market';
import { userById as uById } from '../lib/auth';
import { testModeAvailable, simulatedPayments, addSampleLots, clearTestData, testTables } from '../lib/testmode';
import { randomToken, isEmail } from '../lib/util';
import { handleInbound, waLive, sendWhatsApp } from '../lib/whatsapp';
import { planSaved } from '../lib/plans';
import { importUsers, parseCsv } from '../lib/account';
import { getLot, allLots, siteStats } from '../lib/trading';
import { settings, setSetting } from '../lib/settings';
import { savePublicImage } from '../lib/uploads';
import { audit } from '../lib/audit';
import { parseNaira, fmtNGN } from '../lib/util';
import { config } from '../lib/config';
import { libraryStats, parseContactsDetailed, importContacts, runLibrary, seedLibrary, renderNewsletter, type ListName } from '../lib/library';
import { BLOG, NEWSLETTERS, SEQUENCES, RESPONSES } from '../content/library';
import { PLAYBOOK_DOC, PROMISE, SEGMENTS, LOCATIONS, PILLARS, GUARDRAILS, SOURCES } from '../content/playbook';
import { marked } from '../lib/markdown';
import { agentLabel } from '../lib/personas';
import { libraryCover, newsletterCover } from '../lib/covers';
import { creditStatus, creditLine } from '../lib/aicost';
import { chatWithChief, chatHistory, agentsFor } from '../lib/chiefchat';
import { endInstruction } from '../lib/instructions';
import { xlsxRows, isXlsx, isOldXls } from '../lib/xlsx';
import { scanContacts, scanStats } from '../lib/emailcheck';
import { emailHealth, rates, type HealthRow } from '../lib/emailhealth';
import { marketingDailyCap, marketingQueued, quotaSummary } from '../lib/notify';
import { decide as chiefDecide, rolesOf, runChief, triage as chiefTriage, approveSafe as chiefApproveSafe, assignTask, lotPct as chiefLotPct, TASK_KINDS, type TaskKind } from '../lib/chief';
import { escapeHtml } from '../lib/notify';
import { metaAuth, metaConfigured, metaAuthUrl, metaExchange, metaPages, metaChoosePage, metaDisconnect, metaRedirect, metaWhoAmI } from '../lib/meta';
import { liAuth, liConfigured, liAuthUrl, liExchange, liAdminPages, liChoosePage, liDisconnect, liDaysLeft, liRedirect, liToken } from '../lib/linkedin';
import { hmac, safeEqual } from '../lib/util';
import { HttpError, type Ctx } from '../lib/http';
import { telegramStats, telegramAds, botLink, channelUrl, tgLive, setupTelegramBot, draftTelegramAds, telegramConversations, replyOnTelegram } from '../lib/telegram';
import { campaignFamily } from '../lib/emailhealth';

const page = (c: Ctx, title: string, body: React.ReactNode, actions?: React.ReactNode) => render(c, <AdminLayout title={title} actions={actions}>{body}</AdminLayout>);
const pct = (r: number | null) => (r === null ? '—' : `${(r * 100).toFixed(0)}%`);

// ============ Treasury ============
get('/admin/treasury', 'admin:finance', (c) => {
  const hs = [7, 30, 60, 90].map(coverage);
  const recv = receivables();
  const cash = latestCash();
  const snap = treasurySnapshot();
  const brief = q.get<any>("SELECT * FROM agent_actions WHERE agent='treasury' ORDER BY id DESC LIMIT 1");
  page(c, 'Treasury', <>
    <p className="muted">Champions are paid on the payout date from Kitovu's balance sheet, whether or not the buyer has paid. This page shows whether cash, the credit line and buyer money due will cover what is owed.</p>
    <Kpis items={hs.map((h) => [`Due in ${h.horizon} days`, <N k={h.due.total} />, `${h.due.count} trades · available ${fmtNGN(h.available)} · coverage ${pct(h.ratio)}`] as [string, React.ReactNode, string])} />
    <div className="btn-row">{hs.map((h) => <span key={h.horizon} className={`tag cov-${h.level}`}>{h.horizon}d: {h.level === 'unknown' ? 'no cash position' : h.level}</span>)}</div>
    {brief && <Box title={`Treasury agent brief · ${brief.created_at.slice(0, 10)}`}><pre className="pre">{brief.summary}</pre></Box>}
    <div className="grid-2 top">
      <Box title="Cash position">
        {cash ? <p>Last recorded <b><N k={cash.amount} /></b> cash + <b><N k={cash.credit_line} /></b> undrawn credit line, as of <D v={cash.as_of} />. {cash.note && <span className="muted">({cash.note})</span>}</p> : <p className="flash flash-error">No cash position recorded. Coverage cannot be checked until you add one.</p>}
        <Form action="/admin/treasury/cash" submit="Record cash position">
          <F label="Cash available for payouts (₦)" name="amount" required hint="Paystack balance + Kitovu bank accounts set aside for Champion payouts." />
          <F label="Undrawn credit line (₦)" name="credit_line" value="0" />
          <F label="As of" name="as_of" type="date" value={now().slice(0, 10)} required />
          <F label="Note" name="note" />
        </Form>
      </Box>
      <Box title="Overdue buyers (Kitovu is covering these payouts)">
        {snap.overdue.length === 0 ? <p className="muted">No buyer is overdue.</p> : <Table rows={snap.overdue} cols={[['Lot', (r) => r.lot], ['Buyer', (r) => r.buyer], ['Outstanding', (r) => <N k={r.outstanding} />, 'num'], ['Days late', (r) => r.days]]} />}
        {snap.missingBuyerTerms.length > 0 && <p className="small">Add the buyer contract value and due date for: <b>{snap.missingBuyerTerms.join(', ')}</b> (below).</p>}
      </Box>
    </div>
    <Box title="Buyer receivables by lot">
      <Table rows={recv} cols={[
        ['Lot', (r) => <><a href={`/admin/lots/${r.id}`}><b>{r.code}</b></a><br /><span className="muted small">{r.title}</span></>], ['Buyer', (r) => r.buyer_name || r.buyer_type], ['Status', (r) => <S s={r.overdue ? 'overdue' : r.status} />],
        ['Buyer owes', (r) => r.buyer_amount ? <N k={r.buyer_amount} /> : <span className="muted">not set</span>, 'num'], ['Received', (r) => <N k={r.received} />, 'num'], ['Due', (r) => <D v={r.buyer_due_at} />],
        ['Owed to Champions', (r) => <><N k={r.champions_owed} /><br /><span className="muted small">from <D v={r.champions_due_at} /></span></>, 'num'],
        ['', (r) => <details><summary className="small">Update</summary>
          <form method="post" action={`/admin/treasury/lots/${r.id}/terms`} className="form-grid"><Csrf />
            <F label="Buyer contract value (₦)" name="buyer_amount" value={naira(r.buyer_amount)} /><F label="Buyer payment due" name="buyer_due_at" type="date" value={r.buyer_due_at?.slice(0, 10)} />
            <div className="form-actions"><button className="btn btn-ghost btn-sm">Save terms</button></div></form>
          <form method="post" action={`/admin/treasury/lots/${r.id}/payment`} className="form-grid"><Csrf />
            <F label="Buyer payment received (₦)" name="amount" required /><F label="Received on" name="received_at" type="date" value={now().slice(0, 10)} /><F label="Note / bank reference" name="note" />
            <div className="form-actions"><button className="btn btn-green btn-sm">Record payment</button></div></form></details>],
      ]} />
    </Box>
    <div className="btn-row"><Act action="/admin/agents/run/treasury" label="Run treasury agent now" /></div>
  </>);
});
post('/admin/treasury/cash', 'admin:finance', (c) => {
  const amount = parseNaira(c.body.amount);
  if (!amount && c.str('amount') !== '0') return c.redirect('/admin/treasury', ['error', 'Enter the cash amount.']);
  q.insert('cash_positions', { amount, credit_line: parseNaira(c.body.credit_line), note: c.str('note', 200) || null, as_of: new Date(`${c.str('as_of', 10)}T12:00:00Z`).toISOString(), created_by: c.user!.id, created_at: now() });
  audit(c.user!.id, 'treasury.cash', undefined, { amount }, c.ip);
  c.redirect('/admin/treasury', ['ok', 'Cash position recorded.']);
});
post('/admin/treasury/lots/:id/terms', 'admin:finance', (c) => {
  const l = getLot(Number(c.params.id)); if (!l) throw new HttpError(404, 'Not found');
  const due = c.str('buyer_due_at', 10);
  q.run('UPDATE lots SET buyer_amount=?, buyer_due_at=? WHERE id=?', parseNaira(c.body.buyer_amount) || null, due ? new Date(`${due}T12:00:00Z`).toISOString() : null, l.id);
  audit(c.user!.id, 'lot.buyer_terms', `lot:${l.id}`, { amount: c.body.buyer_amount, due }, c.ip);
  c.back('/admin/treasury', ['ok', 'Buyer terms saved.']);
});
post('/admin/treasury/lots/:id/payment', 'admin:finance', (c) => {
  const l = getLot(Number(c.params.id)); if (!l) throw new HttpError(404, 'Not found');
  const amount = parseNaira(c.body.amount);
  if (!amount) return c.back('/admin/treasury', ['error', 'Enter the amount received.']);
  q.insert('buyer_payments', { lot_id: l.id, amount, received_at: new Date(`${c.str('received_at', 10) || now().slice(0, 10)}T12:00:00Z`).toISOString(), note: c.str('note', 200) || null, created_by: c.user!.id, created_at: now() });
  audit(c.user!.id, 'lot.buyer_payment', `lot:${l.id}`, { amount }, c.ip);
  c.back('/admin/treasury', ['ok', `Recorded ${fmtNGN(amount)} from the buyer.`]);
});

// ============ AI agents ============
function payloadView(a: any) {
  const p = JSON.parse(a.payload || '{}');
  if (a.kind === 'send_message') return <><b>{p.title}</b><pre className="pre">{p.body}</pre></>;
  if (a.kind === 'reply_ticket') return <pre className="pre">{p.reply}</pre>;
  if (a.kind === 'trail_update') return <><b>{p.stage}</b><pre className="pre">{p.note}</pre></>;
  if (a.kind === 'draft_newsletter') return <><b>{p.subject}</b><pre className="pre">{p.body}</pre></>;
  if (a.kind === 'social_posts') return <>{(p.posts || []).map((x: string, i: number) => <pre key={i} className="pre">{x}</pre>)}</>;
  if (a.kind === 'admin_alert') return <pre className="pre">{p.body}</pre>;
  if (a.kind === 'publish_social') { const post = q.get<any>('SELECT image_path, channels FROM social_posts WHERE id=?', p.post_id); return <div className="post-preview">{post?.image_path && <img src={`/uploads/${post.image_path}`} alt="" width={180} height={180} />}<div><pre className="pre">{p.text}</pre><p className="muted small">Goes to: {String(post?.channels || '').split(',').filter(Boolean).map((ch) => `${CHANNEL_NAMES[ch as Channel]}${channelReady(ch) ? '' : ' (copy & post)'}`).join(', ') || 'no channels selected'} · {'{link}'} becomes a tracked link per channel</p></div></div>; }
  if (a.kind === 'send_campaign') return <><b>{p.title}</b><pre className="pre">{p.body}</pre><p className="muted small">{(p.recipients || []).length} recipients · placeholders like {'{name}'} are filled per person · tracked button + unsubscribe link added</p></>;
  if (a.kind === 'send_invite' || a.kind === 'send_outreach') return <><b>{p.title}</b><pre className="pre">{p.body}</pre>{p.lesson_id && <p className="muted small">From learned template #{p.lesson_id}</p>}</>;
  if (a.kind === 'save_prospects') return <Table rows={p.organisations || []} cols={[['Organisation', (o: any) => <><b>{o.name}</b><br /><span className="muted small">{o.location}</span></>], ['Contact', (o: any) => <span className="small">{o.email || o.phone || '—'}{o.website && <><br /><a href={o.website} target="_blank" rel="noopener">{o.website}</a></>}</span>], ['Why', (o: any) => <span className="small">{o.why}</span>]]} />;
  return <pre className="pre">{JSON.stringify(p, null, 2)}</pre>;
}
/** Which payload field an admin may edit before approving. */
const EDITABLE: Record<string, string> = { send_message: 'body', reply_ticket: 'reply', trail_update: 'note', draft_newsletter: 'body', send_invite: 'body', send_outreach: 'body', publish_social: 'text', send_campaign: 'body' };

get('/admin/agents', 'admin:any', async (c) => {
  const credit = await creditStatus();
  const status = String(c.query.status || 'proposed');
  const agent = String(c.query.agent || '');
  const rows = q.all<any>(`SELECT a.*, u.first_name, u.last_name FROM agent_actions a LEFT JOIN users u ON u.id=a.target_user_id WHERE (?='all' OR a.status=?) AND (?='' OR a.agent=?) ORDER BY CASE a.risk WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, a.id DESC LIMIT 60`, status, status, agent, agent);
  const runs = q.all<any>('SELECT agent, COUNT(*) n, SUM(tokens_in) tin, SUM(tokens_out) tout, SUM(CASE WHEN status!=\'ok\' THEN 1 ELSE 0 END) errs FROM agent_runs WHERE created_at>=? GROUP BY agent', new Date(Date.now() - 30 * 864e5).toISOString());
  const s = settings();
  const lots = allLots().filter((l) => ['open', 'filled', 'active'].includes(l.status));
  page(c, 'AI agents', <>
    <p className="muted">Agents propose; people decide. Agents cannot move money, approve withdrawals or change balances. Autonomy: <b>{s.agent_autonomy === 'auto_low' ? 'low-risk messages send automatically' : 'everything waits for review'}</b>{c.can('super') && <> (<a href="/admin/settings#agents">change</a>)</>}.</p>
    <section className="card admin-box mode-switch">
      <div className="box-head"><h2>How the agents think</h2>
        <span className="btn-row">{c.can('super') ? (['rules', 'ai'] as const).map((m) => <Act key={m} action="/admin/agents/mode" fields={{ mode: m }} label={m === 'ai' ? 'AI' : 'Rules'} tone={s.agent_mode === m ? 'primary' : 'ghost'} />) : <b>{s.agent_mode === 'ai' ? 'AI' : 'Rules'}</b>}</span></div>
      <p className="small">{s.agent_mode === 'ai'
        ? aiLive() ? <>AI is on: agents use <b>{providerName(aiProvider())}</b> (<b>{aiProvider() === 'anthropic' ? config.aiModel : config.openaiModel}</b> / <b>{aiProvider() === 'anthropic' ? config.aiModelFast : config.openaiModelFast}</b>; {callsToday()} of {s.agent_daily_limit} calls in the last 24 hours) and every approved result teaches the rules.</> : <><b>AI is selected but there is no AI key on the server</b> (ANTHROPIC_API_KEY or OPENAI_API_KEY), so agents are using rules until a key is added.</>
        : <>Rules are on: agents use the FAQs, built-in templates and <a href="/admin/agents/learning">what they have learned</a> from AI and from your approvals. No model calls, no cost. Web research for new organisations pauses.</>}</p>
    </section>
    <Box title="AI provider">
      <p className="small muted">Which AI the agents use. Keys live on the server: <code>ANTHROPIC_API_KEY</code> for Claude, <code>OPENAI_API_KEY</code> for OpenAI (or another service that works like OpenAI, such as Google Gemini, DeepSeek or OpenRouter, with <code>OPENAI_BASE_URL</code>). Finding new organisations on the web always uses Claude.</p>
      <Table rows={(['anthropic', 'openai'] as const).map((p) => ({ p }))} cols={[
        ['Provider', (r) => <><b>{providerName(r.p)}</b>{aiProvider() === r.p ? <span className="tag tag-green" style={{ marginLeft: 6 }}>in use</span> : null}</>],
        ['Key on server', (r) => providerReady(r.p) ? 'Yes' : <span className="muted">No</span>],
        ['Models (main / fast)', (r) => <span className="small">{r.p === 'anthropic' ? `${config.aiModel} / ${config.aiModelFast}` : `${config.openaiModel} / ${config.openaiModelFast}`}</span>],
        ['', (r) => c.can('super') && providerReady(r.p) && s.ai_provider !== r.p ? <Act action="/admin/agents/provider" fields={{ provider: r.p }} label="Use this" /> : null],
      ]} />
      {c.can('super') ? <div className="btn-row" style={{ marginTop: 8 }}><Act action="/admin/agents/fallback" fields={{ on: s.ai_fallback ? '0' : '1' }} label={s.ai_fallback ? 'Turn off automatic fallback' : 'Turn on automatic fallback'} /><span className="small muted">{s.ai_fallback ? 'On: if the provider in use fails (credit run out, outage), the agents try the other one.' : 'Off: agents only use the provider above.'}</span></div> : null}
    </Box>
    <Box title="Claude credit">
      <p>{creditLine(credit)}</p>
      <p className="small muted">Anthropic doesn’t share the balance itself, so record it here each time you top up (it’s on the Claude Console under Settings → Billing). Spending since then comes from Anthropic’s cost report{config.anthropicAdminKey ? '' : <>, which needs an <b>Admin API key</b> (Console → Settings → Admin keys) saved on the server as <code>ANTHROPIC_ADMIN_KEY</code></>}. The figures cover everything on your Anthropic account, not only ComboTrader. Adaeze includes them in her morning brief and warns you {s.ai_credit_low_days} days before it runs out.</p>
      {c.can('super') ? <Form action="/admin/agents/credit" submit="Save balance"><F label="Credit balance now (US$)" name="usd" type="number" step="0.01" value={credit.creditSet ?? ''} /></Form> : null}
    </Box>
    <div className="btn-row">
      {['proposed', 'approved', 'auto', 'rejected', 'failed', 'all'].map((st) => <a key={st} className={`btn btn-sm ${st === status ? 'btn-primary' : 'btn-ghost'}`} href={`/admin/agents?status=${st}${agent ? `&agent=${agent}` : ''}`}>{st} {st === 'proposed' ? `(${q.val("SELECT COUNT(*) FROM agent_actions WHERE status='proposed'")})` : ''}</a>)}
    </div>
    {rows.length === 0 ? <Box><p className="muted">Nothing here.</p></Box> : rows.map((a) => (
      <section key={a.id} className={`card admin-box agent-card risk-${a.risk}`}>
        <div className="box-head"><h2>{a.title}</h2><span className="btn-row"><S s={a.status} /><span className="tag tag-grey">{AGENTS[a.agent as AgentName]?.name || a.agent}</span><span className="tag tag-grey">risk: {a.risk}</span></span></div>
        <p className="muted small"><D v={a.created_at} time />{a.first_name && <> · <a href={`/admin/champions/${a.target_user_id}`}>{a.first_name} {a.last_name}</a></>}{a.summary && a.kind !== 'admin_alert' && <> · {a.summary.slice(0, 300)}</>}</p>
        {payloadView(a)}
        {a.result && <p className="small">Result: {a.result}</p>}
        {a.status === 'proposed' && a.kind !== 'social_posts' && (
          <form method="post" action={`/admin/agents/${a.id}/approve`} className="form-grid"><Csrf />
            {EDITABLE[a.kind] && <F label="Edit before approving (optional)" name="edit" type="textarea" rows={4} value={JSON.parse(a.payload)[EDITABLE[a.kind]]} />}
            <div className="form-actions btn-row"><button className="btn btn-green btn-sm" type="submit">Approve & run</button></div>
          </form>)}
        {a.status === 'proposed' && <div className="btn-row"><Act action={`/admin/agents/${a.id}/reject`} label={a.kind === 'social_posts' ? 'Done' : 'Reject'} tone={a.kind === 'social_posts' ? 'ghost' : 'danger'} /></div>}
      </section>
    ))}
    <div className="grid-2 top">
      <Box title="Agents" id="run">
        <Table rows={Object.entries(AGENTS)} cols={[['Agent', ([k, v]) => <><b>{v.name}</b> {agentOn(k as AgentName) ? '' : <span className="tag tag-grey">off</span>} <span className={`tag ${agentMode(k) === 'ai' && aiLive() ? 'tag-green' : 'tag-grey'}`}>{agentMode(k) === 'ai' && aiLive() ? 'AI' : 'Rules'}</span><br /><span className="muted small">{v.what}</span>
          {c.can('super') && <form method="post" action={`/admin/agents/mode/${k}`} className="agent-mode"><Csrf />
            <select name="mode" defaultValue={(() => { try { return JSON.parse(String(s.agent_modes || '{}'))[k] || ''; } catch { return ''; } })()} aria-label={`Mode for ${v.name}`} data-autosubmit>
              <option value="">Follow the switch</option><option value="ai">Always AI</option><option value="rules">Always rules</option></select>
            <noscript><button className="btn btn-ghost btn-sm" type="submit">Set</button></noscript></form>}</>],
          ['Last 30 days', ([k]) => { const r = runs.find((x) => x.agent === k); return r ? <span className="small">{r.n} runs · {(r.tin || 0) + (r.tout || 0)} tokens{r.errs ? ` · ${r.errs} errors` : ''}</span> : <span className="muted small">—</span>; }],
          ['', ([k]) => AGENT_JOBS[k] ? <Act action={`/admin/agents/run/${k}`} label="Run now" /> : null]]} />
        <p className="small"><a href="/admin/agents/learning">What the agents have learned →</a> · <a href="/admin/prospects">Prospects →</a></p>
      </Box>
      <Box title="Ops copilot">
        <Form action="/admin/agents/ops/trail" multipart submit="Draft Trail update">
          <F label="Lot" name="lot_id" options={lots.map((l) => [String(l.id), `${l.code} · ${l.title}`])} />
          <F label="Field notes (rough is fine)" name="notes" type="textarea" rows={4} required hint="e.g. “collected 12t from Ogbomoso cluster today, moisture 11%, trucks to warehouse tomorrow”" />
          <div className="field"><label htmlFor="a-photo">Photo (optional)</label><input id="a-photo" type="file" name="photo" accept="image/*" /></div>
        </Form>
        <hr />
        <Form action="/admin/agents/ops/lot" submit="Draft lot from contract">
          <F label="Paste the buyer contract or LPO summary" name="text" type="textarea" rows={5} required />
        </Form>
      </Box>
    </div>
  </>);
});
post('/admin/agents/:id/approve', 'admin:any', (c) => {
  const a = q.get<any>('SELECT * FROM agent_actions WHERE id=?', Number(c.params.id));
  if (!a) throw new HttpError(404, 'Not found');
  const need: Record<string, string> = { reply_ticket: 'support', send_message: 'support', trail_update: 'operations', draft_lot: 'operations', draft_newsletter: 'content', flag_account: 'support', admin_alert: 'finance', send_invite: 'content', send_outreach: 'content', save_prospects: 'content', publish_social: 'content', send_campaign: 'content' };
  if (need[a.kind] && !c.can(need[a.kind])) throw new HttpError(403, `Needs the ${need[a.kind]} role`);
  const field = EDITABLE[a.kind];
  const edited = field && c.str('edit', 20000) ? { [field]: c.str('edit', 20000) } : undefined;
  try { const r = executeAction(a.id, c.user!.id, edited); c.redirect('/admin/agents', ['ok', `Done: ${r}`]); }
  catch (e: any) { c.redirect('/admin/agents', ['error', e.message]); }
});
post('/admin/agents/:id/reject', 'admin:any', (c) => { rejectAction(Number(c.params.id), c.user!.id, c.str('reason', 300)); c.redirect('/admin/agents', ['ok', 'Closed.']); });
post('/admin/agents/run/:name', 'admin:any', async (c) => {
  const fn = AGENT_JOBS[c.params.name];
  if (!fn) throw new HttpError(404, 'Unknown agent');
  if (c.params.name === 'treasury' && !c.can('finance')) throw new HttpError(403, 'Forbidden');
  let r: string;
  try { r = await fn(); } catch (e: any) { r = `error: ${e.message}`; }
  audit(c.user!.id, 'agent.run', c.params.name, r, c.ip);
  c.back('/admin/agents', ['ok', `${c.params.name}: ${r}`]);
});
post('/admin/agents/mode', 'admin:super', (c) => {
  const m = c.str('mode') === 'rules' ? 'rules' : 'ai';
  setSetting('agent_mode', m); audit(c.user!.id, 'agents.mode', m, undefined, c.ip);
  c.back('/admin/agents', ['ok', m === 'ai' ? (aiLive() ? 'Agents now use AI.' : 'AI selected. Add ANTHROPIC_API_KEY on the server to start using it; until then agents use rules.') : 'Agents now use rules and what they have learned.']);
});
post('/admin/agents/mode/:agent', 'admin:super', (c) => {
  if (!(c.params.agent in AGENTS)) throw new HttpError(404, 'Unknown agent');
  let o: Record<string, string> = {}; try { o = JSON.parse(String(settings().agent_modes || '{}')); } catch { o = {}; }
  const m = c.str('mode'); if (m === 'ai' || m === 'rules') o[c.params.agent] = m; else delete o[c.params.agent];
  setSetting('agent_modes', JSON.stringify(o)); audit(c.user!.id, 'agents.mode', c.params.agent, m || 'follow', c.ip);
  c.back('/admin/agents#run', ['ok', `${AGENTS[c.params.agent as AgentName].name}: ${m === 'ai' ? 'always AI' : m === 'rules' ? 'always rules' : 'follows the switch'}.`]);
});
const LESSON_LABEL: Record<string, string> = { answer: 'Answer', template: 'Message template', signal: 'Risk signal', advice: 'Advice', post: 'Post pattern', stage_words: 'Trail stage words' };
function lessonView(l: Lesson) {
  let c: any = {}; try { c = JSON.parse(l.content); } catch {}
  if (l.kind === 'answer') return <><b className="small">Q: {c.q}</b><pre className="pre">{c.a}</pre></>;
  if (l.kind === 'template') return <><b className="small">{c.title}</b><pre className="pre">{c.body}</pre></>;
  if (l.kind === 'signal') return <span className="small">{c.advice || 'No advice yet'} </span>;
  if (l.kind === 'advice' || l.kind === 'post') return <pre className="pre">{c.text}</pre>;
  if (l.kind === 'stage_words') return <span className="small">{Object.entries(c).map(([st, w]: any) => `${st}: ${Object.entries(w).sort((a: any, b: any) => b[1] - a[1]).slice(0, 8).map(([x]) => x).join(', ')}`).join(' · ')}</span>;
  return <pre className="pre">{l.content}</pre>;
}
get('/admin/agents/learning', 'admin:any', (c) => {
  const agent = String(c.query.agent || ''), kind = String(c.query.kind || ''), state = String(c.query.state || '');
  const rows = q.all<Lesson>(`SELECT * FROM agent_lessons WHERE (?='' OR agent=?) AND (?='' OR kind=?) AND (?='' OR (?='off' AND active=0) OR (?='on' AND active=1)) ORDER BY active DESC, (wins+losses) DESC, id DESC LIMIT 200`, agent, agent, kind, kind, state, state, state);
  const stats = q.all<any>('SELECT agent, COUNT(*) n, SUM(active) on_, SUM(wins) w, SUM(losses) l FROM agent_lessons GROUP BY agent');
  const pending = Number(q.val('SELECT COUNT(*) FROM lesson_outcomes WHERE scored_at IS NULL') ?? 0);
  page(c, 'What the agents have learned', <>
    <p className="muted">Lessons come from AI output you approved, your own edits, and results: a week after each message we check whether the person took the step, and the score decides which template the rules use next. Switched-off lessons are never used; answers taken from unreviewed chats start switched off.</p>
    <Kpis items={[...stats.map((x) => [AGENTS[x.agent as AgentName]?.name || x.agent, `${x.on_} in use`, `${x.n} learned · ${x.w || 0} worked / ${x.l || 0} didn't`] as [string, string, string]), ['Waiting to be scored', pending, 'messages sent in the last week']]} />
    <div className="btn-row">
      <a className={`btn btn-sm ${!agent ? 'btn-primary' : 'btn-ghost'}`} href="/admin/agents/learning">All</a>
      {Object.keys(AGENTS).map((k) => <a key={k} className={`btn btn-sm ${agent === k ? 'btn-primary' : 'btn-ghost'}`} href={`/admin/agents/learning?agent=${k}`}>{AGENTS[k as AgentName].name}</a>)}
      <a className={`btn btn-sm ${state === 'off' ? 'btn-primary' : 'btn-ghost'}`} href={`/admin/agents/learning?state=off${agent ? `&agent=${agent}` : ''}`}>Waiting for review</a>
      <Act action="/admin/agents/learning/score" label="Score results now" />
    </div>
    <Box>{rows.length ? <Table rows={rows} cols={[
      ['Lesson', (l) => <><span className="tag tag-grey">{AGENTS[l.agent as AgentName]?.name || l.agent}</span> <span className="tag tag-grey">{LESSON_LABEL[l.kind] || l.kind}</span> <span className="muted small">{l.key.slice(0, 80)} · {l.lang} · from {l.source}</span>{lessonView(l)}</>],
      ['Results', (l) => l.wins + l.losses ? <span className="small">{l.wins} worked / {l.losses} didn't<br />score {(lessonScore(l) * 100).toFixed(0)}%</span> : <span className="muted small">used {l.uses}×</span>],
      ['', (l) => <div className="btn-row"><Act action={`/admin/agents/lessons/${l.id}/toggle`} label={l.active ? 'Switch off' : 'Use it'} tone={l.active ? 'ghost' : 'green'} /><Act action={`/admin/agents/lessons/${l.id}/delete`} label="Delete" tone="danger" confirm="Delete this lesson?" /></div>],
    ]} /> : <p className="muted">Nothing learned yet. Lessons appear as agents run and you approve their drafts.</p>}</Box>
  </>);
});
post('/admin/agents/lessons/:id/toggle', 'admin:any', (c) => { q.run('UPDATE agent_lessons SET active=1-active, updated_at=? WHERE id=?', now(), Number(c.params.id)); audit(c.user!.id, 'lesson.toggle', c.params.id, undefined, c.ip); c.back('/admin/agents/learning', ['ok', 'Updated.']); });
post('/admin/agents/lessons/:id/delete', 'admin:any', (c) => { q.run('DELETE FROM agent_lessons WHERE id=?', Number(c.params.id)); audit(c.user!.id, 'lesson.delete', c.params.id, undefined, c.ip); c.back('/admin/agents/learning', ['ok', 'Deleted.']); });
post('/admin/agents/learning/score', 'admin:any', (c) => c.back('/admin/agents/learning', ['ok', `Scored: ${scoreOutcomes()}`]));

// ============ Marketing (RevOps) ============
get('/admin/marketing', 'admin:content', (c) => {
  const s = settings();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const clicks = Number(q.val('SELECT COUNT(*) FROM link_clicks WHERE created_at>=?', since) ?? 0);
  const leads = Number(q.val('SELECT COUNT(*) FROM leads WHERE created_at>=?', since) ?? 0);
  const bySource = q.all<any>(`SELECT COALESCE(acq_source,'unknown') src, COUNT(*) n, SUM(CASE WHEN EXISTS (SELECT 1 FROM trades t WHERE t.user_id=u.id) THEN 1 ELSE 0 END) traded FROM users u WHERE role='champion' AND created_at>=? GROUP BY src ORDER BY n DESC`, since);
  const signups = bySource.reduce((a, r) => a + r.n, 0), traded = bySource.reduce((a, r) => a + r.traded, 0);
  const posts = q.all<any>('SELECT * FROM social_posts ORDER BY id DESC LIMIT 15');
  const inbox = q.all<any>('SELECT * FROM social_inbox ORDER BY id DESC LIMIT 20');
  const camps = CAMPAIGN_KEYS.map((k) => ({ k, sent: Number(q.val('SELECT COUNT(*) FROM campaign_sends WHERE campaign=? AND sent_at>=?', k, since) ?? 0), clicks: Number(q.val('SELECT COALESCE(SUM(clicks),0) FROM links WHERE campaign=? AND created_at>=?', `email-${k}`, since) ?? 0),
    worked: Number(q.val("SELECT COUNT(*) FROM lesson_outcomes WHERE situation=? AND won=1 AND sent_at>=?", `email:${k}`, since) ?? 0), variants: Number(q.val("SELECT COUNT(*) FROM agent_lessons WHERE agent='email' AND key=? AND active=1", `email:${k}`) ?? 0) }));
  const on = String(s.email_campaigns).split(',');
  const meta = `${config.baseUrl}/webhooks/meta`;
  page(c, 'Marketing', <>
    <p className="muted">The Social and Email agents work with or without AI. Without AI they use templates and the versions that have worked best; with AI, Claude writes new versions and the winners become templates. Every post and email uses tracked links, so you can see what brings clicks and sign-ups.</p>
    <Kpis items={[['Tracked clicks', clicks, 'last 30 days'], ['New leads', leads, 'last 30 days'], ['New Champions', signups, `${traded} have traded`], ['Social agent', agentMode('social') === 'ai' && aiLive() ? 'AI' : 'Rules', `${s.social_posts_per_week} posts a week`], ['Email agent', agentMode('email') === 'ai' && aiLive() ? 'AI' : 'Rules', `${on.length} campaigns on`]]} />
    <div className="btn-row">
      <Act action="/admin/marketing/post-now" label="Write a post now" tone="green" />
      <Act action="/admin/agents/run/email" label="Prepare due emails now" />
      <a className="btn btn-ghost btn-sm" href="/admin/agents?agent=social">Posts waiting for approval</a>
      <a className="btn btn-ghost btn-sm" href="/admin/agents?agent=email">Emails waiting for approval</a>
    </div>
    <div className="grid-2 top">
      <Box title="Where new Champions came from (30 days)">{bySource.length ? <Table rows={bySource} cols={[['Source', (r) => r.src], ['Sign-ups', (r) => r.n], ['Traded', (r) => r.traded]]} /> : <p className="muted">No sign-ups yet in this period.</p>}</Box>
      <Box title="Channels">
        <Table rows={[...CHANNELS]} cols={[['Channel', (ch) => <><b>{CHANNEL_NAMES[ch]}</b>{!wantedChannels().includes(ch) && <span className="tag tag-grey">not used</span>}</>],
          ['Status', (ch) => ch === 'linkedin' && liConfigured() ? <LinkedInStatus /> : (ch === 'facebook' || ch === 'instagram') && metaConfigured() ? <MetaStatus ch={ch} /> : channelReady(ch) ? <span className="tag tag-green">connected: posts publish automatically</span> : <span className="small">Copy &amp; post: ready-made text and image below. To connect, add {CHANNEL_SETUP[ch]} to the server settings file.</span>]]} />
        <p className="small">Comments, DMs and lead forms: in your Meta app, subscribe the Page (fields <code>feed</code>, <code>messages</code>, <code>leadgen</code>) and Instagram (<code>comments</code>, <code>messages</code>) to <code>{meta}</code> with the verify token in META_VERIFY_TOKEN. Your ads and posts can also point to <a href="/join" target="_blank">{config.baseUrl}/join</a>, which captures leads with consent.</p>
      </Box>
    </div>
    <Box title="Introduction series">
      <p className="small">{(() => { const done = INTRO_TOPICS.filter((tp) => q.get('SELECT 1 FROM social_posts WHERE ref=?', `intro:${tp}`)).length; return done >= INTRO_TOPICS.length ? 'All 8 introduction posts are done.' : `${done} of ${INTRO_TOPICS.length} introduction posts done. The rest normally go out on posting days, before any lot is promoted.`; })()}</p>
      <Act action="/admin/marketing/intro-series" label="Post the rest today, every 2 hours" confirm="Approve and schedule the remaining introduction posts, one every 2 hours (nothing between 22:00 and 07:00)?" />
    </Box>
    <Box title="Social posts">{posts.length ? posts.map((p) => {
      const res: Record<string, any> = JSON.parse(p.results || '{}');
      const links = q.all<any>('SELECT channel, clicks, id FROM links WHERE campaign=?', `post-${p.id}`);
      return <div key={p.id} className="post-row">
        {p.image_path ? <img src={`/uploads/${p.image_path}`} alt="" width={120} height={120} loading="lazy" /> : <div className="post-noimg" />}
        <div className="post-body">
          <p className="small"><S s={p.status} /> <span className="tag tag-grey">{p.kind}</span> {p.scheduled_at && <>for <D v={p.scheduled_at} time /></>} {links.length > 0 && <> · {links.reduce((a, l) => a + l.clicks, 0)} clicks</>}</p>
          <pre className="pre">{String(p.text).replace('{link}', '🔗')}</pre>
          {Object.entries(res).filter(([k]) => !k.startsWith('_')).map(([ch, r]: any) => <div key={ch} className="small post-channel"><b>{CHANNEL_NAMES[ch as Channel] || ch}:</b>{' '}
            {r.id ? <>published ✓</> : r.manual ? (r.done ? <>posted by hand ✓</> : <><button type="button" className="btn btn-ghost btn-sm" data-copy={r.text}>Copy text</button> {p.image_path && <a className="btn btn-ghost btn-sm" href={`/uploads/${p.image_path}`} download>Download image</a>} <Act action={`/admin/marketing/posts/${p.id}/done`} fields={{ channel: ch }} label="Mark as posted" /></>) : r.error ? <span className="error">failed: {r.error}</span> : null}
            {' '}<span className="muted">{links.find((l) => l.channel === ch)?.clicks ?? 0} clicks</span></div>)}
        </div></div>;
    }) : <p className="muted">No posts yet. Click “Write a post now”, or wait for the next posting day.</p>}</Box>
    <div className="grid-2 top">
      <Box title="Write a post yourself"><Form action="/admin/marketing/posts" multipart submit="Schedule post">
        <F label="Text" name="text" type="textarea" rows={4} required hint="Put {link} where the tracked link should go (added at the end if you leave it out)." />
        <div className="field"><label htmlFor="a-image">Image (needed for Instagram)</label><input id="a-image" type="file" name="image" accept="image/*" /></div>
        <F label="Link goes to" name="url" value="/join" hint="e.g. /join, /lots/SB-2611, /how-it-works" />
        <F label="Publish at (Lagos time, empty = now)" name="when" type="datetime-local" />
      </Form></Box>
      <Box title="Comments, DMs and lead forms">{inbox.length ? <Table rows={inbox} cols={[['', (m) => <><span className="tag tag-grey">{m.channel} · {m.kind}</span> <span className="muted small"><D v={m.created_at} time /></span><br /><span className="small">{m.author && <b>{m.author}: </b>}{String(m.text || '').slice(0, 200)}</span>{m.reply && <p className="small muted">↳ {m.reply.slice(0, 200)}</p>}</>]]} /> : <p className="muted">Nothing yet. Once the Meta webhook is connected, comments asking how to join get a reply with the /join link, DMs get an answer, and lead-form sign-ups become leads.</p>}</Box>
    </div>
    <Box title="Email campaigns (to Champions)">
      <Table rows={camps} cols={[['Campaign', (r) => <><b>{r.k.replace('_', ' ')}</b><br /><span className="muted small">{CAMPAIGN_DESC[r.k]}</span></>], ['Sent (30 days)', (r) => r.sent], ['Clicks', (r) => r.clicks], ['Worked', (r) => r.sent ? `${r.worked}` : '—'], ['Versions being tested', (r) => r.variants]]} />
      <p className="muted small">“Worked” means the person clicked or made a trade within a week. With two or more versions, each is tried about 15 times, then the best one is used. Champions can unsubscribe from these emails; messages about their own trades still arrive.</p>
    </Box>
    <Box title="Meta Pixel (Facebook and Instagram ads)" id="pixel">
      <p className="muted small">{metaPixelId() ? <>Pixel <b>{metaPixelId()}</b> is on. It loads only for visitors who choose “Accept all” on the cookie banner, and never on admin pages. It records page views, <b>CompleteRegistration</b> (a new sign-up) and <b>Lead</b> (a waitlist sign-up). No names, emails, phone numbers or money details are sent to Meta.</> : <>No Pixel yet. In Meta Events Manager, create a Pixel (a “dataset”) for www.combotrader.com.ng, copy its ID (a long number), and paste it here.</>}</p>
      <Form action="/admin/marketing/pixel" submit="Save Pixel ID">
        <F label="Pixel ID" name="meta_pixel_id" value={s.meta_pixel_id} hint="Numbers only. Leave empty to switch the Pixel off." />
      </Form>
    </Box>
    <Box title="Settings" id="settings"><Form action="/admin/marketing/settings" submit="Save">
      <F label="Social posts per week" name="social_posts_per_week" type="number" value={s.social_posts_per_week} hint="New Trade Lots are always posted the day they open." />
      <F label="Posting hour (Lagos time, 0–23)" name="social_post_hour" type="number" value={s.social_post_hour} />
      <fieldset className="field"><legend>Post to</legend>{CHANNELS.map((ch) => <label key={ch} className="check"><input type="checkbox" name="social_channels[]" value={ch} defaultChecked={wantedChannels().includes(ch)} /> <span>{CHANNEL_NAMES[ch]}</span></label>)}</fieldset>
      <F label="Answer comments and DMs that ask how to join" name="social_auto_reply" type="checkbox" value={s.social_auto_reply} />
      <F label="A post “worked” at this many clicks in a week" name="social_click_goal" type="number" value={s.social_click_goal} />
      <fieldset className="field"><legend>Email campaigns on</legend>{['welcome', 'maturity', 'paid_out', 'winback', 'new_lot', 'market'].map((k) => <label key={k} className="check"><input type="checkbox" name="email_campaigns[]" value={k} defaultChecked={on.includes(k)} /> <span>{k.replace('_', ' ')}</span></label>)}</fieldset>
      <F label="Test two subject lines on every newsletter" name="newsletter_ab" type="checkbox" value={s.newsletter_ab} />
    </Form></Box>
  </>);
});
const CAMPAIGN_DESC: Record<string, string> = {
  welcome_1: 'Day 1 after sign-up: how a Trade Lot works', welcome_2: 'Day 4: choose your period, rates', welcome_3: 'Day 8: Harvest Circles, Plans, referrals',
  maturity: '7–10 days before a payout: choose Keep Growing or wallet', paid_out: 'A few days after a payout, if the money is still idle', winback: 'No trade for 60+ days (once a quarter)', new_lot: 'When a lot opens: Champions who have funded before', market: 'Trades for sale on the marketplace: Champions with enough idle wallet money (every two weeks at most)',
};
post('/admin/marketing/post-now', 'admin:content', async (c) => {
  let r: string; try { r = await runSocial(true); } catch (e: any) { r = `error: ${e.message}`; }
  audit(c.user!.id, 'social.post_now', undefined, r, c.ip);
  c.redirect('/admin/agents?agent=social', ['ok', `Social: ${r}. Approve it below to publish.`]);
});
post('/admin/marketing/posts', 'admin:content', async (c) => {
  let text = c.str('text', 3000); if (!text) return c.back('/admin/marketing', ['error', 'Write the post text.']);
  if (!text.includes('{link}')) text += ' {link}';
  const image = c.files.image ? await saveImg(c.files.image, 1080) : null;
  const w = c.str('when', 20);
  const when = w ? new Date(`${w}:00+01:00`).toISOString() : now();
  const id = q.insert('social_posts', { kind: 'custom', ref: `custom:${Date.now()}`, text, text_short: text.length > 250 ? `${text.replace('{link}', '').slice(0, 220).replace(/\s+\S*$/, '')}… {link}` : text, image_path: image, channels: wantedChannels().join(','), status: 'scheduled', scheduled_at: when, created_at: now(),
    results: JSON.stringify({ _url: c.str('url', 200) || '/join' }) }).id;
  audit(c.user!.id, 'social.custom_post', `post:${id}`, undefined, c.ip);
  if (when <= now()) await publishDueSocial();
  c.redirect('/admin/marketing', ['ok', when <= now() ? 'Post published (copy-and-post channels are ready below).' : 'Post scheduled.']);
});
post('/admin/marketing/posts/:id/done', 'admin:content', (c) => {
  const p = q.get<any>('SELECT * FROM social_posts WHERE id=?', Number(c.params.id)); if (!p) throw new HttpError(404, 'Not found');
  const res = JSON.parse(p.results || '{}'); const ch = c.str('channel', 20);
  if (res[ch]) res[ch].done = now();
  q.run('UPDATE social_posts SET results=? WHERE id=?', JSON.stringify(res), p.id);
  c.back('/admin/marketing', ['ok', 'Marked as posted.']);
});
post('/admin/marketing/pixel', 'admin:content', (c) => {
  const id = c.str('meta_pixel_id', 40).replace(/\s+/g, '');
  if (id && !/^\d{8,20}$/.test(id)) return c.back('/admin/marketing#pixel', ['error', 'A Pixel ID is a number of 8 to 20 digits, for example 1234567890123456.']);
  setSetting('meta_pixel_id', id);
  audit(c.user!.id, 'marketing.pixel', undefined, id || 'off', c.ip);
  c.back('/admin/marketing#pixel', ['ok', id ? 'Meta Pixel saved. It is live on the site now.' : 'Meta Pixel switched off.']);
});
post('/admin/marketing/settings', 'admin:content', (c) => {
  const list = (k: string, allowed: readonly string[]) => (Array.isArray(c.body[k]) ? c.body[k] : [c.body[k]]).filter((x: unknown) => typeof x === 'string' && allowed.includes(x)).join(',');
  setSetting('social_posts_per_week', Math.min(14, Math.max(0, c.int('social_posts_per_week'))));
  setSetting('social_post_hour', Math.min(23, Math.max(0, c.int('social_post_hour'))));
  setSetting('social_channels', list('social_channels', CHANNELS));
  setSetting('social_auto_reply', c.bool('social_auto_reply'));
  setSetting('social_click_goal', Math.max(1, c.int('social_click_goal') || 10));
  setSetting('email_campaigns', list('email_campaigns', ['welcome', 'maturity', 'paid_out', 'winback', 'new_lot', 'market']));
  setSetting('newsletter_ab', c.bool('newsletter_ab'));
  audit(c.user!.id, 'marketing.settings', undefined, undefined, c.ip);
  c.back('/admin/marketing', ['ok', 'Saved.']);
});

// ============ Marketplace ============
get('/admin/marketplace', 'admin:operations', (c) => {
  const s = settings();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const listings = openListings().map((l) => ({ ...l, q1: quote(l, l, 1), seller: uById(l.seller_id) }));
  const sales = q.all<any>(`SELECT s.*, l.title AS lot_title, su.first_name AS sf, su.last_name AS sl, bu.first_name AS bf, bu.last_name AS bl, bu.role AS brole FROM trade_sales s JOIN trades t ON t.id=s.new_trade_id JOIN lots l ON l.id=t.lot_id
    JOIN users su ON su.id=s.seller_id JOIN users bu ON bu.id=s.buyer_id ORDER BY s.id DESC LIMIT 30`);
  const sold30 = q.get<any>('SELECT COUNT(*) n, COALESCE(SUM(price),0) v, COALESCE(SUM(fee),0) f FROM trade_sales WHERE created_at>=?', since);
  const house = q.get<any>("SELECT COUNT(*) n, COALESCE(SUM(t.amount),0) p FROM trades t JOIN users u ON u.id=t.user_id WHERE u.role='house' AND t.status IN ('active','matured')");
  const spent = -Number(q.val("SELECT COALESCE(SUM(e.amount),0) FROM entries e JOIN ledger_accounts a ON a.id=e.account_id WHERE a.code='kitovu:market_purchases'") ?? 0);
  page(c, 'Marketplace', <>
    <p className="muted">Champions sell trades (whole, or in units of at least {fmtNGN(s.market_unit)}) to other Champions before the payout date, at the value to date less any discount (up to {s.market_max_discount_pct}%). The seller pays a {Number(s.market_fee_bps) / 100}% fee. Kitovu still pays whoever holds the trade on the payout date, so coverage does not change. Kitovu can buy like any other buyer, with no commitment to do so.</p>
    <Kpis items={[['Status', marketOn() ? (s.marketplace_mode === 'on' ? 'Live' : 'On (test mode)') : 'Off'], ['For sale now', listings.length, fmtNGN(listings.reduce((a, l) => a + l.unit_amount * l.units_left, 0)) + ' principal'],
      ['Sold (30 days)', sold30.n, `${fmtNGN(sold30.v)} · fees ${fmtNGN(sold30.f)}`], ['Held by Kitovu', house.n, `${fmtNGN(house.p)} principal · ${fmtNGN(spent)} spent buying`]]} />
    {c.can('super') && <Box title="Switch" actions={<div className="btn-row">{(['off', 'on'] as const).map((m) => <Act key={m} action="/admin/marketplace/mode" fields={{ mode: m }} label={m === 'on' ? 'Live' : 'Off'} tone={s.marketplace_mode === m ? 'primary' : 'ghost'} />)}</div>}>
      <p className="small">Off: hidden from Champions (existing listings stay paused). Live: Champions see “Buy from Champions” and can sell eligible trades. While test mode is on (Admin → Testing), the marketplace is on for testing whatever this switch says.</p>
      <Form action="/admin/marketplace/settings" submit="Save rules">
        <F label="Unit size (₦)" name="market_unit" value={naira(s.market_unit)} hint="Smallest piece of a trade a buyer can take. A ₦2,500,000 trade is 10 units at ₦250,000." />
        <F label="Fee (% of sale price, paid by the seller)" name="market_fee_pct" type="number" step="0.1" value={Number(s.market_fee_bps) / 100} />
        <F label="Largest discount a seller may offer (%)" name="market_max_discount_pct" type="number" step="0.5" value={s.market_max_discount_pct} />
        <F label="Days a trade must be held before selling" name="market_min_hold_days" type="number" value={s.market_min_hold_days} />
        <F label="No selling in the last … days before payout" name="market_cutoff_days" type="number" value={s.market_cutoff_days} />
      </Form>
    </Box>}
    <Box title="For sale now">{listings.length ? <Table rows={listings} cols={[
      ['Trade', (l) => <><b>{l.lot_title}</b><br /><span className="muted small">{l.seller ? `${l.seller.first_name} ${l.seller.last_name}` : ''} · pays <D v={l.matures_at} /></span></>],
      ['Units', (l) => `${l.units_left} of ${l.units_total} × ${fmtNGN(l.unit_amount)}`],
      ['Price per unit now', (l) => <>{fmtNGN(l.q1.price)}{l.discount_bps ? <span className="muted small"> (−{l.discount_bps / 100}%)</span> : null}<br /><span className="muted small">buyer return {l.q1.annualPct}% a year</span></>],
      ['', (l) => c.can('finance') ? <form method="post" action={`/admin/marketplace/${l.id}/buy`} className="inline" data-confirm="Buy these units with Kitovu's money? Kitovu will hold the trade and be paid on the payout date."><Csrf />
        <input name="units" type="number" min={1} max={l.units_left} defaultValue={l.units_left} aria-label="Units" style={{ width: 70 }} /> <button className="btn btn-ghost btn-sm" type="submit">Buy as Kitovu</button></form> : null],
    ]} /> : <p className="muted">Nothing for sale.</p>}</Box>
    <Box title="Recent sales">{sales.length ? <Table rows={sales} cols={[['When', (x) => <D v={x.created_at} time />], ['Trade', (x) => x.lot_title], ['Seller → buyer', (x) => `${x.sf} ${x.sl} → ${x.brole === 'house' ? 'Kitovu' : `${x.bf} ${x.bl}`}`],
      ['Units', (x) => x.units], ['Principal', (x) => <N k={x.principal} />], ['Price', (x) => <N k={x.price} />], ['Fee', (x) => <N k={x.fee} />]]} /> : <p className="muted">No sales yet.</p>}</Box>
  </>);
});
post('/admin/marketplace/mode', 'admin:super', (c) => {
  const m = c.str('mode') === 'on' ? 'on' : 'off';
  setSetting('marketplace_mode', m); audit(c.user!.id, 'market.mode', m, undefined, c.ip);
  c.back('/admin/marketplace', ['ok', m === 'on' ? 'The marketplace is live.' : 'The marketplace is off.']);
});
post('/admin/marketplace/settings', 'admin:super', (c) => {
  const unit = parseNaira(c.body.market_unit);
  if (unit < 1000000) return c.back('/admin/marketplace', ['error', 'The unit size must be at least ₦10,000.']);
  setSetting('market_unit', unit);
  setSetting('market_fee_bps', Math.round(Math.min(10, Math.max(0, Number(c.body.market_fee_pct) || 0)) * 100));
  setSetting('market_max_discount_pct', Math.min(20, Math.max(0, Number(c.body.market_max_discount_pct) || 0)));
  setSetting('market_min_hold_days', Math.min(365, Math.max(0, c.int('market_min_hold_days'))));
  setSetting('market_cutoff_days', Math.min(90, Math.max(0, c.int('market_cutoff_days'))));
  audit(c.user!.id, 'market.settings', undefined, undefined, c.ip);
  c.back('/admin/marketplace', ['ok', 'Saved.']);
});
post('/admin/marketplace/:id/buy', 'admin:finance', (c) => {
  try { const r = buyUnits(c.user!, Number(c.params.id), c.int('units'), { asKitovu: true, by: c.user!.id }); c.back('/admin/marketplace', ['ok', `Kitovu bought ${fmtNGN(r.principal)} of principal for ${fmtNGN(r.price)}. It is paid on the payout date like any trade.`]); }
  catch (e: any) { c.back('/admin/marketplace', ['error', e.key ? translate('en', e.key, e.vars) : e.message]); }
});

// ============ Testing ============
get('/admin/testing', 'admin:super', (c) => {
  const s = settings();
  const n = (sql: string) => Number(q.val(sql) ?? 0);
  page(c, 'Testing', <>
    <p className="muted">Use this before launch to try every flow with simulated money, then remove all test data in one step.</p>
    <Box title="Test mode">
      {!testModeAvailable() ? <p><b>Off — live payments are connected.</b> Test mode is only possible while no Paystack secret key is set, so simulated money can never mix with real money.</p> : <>
        <p>Status: <b>{simulatedPayments() ? 'ON — wallet top-ups and withdrawals are simulated; no real money moves.' : 'OFF — payments are not connected yet, so wallets cannot be funded.'}</b></p>
        <div className="btn-row">
          <Act action="/admin/testing/mode" fields={{ on: s.test_mode ? 0 : 1 }} label={s.test_mode ? 'Turn test mode off' : 'Turn test mode on'} tone={s.test_mode ? 'ghost' : 'green'} />
          <Act action="/admin/testing/sample-lots" label="Add 4 sample Trade Lots and Harvest Circles" />
          {simulatedPayments() && <Act action="/admin/testing/due-now" label="Bring payout dates forward to today" confirm="Make every active test trade due today, so payouts can be tested?" />}
        </div>
        <p className="muted small">While test mode is on, the Marketplace (selling trades to other Champions) is on with no minimum holding period and Harvest Circles are open to every Champion (whatever the Circles setting), every sample lot allows circles, and the soybean and sesame lots come with two open sample circles each. Sample lots and circles are marked “TEST ·”. While test mode is on, every page shows a “payments are simulated” banner. Adding the live Paystack key later switches test mode off automatically.</p>
      </>}
    </Box>
    <Box title="Clear all test data">
      <p>Now on the platform: <b>{n("SELECT COUNT(*) FROM users WHERE role!='admin'")}</b> Champions, <b>{n('SELECT COUNT(*) FROM lots')}</b> lots, <b>{n('SELECT COUNT(*) FROM trades')}</b> trades, <b>{n('SELECT COUNT(*) FROM payments')}</b> payments, <b>{n('SELECT COUNT(*) FROM withdrawals')}</b> withdrawals, <b>{n('SELECT COUNT(*) FROM leads')}</b> leads.</p>
      <p className="small"><b>Removed:</b> every Champion account, all wallets and ledger entries, lots, trades, Trail updates, payments, withdrawals, circles, plans, gifts, referrals, waitlist, leads, organisations, newsletters and subscribers, messages, notifications, agent drafts and what agents learned, social posts and email campaign history.<br />
        <b>Kept:</b> admin accounts (with their authenticators), all settings and rates, commodities, prices, FAQs and page text, Chronicles posts, and the audit log. A full backup is saved first.</p>
      <form method="post" action="/admin/testing/clear" className="form-grid"><Csrf />
        <F label="Type CLEAR to confirm" name="confirm" required />
        <div className="form-actions"><button className="btn btn-danger" type="submit">Clear all test data</button></div>
      </form>
      <p className="muted small">Tables emptied: {testTables().join(', ')}.</p>
    </Box>
  </>);
});
post('/admin/testing/mode', 'admin:super', (c) => {
  if (!testModeAvailable()) return c.back('/admin/testing', ['error', 'Live payments are connected, so test mode is not available.']);
  setSetting('test_mode', c.int('on') === 1); audit(c.user!.id, 'testmode', String(c.int('on')), undefined, c.ip);
  c.back('/admin/testing', ['ok', c.int('on') === 1 ? 'Test mode is on: payments are simulated.' : 'Test mode is off.']);
});
post('/admin/testing/sample-lots', 'admin:super', (c) => {
  if (!testModeAvailable()) return c.back('/admin/testing', ['error', 'Not available with live payments.']);
  const n = addSampleLots(c.user!.id); audit(c.user!.id, 'testmode.sample_lots', String(n), undefined, c.ip);
  c.back('/admin/testing', ['ok', `${n} sample lots added and open, with sample Harvest Circles.`]);
});
post('/admin/testing/due-now', 'admin:super', (c) => {
  if (!simulatedPayments()) return c.back('/admin/testing', ['error', 'Only in test mode.']);
  // Payout date = now; the start date moves back by the same period, so earnings stay the full amount for the period.
  const n = q.run("UPDATE trades SET matures_at=?, start_at=datetime(?, '-' || period_months || ' months') WHERE status='active'", new Date(Date.now() - 60e3).toISOString(), new Date(Date.now() - 60e3).toISOString()).changes;
  audit(c.user!.id, 'testmode.due_now', String(n), undefined, c.ip);
  c.back('/admin/testing', ['ok', `${n} trades are now due. ${settings().auto_payouts ? 'They will be paid automatically within 10 minutes, or pay them now in Payouts.' : 'Pay them in Payouts.'}`]);
});
post('/admin/testing/clear', 'admin:super', (c) => {
  if (c.str('confirm') !== 'CLEAR') return c.back('/admin/testing', ['error', 'Type CLEAR (capital letters) to confirm.']);
  const r = clearTestData(c.user!.id);
  setSetting('test_mode', false);
  c.redirect('/admin/testing', ['ok', `Test data cleared (${r.counts.champions || 0} Champions removed). Backup saved as ${r.backup.split('/').pop()}. Test mode is off.`]);
});

// ============ Prospects (finding new Champions) ============
const ORG_STATUSES = ['new', 'contacted', 'replied', 'meeting', 'won', 'lost', 'do_not_contact'];
get('/admin/prospects', 'admin:content', (c) => {
  syncLeads();
  const tab = String(c.query.tab || 'orgs');
  const s = settings();
  const leadStats = q.all<any>('SELECT status, COUNT(*) n FROM leads GROUP BY status');
  const orgStats = q.all<any>('SELECT status, COUNT(*) n FROM prospects GROUP BY status');
  const nOf = (rows: any[], st: string) => rows.find((r) => r.status === st)?.n || 0;
  const leads = tab === 'leads' ? q.all<any>('SELECT * FROM leads ORDER BY id DESC LIMIT 300') : [];
  const orgs = tab === 'orgs' ? q.all<any>("SELECT * FROM prospects ORDER BY CASE status WHEN 'replied' THEN 0 WHEN 'meeting' THEN 1 WHEN 'new' THEN 2 WHEN 'contacted' THEN 3 ELSE 4 END, id DESC LIMIT 300") : [];
  page(c, 'Prospects', <>
    <p className="muted">The Prospector finds new Champions in three ways: it invites people who asked to hear from us (waitlist, newsletter, contact form, WhatsApp), asks Champions with good results to refer friends, and contacts organisations whose members could join together through Harvest Circles. Invitations to people who asked to hear from us can send automatically when autonomy allows; emails to organisations and imported contacts always wait for your approval. Every email has a one-click opt-out.</p>
    <Kpis items={[['Leads', leadStats.reduce((a, r) => a + r.n, 0), `${nOf(leadStats, 'signed_up')} signed up · ${nOf(leadStats, 'unsubscribed')} unsubscribed`], ['Organisations', orgStats.reduce((a, r) => a + r.n, 0), `${nOf(orgStats, 'replied') + nOf(orgStats, 'meeting')} talking · ${nOf(orgStats, 'won')} won`], ['Prospector', agentOn('prospector') ? agentMode('prospector') === 'ai' && aiLive() ? 'AI' : 'Rules' : 'off', `up to ${s.prospect_daily_limit} drafts a day`]]} />
    <div className="btn-row">
      <a className={`btn btn-sm ${tab === 'orgs' ? 'btn-primary' : 'btn-ghost'}`} href="/admin/prospects?tab=orgs">Organisations</a>
      <a className={`btn btn-sm ${tab === 'leads' ? 'btn-primary' : 'btn-ghost'}`} href="/admin/prospects?tab=leads">People (leads)</a>
      <Act action="/admin/agents/run/prospector" label="Run Prospector now" tone="green" />
      <Act action="/admin/prospects/research" label="Find organisations on the web now" />
    </div>
    {tab === 'orgs' ? <>
      <Box title="Organisations">{orgs.length ? <Table rows={orgs} cols={[
        ['Organisation', (o) => <><b>{o.name}</b><br /><span className="muted small">{o.segment}{o.location ? ` · ${o.location}` : ''} · {o.source === 'ai_research' ? 'found by AI' : o.source}</span>{o.why && <p className="small">{o.why}</p>}</>],
        ['Contact', (o) => <span className="small">{o.contact_name && <>{o.contact_name}<br /></>}{o.email || <span className="muted">no email</span>}{o.phone && <><br />{o.phone}</>}{o.website && <><br /><a href={o.website} target="_blank" rel="noopener">website</a></>}</span>],
        ['Emails', (o) => <span className="small">{o.touches}{o.last_touch_at && <><br /><D v={o.last_touch_at} /></>}</span>],
        ['Status', (o) => <form method="post" action={`/admin/prospects/${o.id}/status`} className="inline"><Csrf /><select name="status" defaultValue={o.status} data-autosubmit aria-label="Status">{ORG_STATUSES.map((x) => <option key={x} value={x}>{x.replace(/_/g, ' ')}</option>)}</select> <button className="btn btn-ghost btn-sm" type="submit">Save</button></form>],
      ]} /> : <p className="muted">No organisations yet. Add one below, import a list, or let the Prospector find some (AI mode).</p>}</Box>
      <div className="grid-2 top">
        <Box title="Add an organisation"><Form action="/admin/prospects/new" submit="Add">
          <F label="Name" name="name" required /><F label="Type" name="segment" options={String(s.prospect_segments).split(',').map((x) => [x.trim(), x.trim()] as [string, string]).concat([['Other', 'Other']])} />
          <F label="Location" name="location" /><F label="Contact person" name="contact_name" /><F label="Email" name="email" type="email" /><F label="Phone" name="phone" /><F label="Website" name="website" />
          <F label="Why they fit" name="why" type="textarea" rows={2} />
        </Form></Box>
        <Box title="What the Prospector looks for"><Form action="/admin/prospects/settings" submit="Save">
          <F label="Types of organisation (comma-separated)" name="prospect_segments" type="textarea" rows={3} value={s.prospect_segments} />
          <F label="Places (comma-separated)" name="prospect_regions" type="textarea" rows={2} value={s.prospect_regions} />
          <F label="Most drafts per day" name="prospect_daily_limit" type="number" value={s.prospect_daily_limit} />
        </Form><p className="muted small">AI research takes the next type and place in turn once a week, or when you click “Find organisations”.</p></Box>
      </div>
    </> : <>
      <Box title="People who may become Champions">{leads.length ? <Table rows={leads} cols={[
        ['Who', (l) => <><b>{l.email || l.phone}</b>{l.name && <> · {l.name}</>}<br /><span className="muted small">from {l.source} · {l.lang}{l.consent ? ' · consent recorded' : ' · no consent: will not be emailed'}</span></>],
        ['Invitations', (l) => <span className="small">{l.touches} of 3{l.last_touch_at && <><br /><D v={l.last_touch_at} /></>}</span>],
        ['Status', (l) => <S s={l.status} />],
      ]} /> : <p className="muted">No leads yet. They arrive automatically from the waitlist, newsletter, contact form and WhatsApp.</p>}
        <p className="muted small">People who messaged on WhatsApp without an account are listed but not emailed (no email address); they already got a sign-up link in the chat.</p></Box>
      <Box title="Import contacts (CSV)">
        <p className="small">Columns: <code>email, name, phone, lang, consent</code>. Put <code>yes</code> in consent only for people who agreed to hear from Kitovu (e.g. signed up at an event or are existing Kitovu customers). Contacts without consent are stored but never emailed. Invitations to imported contacts always wait for approval.</p>
        <Form action="/admin/prospects/import" multipart submit="Import"><div className="field"><label htmlFor="a-csv">CSV file</label><input id="a-csv" type="file" name="csv" accept=".csv,text/csv" required /></div></Form>
      </Box>
    </>}
  </>);
});
post('/admin/prospects/new', 'admin:content', (c) => {
  const name = c.str('name', 150); if (!name) return c.back('/admin/prospects', ['error', 'Enter a name.']);
  const email = c.str('email', 150).toLowerCase();
  q.run('INSERT OR IGNORE INTO prospects (name, segment, location, website, contact_name, email, phone, why, source, token, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    name, c.str('segment', 80) || 'Other', c.str('location', 120) || null, c.str('website', 200) || null, c.str('contact_name', 100) || null, isEmail(email) ? email : null, c.str('phone', 40) || null, c.str('why', 500) || null, 'manual', randomToken(16), now());
  audit(c.user!.id, 'prospect.add', name, undefined, c.ip);
  c.back('/admin/prospects', ['ok', `${name} added. The Prospector drafts the first email on its next run.`]);
});
post('/admin/prospects/:id/status', 'admin:content', (c) => {
  const st = c.str('status'); if (!ORG_STATUSES.includes(st)) throw new HttpError(400, 'Unknown status');
  q.run('UPDATE prospects SET status=? WHERE id=?', st, Number(c.params.id));
  audit(c.user!.id, 'prospect.status', c.params.id, st, c.ip);
  c.back('/admin/prospects', ['ok', 'Saved.']);
});
post('/admin/prospects/settings', 'admin:content', (c) => {
  setSetting('prospect_segments', c.str('prospect_segments', 1000).split(',').map((x) => x.trim()).filter(Boolean).join(','));
  setSetting('prospect_regions', c.str('prospect_regions', 1000).split(',').map((x) => x.trim()).filter(Boolean).join(','));
  setSetting('prospect_daily_limit', Math.min(200, Math.max(1, c.int('prospect_daily_limit') || 15)));
  c.back('/admin/prospects', ['ok', 'Saved.']);
});
post('/admin/prospects/research', 'admin:content', async (c) => {
  try { const r = await researchProspects(); audit(c.user!.id, 'prospect.research', undefined, r, c.ip); c.redirect('/admin/agents?status=all&agent=prospector', ['ok', r]); }
  catch (e: any) { c.back('/admin/prospects', ['error', e.message]); }
});
post('/admin/prospects/import', 'admin:content', (c) => {
  const f = c.files.csv; if (!f) return c.back('/admin/prospects?tab=leads', ['error', 'Choose a CSV file.']);
  let added = 0, skipped = 0;
  for (const r of parseCsv(f.data.toString('utf8')).slice(0, 5000)) {
    const email = String(r.email || '').trim().toLowerCase();
    if (!isEmail(email) || q.get('SELECT 1 FROM users WHERE email=?', email)) { skipped++; continue; }
    const lang = ['en', 'fr', 'sw', 'pt', 'ar'].includes(String(r.lang || '').trim()) ? String(r.lang).trim() : 'en';
    const res = q.run('INSERT OR IGNORE INTO leads (email, phone, name, lang, source, consent, token, created_at) VALUES (?,?,?,?,?,?,?,?)', email, String(r.phone || '').trim() || null, String(r.name || '').trim().split(' ')[0] || null, lang, 'import', /^(y|yes|1|true)$/i.test(String(r.consent || '').trim()) ? 1 : 0, randomToken(16), now());
    res.changes ? added++ : skipped++;
  }
  audit(c.user!.id, 'leads.import', undefined, { added, skipped }, c.ip);
  c.redirect('/admin/prospects?tab=leads', ['ok', `${added} contacts imported, ${skipped} skipped (invalid, duplicate or already Champions).`]);
});
post('/admin/agents/ops/trail', 'admin:operations', async (c) => {
  try {
    const photo = c.files.photo ? await savePublicImage(c.files.photo) : null;
    await opsTrailDraft(c.int('lot_id'), c.str('notes', 2000), photo, c.user!.id);
    c.redirect('/admin/agents', ['ok', 'Trail update drafted below. Review and approve it to notify Champions.']);
  } catch (e: any) { c.redirect('/admin/agents', ['error', e.message]); }
});
post('/admin/agents/ops/lot', 'admin:operations', async (c) => {
  try { await opsLotDraft(c.str('text', 8000), c.user!.id); c.redirect('/admin/agents', ['ok', 'Lot drafted below. Approve to create it as a draft.']); }
  catch (e: any) { c.redirect('/admin/agents', ['error', e.message]); }
});

// ============ WhatsApp ============
get('/admin/whatsapp', 'admin:support', (c) => {
  const phone = String(c.query.phone || '').replace(/\D/g, '');
  const convs = q.all<any>(`SELECT x.*, u.first_name, u.last_name FROM (SELECT phone, MAX(created_at) last, COUNT(*) n, MAX(user_id) uid FROM wa_messages GROUP BY phone) x LEFT JOIN users u ON u.id=x.uid ORDER BY x.last DESC LIMIT 40`);
  const msgs = phone ? q.all<any>('SELECT * FROM wa_messages WHERE phone=? ORDER BY id DESC LIMIT 80', phone).reverse() : [];
  page(c, 'WhatsApp', <>
    <p className="muted">{waLive() ? <>Live on the WhatsApp Cloud API{config.waNumber && <> · number <b>+{config.waNumber}</b></>}. Webhook: <code>{config.baseUrl}/webhooks/whatsapp</code></> : <b>Not connected: set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID. You can still test replies with the simulator.</b>} Champions are recognised by their verified phone number. Nothing on WhatsApp can move money.</p>
    <div className="grid-2 top">
      <Box title="Conversations"><Table rows={convs} cols={[['Phone', (r) => <a href={`/admin/whatsapp?phone=${r.phone}`}>+{r.phone}</a>], ['Champion', (r) => r.uid ? <a href={`/admin/champions/${r.uid}`}>{r.first_name} {r.last_name}</a> : <span className="muted">unknown</span>], ['Messages', (r) => r.n], ['Last', (r) => <D v={r.last} time />]]} /></Box>
      <Box title={phone ? `+${phone}` : 'Simulator'}>
        {phone && <div className="chat">{msgs.map((m) => <div key={m.id} className={`msg ${m.direction}`}>{m.body}<br /><span className="muted small">{m.created_at.slice(11, 16)}</span></div>)}</div>}
        {phone && waLive() && <form method="post" action="/admin/whatsapp/reply" className="stack"><Csrf /><input type="hidden" name="phone" value={phone} />
          <textarea name="text" rows={3} required aria-label="Reply" placeholder="Reply as ComboTrader…" />
          <div className="btn-row"><button className="btn btn-primary btn-sm">Send on WhatsApp</button><span className="small muted">WhatsApp allows free-form replies within 24 hours of their last message.</span></div></form>}
        <Form action="/admin/whatsapp/simulate" submit="Send as this phone">
          <F label="Phone (digits, e.g. 2348012345678)" name="phone" value={phone} required />
          <F label="Message" name="text" value="MENU" required hint="Try MENU, 1 (balance), 2 (trades), 3 (payout), 4 (trail), 5 (lots), 6 (plan), 7 (person), or a question." />
        </Form>
      </Box>
    </div>
  </>);
});
post('/admin/whatsapp/reply', 'admin:support', async (c) => {
  const phone = c.str('phone', 20).replace(/\D/g, '');
  try {
    await sendWhatsApp(phone, c.str('text', 3000));
    q.run("UPDATE chats SET status='answered', updated_at=? WHERE source='whatsapp' AND external_id=?", now(), phone);
    audit(c.user!.id, 'whatsapp.reply', `+${phone}`);
    c.redirect(`/admin/whatsapp?phone=${phone}`, ['ok', 'Sent.']);
  } catch (e: any) { c.redirect(`/admin/whatsapp?phone=${phone}`, ['error', `Not sent: ${String(e.message).slice(0, 200)}`]); }
});
post('/admin/whatsapp/simulate', 'admin:support', async (c) => {
  const phone = c.str('phone', 20).replace(/\D/g, '');
  const reply = await handleInbound(phone, c.str('text', 1000), null);
  q.insert('wa_messages', { phone, user_id: null, direction: 'out', body: `[simulator] ${reply}`, created_at: now() });
  c.redirect(`/admin/whatsapp?phone=${phone}`);
});

// ============ Plans & gifts ============
get('/admin/plans', 'admin:finance', (c) => {
  const plans = q.all<any>("SELECT p.*, u.first_name, u.last_name FROM plans p JOIN users u ON u.id=p.user_id WHERE p.status!='setup' ORDER BY p.id DESC LIMIT 200");
  const gifts = q.all<any>('SELECT g.*, u.first_name, u.last_name, t.amount, t.certificate_no FROM gifts g JOIN users u ON u.id=g.giver_id JOIN trades t ON t.id=g.trade_id ORDER BY g.id DESC LIMIT 100');
  const rolls = q.all<any>('SELECT r.*, u.first_name, u.last_name FROM rollovers r JOIN users u ON u.id=r.user_id ORDER BY r.id DESC LIMIT 50');
  const totalSaved = plans.reduce((s, p) => s + planSaved(p), 0);
  page(c, 'Plans & gifts', <>
    <Kpis items={[['Harvest Plans running', plans.filter((p) => ['active', 'paused', 'ready'].includes(p.status)).length], ['Saved in plans', <N k={totalSaved} />, 'Champions’ money, not yet in a trade'], ['Gifts waiting to be claimed', gifts.filter((g) => g.status === 'sent').length], ['Keep Growing pending', rolls.filter((r) => r.status === 'pending').length]]} />
    <Box title="Harvest Plans"><Table rows={plans} cols={[['Champion', (p) => <a href={`/admin/champions/${p.user_id}`}>{p.first_name} {p.last_name}</a>], ['Plan', (p) => p.name], ['Saved', (p) => <><N k={planSaved(p)} /> <span className="muted small">of {fmtNGN(p.target_amount)}</span></>], ['Monthly', (p) => <N k={p.monthly_amount} />], ['Card', (p) => p.card_label || 'manual'], ['Next', (p) => <D v={p.next_charge_at} />], ['Status', (p) => <S s={p.status} />]]} /></Box>
    <Box title="Gifts"><Table rows={gifts} cols={[['From', (g) => `${g.first_name} ${g.last_name}`], ['To', (g) => `${g.recipient_name} ${g.recipient_email || g.recipient_phone || ''}`], ['Trade', (g) => <>{g.certificate_no} · <N k={g.amount} /></>], ['Sent', (g) => <D v={g.created_at} />], ['Status', (g) => <S s={g.status} />]]} /></Box>
    <Box title="Keep Growing (rollovers)"><Table rows={rolls} cols={[['Champion', (r) => `${r.first_name} ${r.last_name}`], ['Amount', (r) => <N k={r.amount} />], ['Commodity', (r) => r.commodity], ['Status', (r) => <S s={r.status} />], ['Expires', (r) => <D v={r.expires_at} />]]} /></Box>
  </>);
});

// ============ Import existing users ============
get('/admin/champions/import', 'admin:super', (c) => page(c, 'Import existing users', <Box>
  <p>Upload a CSV with a header row. Columns: <code>first_name, last_name, email, phone, country, city, opening_balance</code>. Only the first three are required.</p>
  <ul className="small"><li>Each person gets an account and (if ticked) an email to set their password. The link proves their email address.</li><li>Opening balances become <b>pending adjustments</b> that a second admin approves in Wallets & ledger, so every naira has a record.</li><li>Existing emails are skipped.</li></ul>
  <Form action="/admin/champions/import" multipart submit="Import">
    <div className="field"><label htmlFor="a-csv">CSV file</label><input id="a-csv" type="file" name="csv" accept=".csv,text/csv" required /></div>
    <F label="Email each person a link to set their password" name="invite" type="checkbox" value={1} />
  </Form>
</Box>));
post('/admin/champions/import', 'admin:super', (c) => {
  const f = c.files.csv;
  if (!f) return c.redirect('/admin/champions/import', ['error', 'Choose a CSV file.']);
  const rows = parseCsv(f.data.toString('utf8').replace(/^﻿/, ''));
  if (!rows.length) return c.redirect('/admin/champions/import', ['error', 'The file has no rows.']);
  if (rows.length > 20000) return c.redirect('/admin/champions/import', ['error', 'Split files larger than 20,000 rows.']);
  const r = importUsers(rows, c.user!.id, { sendInvites: c.bool('invite') });
  c.redirect('/admin/champions', ['ok', `Imported ${r.created} accounts; ${r.balances} opening balances await a second approval in Wallets & ledger.${r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.slice(0, 5).join('; ')}${r.skipped.length > 5 ? '…' : ''}` : ''}`.slice(0, 900)]);
});

// ============ Homepage numbers ============
get('/admin/figures', 'admin:content', (c) => {
  const s = settings();
  const live = {
    champions: Number(q.val("SELECT COUNT(*) FROM users WHERE role='champion'") ?? 0),
    tons: Number(q.val("SELECT COALESCE(SUM(tonnage),0) FROM lots WHERE status='completed'") ?? 0),
    payouts: Number(q.val("SELECT COALESCE(SUM(amount + earnings),0) FROM trades WHERE status='paid'") ?? 0),
    farmers: Number(q.val("SELECT COALESCE(SUM(farmers),0) FROM lots WHERE status='completed'") ?? 0),
  };
  const shown = siteStats();
  const row = (label: string, name: string, value: string | number, liveV: string, shownV: string, hint: string) => (
    <tr><td><b>{label}</b><br /><span className="muted small">{hint}</span></td><td><input name={name} defaultValue={value} inputMode="numeric" aria-label={label} /></td><td className="num">{liveV}</td><td className="num"><b>{shownV}</b></td></tr>);
  page(c, 'Homepage numbers', <>
    <p className="muted">These four numbers show on the homepage and across the site, with a “+” after them (for example “1,000+ Harvest Champions”).</p>
    <form method="post" action="/admin/figures" className="card admin-box"><Csrf />
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Number</th><th>Your figure</th><th className="num">Platform activity so far</th><th className="num">Shown now</th></tr></thead>
        <tbody>
          {row('Harvest Champions', 'baseline_champions', s.baseline_champions, live.champions.toLocaleString('en'), shown.champions.toLocaleString('en') + '+', 'People who have backed trades with Kitovu')}
          {row('Tons in completed trades', 'baseline_tons', s.baseline_tons, live.tons.toLocaleString('en'), shown.tons.toLocaleString('en') + '+', 'Commodities moved')}
          {row('Paid out to Champions (₦)', 'baseline_payouts', naira(s.baseline_payouts), fmtNGN(live.payouts), fmtNGN(shown.payouts) + '+', 'Principal and earnings paid')}
          {row('Farmers served by Kitovu', 'baseline_farmers', s.baseline_farmers, live.farmers.toLocaleString('en'), shown.farmers.toLocaleString('en') + '+', 'Farmers Kitovu has worked with')}
        </tbody>
      </table></div>
      <fieldset className="field"><legend>How to show them</legend>
        <label className="check"><input type="radio" name="figures_mode" value="add" defaultChecked={s.figures_mode !== 'exact'} /> <span>Your figure <b>plus</b> platform activity (numbers grow by themselves as Champions join and get paid)</span></label>
        <label className="check"><input type="radio" name="figures_mode" value="exact" defaultChecked={s.figures_mode === 'exact'} /> <span>Exactly your figure (you update it yourself)</span></label>
      </fieldset>
      <div className="form-actions"><button className="btn btn-primary" type="submit">Save homepage numbers</button> <a className="btn btn-ghost" href="/" target="_blank">View homepage</a></div>
    </form>
  </>);
});
post('/admin/figures', 'admin:content', (c) => {
  const n = (k: string) => Math.max(0, Math.round(Number(String(c.body[k] ?? '').replace(/[₦,\s]/g, '')) || 0));
  const v = { baseline_champions: n('baseline_champions'), baseline_tons: n('baseline_tons'), baseline_payouts: Math.round(Number(String(c.body.baseline_payouts ?? '').replace(/[₦,\s]/g, '')) * 100) || 0, baseline_farmers: n('baseline_farmers'), figures_mode: c.body.figures_mode === 'exact' ? 'exact' : 'add' };
  for (const [k, val] of Object.entries(v)) setSetting(k as any, val);
  audit(c.user!.id, 'settings.figures', undefined, v, c.ip);
  c.redirect('/admin/figures', ['ok', 'Homepage numbers saved.']);
});

export const _ = { setSetting, ACTION_KINDS };

// ---------- LinkedIn connection ----------
function LinkedInStatus() {
  const a = liAuth(), days = liDaysLeft();
  if (a?.org && days !== null && days > 0) return <span className="small"><span className="tag tag-green">connected</span> posting as <b>{a.org_name}</b>; {a.refresh_token ? 'renews automatically' : `reconnect within ${days} days`}. <a href="/admin/linkedin/connect">Reconnect</a> · <a href="/admin/linkedin/pages">Change page</a></span>;
  if (a && !a.org) return <span className="small">Signed in. <a href="/admin/linkedin/pages">Choose the page to post as</a></span>;
  return <span className="small"><a className="btn btn-primary btn-sm" href="/admin/linkedin/connect">Connect LinkedIn</a> {days !== null && days <= 0 && <span className="tag tag-terra">expired</span>} Sign in as an admin of the ComboTrader LinkedIn page.</span>;
}
get('/admin/linkedin/connect', 'admin:content', (c) => {
  if (!liConfigured()) return c.redirect('/admin/marketing', ['error', 'Add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to the server settings first.']);
  const state = randomToken(16);
  c.setCookie('li_state', `${state}.${hmac(state)}`, { maxAge: 600 });
  c.redirect(liAuthUrl(state));
});
get('/admin/linkedin/callback', 'admin:content', async (c) => {
  const [state, sig] = String(c.cookies.li_state || '').split('.');
  c.setCookie('li_state', '', { maxAge: 0 });
  if (c.query.error) return c.redirect('/admin/marketing', ['error', `LinkedIn: ${String(c.query.error_description || c.query.error).slice(0, 200)}`]);
  if (!state || !sig || !safeEqual(hmac(state), sig) || state !== c.query.state) return c.redirect('/admin/marketing', ['error', 'LinkedIn sign-in expired. Please try again.']);
  try {
    const token = await liExchange(String(c.query.code || ''));
    audit(c.user!.id, 'linkedin.connect', undefined, undefined, c.ip);
    const pages = await liAdminPages(token);
    if (pages.length === 1) { liChoosePage(pages[0].urn, pages[0].name); return c.redirect('/admin/marketing', ['ok', `LinkedIn connected: posting as ${pages[0].name}.`]); }
    c.redirect('/admin/linkedin/pages');
  } catch (e: any) { audit(c.user!.id, 'linkedin.error', undefined, String(e.message).slice(0, 300)); c.redirect('/admin/marketing', ['error', String(e.message).slice(0, 300)]); }
});
get('/admin/linkedin/pages', 'admin:content', async (c) => {
  if (!liAuth()) return c.redirect('/admin/linkedin/connect');
  let pages: { urn: string; name: string }[] = [], err = '';
  try { pages = await liAdminPages(await liToken()); } catch (e: any) { err = e.message; }
  page(c, 'Choose a LinkedIn page', <Box title="Post as which page?">
    {err && <p className="error">{err}</p>}
    {pages.length ? <ul className="list">{pages.map((p) => <li key={p.urn}><span>{p.name} <span className="small muted">{p.urn}</span></span><Act action="/admin/linkedin/pages" fields={{ urn: p.urn, name: p.name }} label="Post as this page" tone="primary" /></li>)}</ul>
      : !err && <p>Your LinkedIn account isn’t an administrator or content admin of any page. Ask a page admin to add you (Page → Admin tools → Manage admins), then <a href="/admin/linkedin/connect">reconnect</a>.</p>}
    <p className="small muted">Redirect URL registered in the LinkedIn app: <code>{liRedirect()}</code></p>
  </Box>);
});
post('/admin/linkedin/pages', 'admin:content', (c) => {
  const urn = c.str('urn', 100);
  if (!/^urn:li:organization:\d+$/.test(urn)) return c.redirect('/admin/linkedin/pages', ['error', 'Choose a page.']);
  liChoosePage(urn, c.str('name', 120) || urn);
  audit(c.user!.id, 'linkedin.page', urn);
  c.redirect('/admin/marketing', ['ok', `LinkedIn posts will go to ${c.str('name', 120) || urn}.`]);
});
post('/admin/linkedin/disconnect', 'admin:content', (c) => { liDisconnect(); audit(c.user!.id, 'linkedin.disconnect'); c.redirect('/admin/marketing', ['ok', 'LinkedIn disconnected.']); });

// ---------- Facebook & Instagram connection ----------
function MetaStatus({ ch }: { ch: 'facebook' | 'instagram' }) {
  const a = metaAuth();
  if (ch === 'instagram') return a?.page_id ? (a.ig_id ? <span className="small"><span className="tag tag-green">connected</span> @{a.ig_username}</span> : <span className="small">No Instagram professional account is linked to {a.page_name}. Link it in the Instagram app (Settings → Account type and tools), then <a href="/admin/meta/pages">refresh</a>.</span>) : <span className="small muted">Connects together with Facebook.</span>;
  if (a?.page_id) return <span className="small"><span className="tag tag-green">connected</span> posting as <b>{a.page_name}</b>{a.subscribed ? '; comments, messages and lead forms come in' : '; comments and messages not subscribed yet'}. <a href="/admin/meta/connect">Reconnect</a> · <a href="/admin/meta/pages">Change Page</a></span>;
  if (a?.user_token) return <span className="small">Signed in. <a href="/admin/meta/pages">Choose the Page to post as</a></span>;
  return <span className="small"><a className="btn btn-primary btn-sm" href="/admin/meta/connect">Connect Facebook &amp; Instagram</a> Sign in as an admin of the ComboTrader Page.</span>;
}
get('/admin/meta/connect', 'admin:content', (c) => {
  if (!metaConfigured()) return c.redirect('/admin/marketing', ['error', 'Add META_APP_ID and META_APP_SECRET to the server settings first.']);
  const state = randomToken(16);
  c.setCookie('meta_state', `${state}.${hmac(state)}`, { maxAge: 600 });
  c.redirect(metaAuthUrl(state));
});
get('/admin/meta/callback', 'admin:content', async (c) => {
  const [state, sig] = String(c.cookies.meta_state || '').split('.');
  c.setCookie('meta_state', '', { maxAge: 0 });
  if (c.query.error) return c.redirect('/admin/marketing', ['error', `Facebook: ${String(c.query.error_description || c.query.error_reason || c.query.error).slice(0, 200)}`]);
  if (!state || !sig || !safeEqual(hmac(state), sig) || state !== c.query.state) return c.redirect('/admin/marketing', ['error', 'Facebook sign-in expired. Please try again.']);
  try {
    await metaExchange(String(c.query.code || ''));
    audit(c.user!.id, 'meta.connect', undefined, undefined, c.ip);
    const pages = (await metaPages()).filter((p) => p.canPost);
    if (pages.length === 1) { const r = await metaChoosePage(pages[0].id); return c.redirect('/admin/marketing', ['ok', `Connected: Facebook Page ${r.page}${r.instagram ? ` and Instagram @${r.instagram}` : ''}.`]); }
    c.redirect('/admin/meta/pages');
  } catch (e: any) { audit(c.user!.id, 'meta.error', undefined, String(e.message).slice(0, 300)); c.redirect('/admin/marketing', ['error', String(e.message).slice(0, 300)]); }
});
get('/admin/meta/pages', 'admin:content', async (c) => {
  if (!metaAuth()?.user_token) return c.redirect('/admin/meta/connect');
  let pages: Awaited<ReturnType<typeof metaPages>> = [], err = '';
  try { pages = await metaPages(); } catch (e: any) { err = e.message; }
  const who = pages.some((p) => p.canPost) ? null : await metaWhoAmI();
  page(c, 'Choose a Facebook Page', <Box title="Post as which Page?">
    {err && <p className="error">{err}</p>}
    {pages.length ? <ul className="list">{pages.map((p) => <li key={p.id}><span>{p.name} {p.ig ? <span className="small">· Instagram @{p.ig.username}</span> : <span className="small muted">· no Instagram linked</span>}{!p.canPost && <span className="tag tag-grey">no posting permission</span>}</span>{p.canPost && <Act action="/admin/meta/pages" fields={{ id: p.id }} label="Use this Page" tone="primary" />}</li>)}</ul>
      : !err && <p>This Facebook account doesn’t manage any Pages that shared access with ComboTrader. <a href="/admin/meta/connect">Reconnect</a> and, when Facebook asks, select the ComboTrader Page (and its Instagram account).</p>}
    {who && <div className="small"><p><b>Signed in to Facebook as:</b> {who.name}</p>
      <p><b>Permissions granted:</b> {who.granted.join(', ') || 'none'}</p>
      {who.missing.length > 0 && <p><b>Not granted:</b> {who.missing.join(', ')}. Add these in the Meta app’s use cases (Customise → Permissions), then reconnect.</p>}
      <p>If the ComboTrader Page is in your business portfolio, give this Facebook profile access to it: business.facebook.com → Settings → Accounts → Pages → ComboTrader → People → Add / Facebook access → Full control. Then reconnect and, on the Facebook screen, choose “Edit access” and tick ComboTrader.</p></div>}
    <p className="small muted">Redirect URL registered in the Meta app: <code>{metaRedirect()}</code></p>
  </Box>);
});
post('/admin/meta/pages', 'admin:content', async (c) => {
  try { const r = await metaChoosePage(c.str('id', 40)); audit(c.user!.id, 'meta.page', c.str('id', 40)); c.redirect('/admin/marketing', ['ok', `Connected: Facebook Page ${r.page}${r.instagram ? ` and Instagram @${r.instagram}` : ''}.`]); }
  catch (e: any) { c.redirect('/admin/meta/pages', ['error', e.message]); }
});
post('/admin/meta/disconnect', 'admin:content', (c) => { metaDisconnect(); audit(c.user!.id, 'meta.disconnect'); c.redirect('/admin/marketing', ['ok', 'Facebook & Instagram disconnected.']); });

// ============ Contacts & sequences, content library, playbook ============
const LIST_LABEL: Record<string, string> = { sequence: 'Email sequence', newsletter: 'Newsletter', blog: 'New articles' };
function ImportsBox() {
  const ims = q.all<any>('SELECT * FROM contact_imports ORDER BY id DESC LIMIT 10');
  if (!ims.length) return null;
  const pending = (im: any) => Number(q.val('SELECT COUNT(*) FROM leads WHERE import_id=? AND email_check IS NULL', im.id) ?? 0);
  return <Box title="Imports" id="imports">
    <p className="small muted">Public addresses (Gmail, Yahoo, Outlook…) are added straight away. Chidi checks every company or organisation address; nothing is sent to it until it passes. Duplicates and anyone removed or unsubscribed before are never added.</p>
    <Table rows={ims} cols={[
      ['Import', (im) => <><b>#{im.id}</b><br /><span className="small muted">{String(im.created_at).slice(0, 16).replace('T', ' ')}{im.source ? ` · ${im.source}` : ''}</span></>],
      ['Rows', (im) => im.file_rows],
      ['Imported', (im) => im.imported],
      ['Public: added', (im) => im.public_added],
      ['Company: to check', (im) => <>{im.to_check}{im.status === 'checking' ? <span className="small muted"><br />{pending(im)} still waiting</span> : null}</>],
      ['Cleared', (im) => im.cleared],
      ['Removed: general (info@…)', (im) => im.removed_general],
      ['Removed: bad domain', (im) => im.removed_domain + im.removed_no_answer],
      ['Duplicates', (im) => <>{im.dup_in_file}<span className="small muted"><br />+{im.already_contacts} already contacts</span></>],
      ['Not re-added', (im) => im.removed_before + im.opted_out],
      ['Ready', (im) => <b>{im.public_added + im.cleared}</b>],
      ['Status', (im) => <>{im.status === 'done' ? 'Done' : 'Checking…'}<br /><a className="small" href={`/admin/audience/import/${im.id}.csv`}>Each row (CSV)</a></>],
    ]} />
  </Box>;
}
function EmailHealthBox() {
  const h = emailHealth(7);
  const slow = Object.entries(JSON.parse(String(settings().email_slow_groups || '{}'))).filter(([, u]) => String(u) > now()).map(([g]) => g);
  const p = (v: number | null) => (v === null ? '–' : `${v}%`);
  const cols: [string, (r: HealthRow) => any][] = [['Sent', (r) => r.sent], ['Delivered', (r) => p(rates(r).delivery)], ['Opened', (r) => p(rates(r).open)], ['Bounced', (r) => p(rates(r).bounce)], ['Delayed', (r) => p(rates(r).delay)]];
  return <Box title="Email health (last 7 days)">
    {!h.total.sent ? <p className="muted">No marketing email sent in the last 7 days.</p> : <>
      <p className="small muted">Delivered = reached the person’s mail server (aim for 95%+). Opened is a share of delivered; Apple Mail opens every email automatically, so use it to compare subject lines, not as a count of readers. Bounced = refused or bounced (keep under 2%; each address is removed). Clicks are in Marketing.{h.total.tracked < h.total.sent ? ' Delivery and opens need the Resend webhook; emails sent before it was set up show as not delivered.' : ''}{settings().email_slowdown_until > now() ? ` Sending at half pace until ${String(settings().email_slowdown_until).slice(0, 10)} (delivery dropped).` : ''}{slow.length ? ` Sending slowly to ${slow.join(', ')} for now (they were delaying our mail).` : ''}</p>
      <Table rows={[h.total, ...h.byGroup]} cols={[['Mailbox', (r) => r.name === 'All marketing email' ? <b>{r.name}</b> : r.name], ...cols]} />
      <h4 className="small">By campaign</h4>
      <Table rows={h.byCampaign} cols={[['Campaign', (r) => r.name], ...cols]} />
    </>}
  </Box>;
}
get('/admin/audience', 'admin:content', (c) => {
  const s = libraryStats();
  const recent = q.all<any>("SELECT * FROM leads WHERE lists IS NOT NULL AND lists!='' ORDER BY id DESC LIMIT 30");
  const sc = scanStats();
  page(c, 'Contacts & email sequences', <>
    <p className="small muted"><b>Pre-scan:</b> before anything is sent, Chidi (the email agent) removes general company inboxes (info@, admin@, sales@, inquiries@…), merges duplicates (the same mailbox written twice, in any case, with a +tag, or Gmail with and without dots), then checks every address on a company or organisation domain: does the domain still exist and still have a mail server? Addresses that fail are removed for good. Gmail, Yahoo, Outlook and similar are not looked up. Any address the email service refuses on the first send is also removed. <Act action="/admin/audience/scan" label="Check addresses now" /></p>
    <p className="muted">Add people who <b>asked to hear from Kitovu or ComboTrader</b> (event sign-ups, partners, customers, a group’s members who agreed). They get the chosen email sequence one email at a time, the fortnightly newsletter and/or new articles. Everyone can stop with one click; people who stopped are never re-added. Champions already on the platform get their own lifecycle emails instead of a sequence.</p>
    <Kpis items={[['Contacts on lists', s.contacts], ['On the new-articles list', s.blogList], ['Addresses checked and cleared', sc.ok, `${sc.waiting} waiting for the pre-scan · ${sc.removed} removed (domain gone or takes no email) · ${sc.general} general company addresses removed · ${sc.duplicates} duplicates merged`], ['Marketing emails waiting for their slot', marketingQueued(), `${marketingDailyCap()} today (warm-up ${settings().email_warmup_steps}, then up to ${settings().sequence_daily_cap} a day), spread evenly 9:00–19:00, Monday to Friday; webmail addresses first · provider limit: ${quotaSummary()}${String(settings().marketing_paused_until || '') > now() ? ' · PAUSED: too many failed' : ''}`], ['Sequences', settings().sequences_enabled ? 'on' : 'off']]} />
    <ImportsBox />
    <EmailHealthBox />
    <div className="grid-2 top">
      <Box title="Add contacts">
        <form method="post" action="/admin/audience/import" encType="multipart/form-data" className="stack"><Csrf />
          <label className="field"><span>Paste contacts: one per line, “email” or “email, name”. A header row <code>email,name,phone,lang</code> also works.</span>
            <textarea name="text" rows={8} placeholder={'ada@example.com, Ada Obi\nbola@example.com'} /></label>
          <label className="field"><span>…or upload a CSV or Excel (.xlsx) file</span><input type="file" name="file" accept=".csv,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" /></label>
          <fieldset className="field"><legend>Add them to</legend>
            <label><input type="checkbox" name="lists[]" value="sequence" defaultChecked /> An email sequence:</label>{' '}
            <select name="sequence" aria-label="Sequence">{Object.entries(SEQUENCES).map(([k, v]) => <option key={k} value={k}>{v.name} ({v.steps.length} emails)</option>)}</select><br />
            <label><input type="checkbox" name="lists[]" value="newsletter" defaultChecked /> The fortnightly newsletter</label><br />
            <label><input type="checkbox" name="lists[]" value="blog" /> Emails when a new article is published</label>
          </fieldset>
          <F label="Where they came from (for your records)" name="source" placeholder="e.g. ICAN Lagos session, 12 Nov" />
          <label className="field"><span><input type="checkbox" name="consent" value="1" required /> <b>These people asked to hear from Kitovu or ComboTrader</b> (required by the Nigeria Data Protection Act).</span></label>
          <button className="btn btn-primary btn-sm">Add contacts</button>
        </form>
      </Box>
      <Box title="Sequences">
        <Table rows={s.seq} cols={[['Sequence', (r) => <a href={`/admin/library#seq-${r.key}`}>{r.name}</a>], ['Emails', (r) => r.steps], ['In progress', (r) => r.active]]} />
        <p className="small muted">Emails go out at 9:00 Lagos time on their day, one step at a time, and stop as soon as the person signs up or clicks “stop”. Preview every email in the <a href="/admin/library">content library</a>.</p>
      </Box>
    </div>
    <Box title="Recently added"><Table rows={recent} cols={[['Email', (r) => r.email], ['Name', (r) => r.name || ''], ['Lists', (r) => String(r.lists).split(',').map((x) => LIST_LABEL[x] || x).join(', ')], ['Sequence', (r) => r.seq ? `${SEQUENCES[r.seq]?.name || r.seq}: email ${r.seq_step + 1}` : r.seq_step ? 'finished' : '—'], ['Status', (r) => <S s={r.status} />], ['From', (r) => <span className="small">{r.note || r.source}</span>]]} empty="No contacts yet." /></Box>
  </>);
});
get('/admin/audience/import/:id', 'admin:content', (c) => {
  const id = Number(String(c.params.id).replace(/\.csv$/, ''));
  const rows = q.all<any>('SELECT line, email, outcome FROM contact_import_rows WHERE import_id=? ORDER BY COALESCE(line, 0), id', id);
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  c.send(200, `\uFEFF${['Line in file,Email (or row text),What happened', ...rows.map((r) => [r.line ?? '', r.email, r.outcome].map(cell).join(','))].join('\r\n')}`, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="import-${id}-rows.csv"`, 'Cache-Control': 'no-store' });
});
post('/admin/audience/scan', 'admin:content', async (c) => { c.redirect('/admin/audience', ['ok', `Address check: ${await runOrRequestJob('scan', c.user!.id)}.`]); });
post('/admin/audience/import', 'admin:content', (c) => {
  const file = c.files?.file;
  // A spreadsheet (.xlsx) is read sheet-by-cell; a CSV or pasted list as text. Old .xls files must be re-saved.
  let parsed: ReturnType<typeof parseContactsDetailed>;
  if (file?.data && isOldXls(file.data)) return c.redirect('/admin/audience', ['error', 'This is an old Excel .xls file. In Excel, choose File → Save As → Excel Workbook (.xlsx) or CSV, then upload that.']);
  try {
    if (file?.data && isXlsx(file.data)) { const fromSheet = parseContactsDetailed(xlsxRows(file.data)); const pasted = parseContactsDetailed(c.str('text', 2_000_000)); parsed = { rows: [...fromSheet.rows, ...pasted.rows], invalid: [...fromSheet.invalid, ...pasted.invalid], dataRows: fromSheet.dataRows + pasted.dataRows, header: fromSheet.header }; }
    else parsed = parseContactsDetailed(`${c.str('text', 2_000_000)}\n${file?.data ? file.data.toString('utf8') : ''}`);
  } catch (e: any) { return c.redirect('/admin/audience', ['error', `Could not read the file: ${e.message}`]); }
  const rows = parsed.rows, fileRows = parsed.dataRows;
  if (!rows.length) return c.redirect('/admin/audience', ['error', `No email addresses found in ${fileRows} rows. Check that the file has an “Email” column.`]);
  const lists = (Array.isArray(c.body['lists']) ? c.body['lists'] : [c.body['lists']]).filter((x: unknown) => ['sequence', 'newsletter', 'blog'].includes(String(x))) as ListName[];
  if (!lists.length) return c.redirect('/admin/audience', ['error', 'Choose at least one list.']);
  try {
    const r = importContacts(rows, { lists, sequence: c.str('sequence', 20), source: c.str('source', 200), consent: c.bool('consent'), by: c.user!.id, fileRows, invalid: parsed.invalid });
    const bad = parsed.invalid.length;
    // The numbers before the check; Chidi starts checking company addresses now and the table below updates as he goes.
    if (r.toCheck) void runOrRequestJob('scan', c.user!.id).catch(() => undefined);
    c.redirect('/admin/audience#imports', ['ok', `Import #${r.importId}: ${fileRows} rows. ${r.added} imported: ${r.publicAdded} public email addresses added straight away, ${r.toCheck} company addresses for Chidi to check${r.toCheck ? ' (checking now; you’ll get an email with the final numbers)' : ''}. Not added: ${r.general} general company addresses (info@, admin@…), ${r.dupFile} duplicates in the file, ${r.updated} already in your contacts (updated), ${r.removedBefore} removed before, ${r.optedOut} unsubscribed${bad > 0 ? `, ${bad} rows without a valid email` : ''}. Download “What happened to each row” in the Imports table to check any line.`]);
  } catch (e: any) { c.redirect('/admin/audience', ['error', e.message]); }
});

get('/admin/library', 'admin:content', (c) => {
  const s = libraryStats();
  const used = new Set(q.all<any>("SELECT slug FROM posts WHERE lang='en'").map((p) => p.slug));
  page(c, 'Content library', <>
    <p className="muted">Written content the agents use and send: <b>{s.blogTotal}</b> articles, <b>{s.newsletterTotal}</b> newsletters, {Object.keys(SEQUENCES).length} email sequences, Champion emails, partnership outreach and ready answers. The Growth agent proposes the next article every week and the Email agent the next newsletter every two weeks (with today’s lots, Trail and prices filled in); approve them in <a href="/admin/agents">AI agents</a>. With AI on, agents use the library and the <a href="/admin/playbook">playbook</a> as their reference; in rules mode they send it as written.</p>
    <Kpis items={[['Articles published from the library', `${s.blogUsed} of ${s.blogTotal}`], ['Next newsletter', s.newsletterNext <= s.newsletterTotal ? `#${s.newsletterNext}` : 'all sent'], ['Weekly article', settings().library_blog ? 'on' : 'off'], ['Fortnightly newsletter', settings().library_newsletter ? 'on' : 'off']]} />
    <div className="btn-row"><Act action="/admin/library/run" label="Prepare what’s due now" /></div>
    <Box title="Email sequences">{Object.entries(SEQUENCES).map(([k, sq]) => <details key={k} id={`seq-${k}`}><summary><b>{sq.name}</b> · {sq.steps.length} emails · <span className="small muted">{sq.audience}</span></summary>
      <ol className="list">{sq.steps.map((st) => <li key={st.key}><span>Day {st.day}: <b>{st.subject.replace('{name}', 'Ada')}</b> <span className="small muted">{st.preview}</span></span><a className="btn btn-ghost btn-sm" href={`/admin/library/email/${k}/${st.key}`} target="_blank">Preview</a></li>)}</ol></details>)}</Box>
    <Box title="Newsletters"><Table rows={NEWSLETTERS} cols={[['#', (n) => n.n], ['Subject (A / B)', (n) => <><b>{n.subject}</b><br /><span className="small muted">{n.subject_b}</span></>], ['Theme', (n) => n.theme], ['', (n) => <a className="btn btn-ghost btn-sm" href={`/admin/library/newsletter/${n.n}`} target="_blank">Preview</a>]]} /></Box>
    <Box title="Articles"><Table rows={BLOG} cols={[['Cover', (b) => <img src={`/admin/library/cover/post/${b.slug}.jpg`} alt="" width={128} height={72} loading="lazy" style={{ borderRadius: 4, display: 'block' }} />], ['Title', (b) => <><b>{b.title}</b><br /><span className="small muted">{b.excerpt}</span></>], ['Category', (b) => b.category.replace(/-/g, ' ')], ['Status', (b) => used.has(b.slug) ? <a href={`/chronicles/${b.slug}`} target="_blank">on the site</a> : <span className="muted">waiting</span>], ['', (b) => <a className="btn btn-ghost btn-sm" href={`/admin/library/post/${b.slug}`} target="_blank">Preview</a>]]} /></Box>
    <Box title="Ready answers (Support agent)"><ul className="list">{RESPONSES.map((r) => <li key={r.q}><span><b>{r.q}</b><br /><span className="small">{r.a}</span></span></li>)}</ul></Box>
  </>);
});
post('/admin/library/run', 'admin:content', (c) => { seedLibrary(); const r = runLibrary(); c.redirect('/admin/library', ['ok', r === 'nothing due' ? 'Nothing due yet (one article a week, one newsletter every two weeks).' : `${r}. Approve in AI agents.`]); });
const previewShell = (title: string, md: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:680px;margin:32px auto;padding:0 16px;color:#1E1E1A}h1,h2{font-family:Georgia,serif;color:#1F4D2B}a{color:#1F4D2B}</style></head><body><h1>${escapeHtml(title)}</h1>${marked.parse(md, { async: false })}</body></html>`;
get('/admin/library/post/:slug', 'admin:content', (c) => { const b = BLOG.find((x) => x.slug === c.params.slug); if (!b) throw new HttpError(404, 'Not found'); c.html(previewShell(b.title, `![Cover](/admin/library/cover/post/${b.slug}.jpg)\n\n*${b.excerpt}*\n\n${b.body}`)); });
// Cover previews, drawn on request (the saved copies are made when an article or newsletter is prepared).
get('/admin/library/cover/:kind/:id', 'admin:content', async (c) => {
  const id = String(c.params.id).replace(/\.jpg$/, '');
  let img: Buffer;
  if (c.params.kind === 'post') { const b = BLOG.find((x) => x.slug === id); if (!b) throw new HttpError(404, 'Not found'); img = await libraryCover(b.slug, b.title, b.category); }
  else { const x = NEWSLETTERS.find((n) => n.n === Number(id)); if (!x) throw new HttpError(404, 'Not found'); img = await newsletterCover(x.n, x.subject); }
  c.send(200, img, 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' });
});
get('/admin/library/newsletter/:n', 'admin:content', (c) => { const r = renderNewsletter(Number(c.params.n)); if (!r) throw new HttpError(404, 'Not found'); c.html(previewShell(r.subject, `**Subject B:** ${r.subject_b}\n\n${r.body.replace(/^!\[[^\]]*\]\([^)]*\)/, `![Cover](/admin/library/cover/newsletter/${Number(c.params.n)}.jpg)`)}`)); });
get('/admin/library/email/:seq/:step', 'admin:content', (c) => { const st = SEQUENCES[c.params.seq]?.steps.find((x) => x.key === c.params.step); if (!st) throw new HttpError(404, 'Not found'); const f = (s: string) => s.replace(/\{name\}/g, 'Ada'); c.html(previewShell(f(st.subject), `*${st.preview}*\n\n${f(st.body)}\n\n**[${st.cta.label}](${config.baseUrl}${st.cta.path})**`)); });

get('/admin/playbook', 'admin:any', (c) => page(c, 'Marketing & sales playbook', <>
  <p className="muted">The briefing pack in the form the agents read. Every writing agent (Social, Email, Prospector, Growth, Support, Chief of Staff) gets the parts it needs in its instructions, and posts using words from the avoid list are flagged for review. Full document: <a href={PLAYBOOK_DOC} target="_blank" rel="noopener">Marketing &amp; Sales Briefing Pack</a>. To change how agents behave, edit the pack and ask for the playbook to be updated.</p>
  <Box title={`Core promise: “${PROMISE}”`}><Table rows={[...SEGMENTS]} cols={[['Segment', (s) => <b>{s.name}</b>], ['Who', (s) => <span className="small">{s.who}</span>], ['First fear', (s) => <span className="small">{s.fear}</span>], ['Lead with', (s) => <span className="small">{s.message}</span>], ['Phase', (s) => s.phase]]} /></Box>
  <div className="grid-2 top">
    <Box title="Where">{LOCATIONS.map((l) => <p key={l.phase} className="small"><b>Phase {l.phase}:</b> {l.places.join(', ')}</p>)}</Box>
    <Box title="Content pillars"><Table rows={[...PILLARS]} cols={[['Pillar', (p) => p.name], ['Share', (p) => `${p.share}%`], ['Shows', (p) => <span className="small">{p.shows}</span>]]} /></Box>
  </div>
  <div className="grid-2 top">
    <Box title="Guardrails"><ul className="small">{GUARDRAILS.rules.map((r) => <li key={r}>{r}</li>)}</ul><p className="small"><b>Never use:</b> {GUARDRAILS.avoid.join(', ')}</p><p className="small"><b>Prefer:</b> {GUARDRAILS.use.join(', ')}</p></Box>
    <Box title="Prospector sources">{SOURCES.prospect.map((s) => <p key={s.type} className="small"><b>{s.type}:</b> {s.where}</p>)}<p className="small"><b>Listening:</b> {SOURCES.listen.join('; ')}</p></Box>
  </div>
</>));

// ---------- Chief of Staff ----------
get('/admin/chief', 'admin:any', (c) => {
  const brief = q.get<any>('SELECT * FROM chief_briefs ORDER BY id DESC LIMIT 1');
  const older = q.all<any>('SELECT id, headline, mode, created_at FROM chief_briefs ORDER BY id DESC LIMIT 14 OFFSET 1');
  const tasks = q.all<any>('SELECT * FROM agent_tasks ORDER BY id DESC LIMIT 40');
  const tri = chiefTriage();
  const acts = new Map(q.all<any>(`SELECT id, agent, title, risk FROM agent_actions WHERE status='proposed'`).map((a) => [a.id, a]));
  const s = settings();
  const mine = rolesOf(c.user!.admin_roles);
  const decisions = q.all<any>("SELECT * FROM chief_recs WHERE status='open' ORDER BY priority, created_at").filter((r) => mine.includes('super') || rolesOf(r.roles).some((x) => mine.includes(x)));
  const decided = q.all<any>("SELECT r.*, u.first_name FROM chief_recs r LEFT JOIN users u ON u.id=r.decided_by WHERE r.status!='open' ORDER BY r.updated_at DESC LIMIT 15");
  page(c, 'Adaeze · Chief of Staff', <>
    <p className="muted">Every morning at 8:00 (after the other agents) Adaeze, the Chief of Staff, reads the whole platform, emails you a brief with ranked recommendations, sends each other admin the decisions their role owns, and asks the other agents to act on what it finds: push a lot that is behind, pause promotion when Treasury is short, favour the topics getting clicks, switch off wording that keeps losing, nudge stuck Champions, find new organisations. Three days later it checks whether each task moved the result and remembers which kinds work. It cannot move money, change rates or publish anything itself: what agents produce still waits for your approval in <a href="/admin/agents">AI agents</a>. Mode: <b>{agentMode('chief') === 'ai' && aiLive() ? 'AI' : 'Rules'}</b>{agentMode('chief') === 'ai' && aiLive() ? '' : ' (fixed thresholds; switch the agents to AI for a written brief and judgement)'}.</p>
    <div className="btn-row"><a className="btn btn-primary" href="/admin/chief/chat">Chat with Adaeze</a><Act action="/admin/chief/run" label="Run the brief now" /><Act action="/admin/chief/assign" label={s.chief_assign ? 'Stop assigning tasks (recommend only)' : 'Allow it to assign tasks'} fields={{ on: s.chief_assign ? '0' : '1' }} /></div>
    <Box title={`Decisions for you (${decisions.length})`} id="decisions">
      <p className="small muted">Adaeze sends each admin only the decisions their role owns (Finance, Operations, Content, Support), with their numbers, every morning. Mark each one when you have acted. Anything still open after two days goes into the founder’s brief.</p>
      {decisions.length ? <ul className="list">{decisions.map((r) => <li key={r.id}><span>{r.priority <= 2 ? <b>{r.text}</b> : r.text}<br /><span className="small muted">For {rolesOf(r.roles).join(', ')} · since {String(r.created_at).slice(0, 10)}{r.seen > 1 ? ` · raised ${r.seen} times` : ''}{r.link ? <> · <a href={r.link}>Open</a></> : null}</span></span>
        <form method="post" action={`/admin/chief/decide/${r.id}`} className="inline-form"><Csrf /><input name="note" placeholder="Note (optional)" aria-label="Note" /><button className="btn btn-green btn-sm" name="action" value="done">Done</button><button className="btn btn-ghost btn-sm" name="action" value="dismissed">Not now</button></form></li>)}</ul> : <p className="muted">Nothing waiting for you.</p>}
      {decided.length ? <details><summary className="small">Recently decided</summary><ul className="small">{decided.map((r) => <li key={r.id}>{String(r.decided_at || r.updated_at).slice(0, 10)} · {r.status === 'done' ? 'Done' : r.status === 'dismissed' ? 'Not now' : 'Cleared by itself'}{r.first_name ? ` (${r.first_name})` : ''}: {r.text}{r.note ? ` · ${r.note}` : ''}</li>)}</ul></details> : null}
    </Box>
    {brief ? <Box title={`Brief · ${String(brief.created_at).slice(0, 16).replace('T', ' ')} (${brief.mode})`}><div className="prose" dangerouslySetInnerHTML={{ __html: marked.parse(escapeHtml(brief.body).replace(/&gt;/g, '>'), { async: false }) as string }} /></Box> : <Box title="No brief yet"><p className="muted">Run the brief now to see the first one.</p></Box>}
    <Box title="Approval triage" id="triage">
      <p className="small muted">Low-risk proposals with no off-message wording (no promises of returns, guarantees or “investment” language), excluding outreach, replies and account flags, which always need a person.</p>
      {tri.safe.length ? <><ul className="list">{tri.safe.map((id) => acts.get(id)).filter(Boolean).map((a: any) => <li key={a.id}><span><b>{agentLabel(a.agent)}</b> · {a.title}</span></li>)}</ul><Act action="/admin/chief/approve-safe" label={`Approve these ${tri.safe.length}`} tone="green" confirm={`Approve ${tri.safe.length} low-risk proposals?`} /></> : <p className="muted">Nothing safe to batch-approve.</p>}
      {tri.review.length ? <p className="small">{tri.review.length} other proposal{tri.review.length === 1 ? '' : 's'} need your judgement in <a href="/admin/agents">AI agents</a>.</p> : null}
    </Box>
    <Box title="Ask an agent to do something">
      <Form action="/admin/chief/task" submit="Assign and run">
        <F label="Task" name="kind" options={Object.entries(TASK_KINDS).map(([k, v]) => [k, `${agentLabel(v.agent)}: ${v.what}`] as [string, string])} />
        <F label="Lot code (lot tasks)" name="lot_code" placeholder="e.g. MZ-2611" />
        <F label="Topic (boost) or days (pause)" name="value" />
      </Form>
    </Box>
    <Box title="Tasks and what came of them"><Table rows={tasks} cols={[['When', (t) => String(t.created_at).slice(0, 10)], ['Agent', (t) => agentLabel(t.assigned_to)], ['Task', (t) => <><b>{t.kind}</b><br /><span className="small muted">{t.reason}</span></>], ['Result', (t) => <span className="small">{t.status}: {t.result}</span>], ['Did it work?', (t) => <span className="small">{t.outcome || (t.status === 'done' ? 'checking after 3 days' : '')}</span>], ['By', (t) => t.created_by === 'chief' ? 'Adaeze' : 'an admin']]} empty="No tasks yet." /></Box>
    {older.length ? <Box title="Earlier briefs"><ul className="list">{older.map((b) => <li key={b.id}><span>{String(b.created_at).slice(0, 10)} · {b.headline}</span><a className="btn btn-ghost btn-sm" href={`/admin/chief/brief/${b.id}`} target="_blank">Open</a></li>)}</ul></Box> : null}
  </>);
});
get('/admin/chief/brief/:id', 'admin:any', (c) => { const b = q.get<any>('SELECT * FROM chief_briefs WHERE id=?', Number(c.params.id)); if (!b) throw new HttpError(404, 'Not found'); c.html(previewShell(`Brief ${String(b.created_at).slice(0, 10)}`, escapeHtml(b.body).replace(/&gt;/g, '>'))); });
// ---------- Email log ----------
get('/admin/emails', 'admin:content', (c) => {
  const who = String(c.query.q || '').trim().toLowerCase().slice(0, 120);
  const status = ['queued', 'sent', 'failed', 'cancelled'].includes(String(c.query.status)) ? String(c.query.status) : '';
  const byCampaign = q.all<any>(`SELECT campaign, SUM(status='sent') sent, SUM(status='queued') queued, SUM(status='failed') failed, SUM(status='cancelled') cancelled,
    SUM(delivered_at IS NOT NULL) delivered, SUM(opened_at IS NOT NULL) opened FROM outbox WHERE kind='marketing' GROUP BY campaign ORDER BY MAX(id) DESC LIMIT 30`);
  const plan = q.all<any>("SELECT substr(datetime(send_after, '+1 hour'), 1, 10) day, COUNT(*) n FROM outbox WHERE kind='marketing' AND status='queued' AND send_after IS NOT NULL GROUP BY day ORDER BY day LIMIT 20");
  const sentToday = Number(q.val("SELECT COUNT(*) FROM outbox WHERE kind='marketing' AND status='sent' AND sent_at>=?", new Date(new Date(Date.now() + 3600e3).toISOString().slice(0, 10) + 'T00:00:00+01:00').toISOString()) ?? 0);
  const where = ["channel='email'"], args: any[] = [];
  if (who) { where.push('lower(recipient) LIKE ?'); args.push(`%${who}%`); }
  if (status) { where.push('status=?'); args.push(status); }
  const rows = q.all<any>(`SELECT id, kind, campaign, recipient, subject, status, error, send_after, sent_at, delivered_at, opened_at, bounced_at, created_at FROM outbox WHERE ${where.join(' AND ')} ORDER BY COALESCE(sent_at, send_after, created_at) DESC LIMIT 100`, ...args);
  page(c, 'Email log', <>
    <p className="muted">Every email ComboTrader sends: marketing (sequences, newsletters, articles, invitations, outreach, Champion campaigns) and account emails (codes, receipts). Marketing goes out at the paced rate, 9:00–19:00 Lagos time on weekdays. Delivered and opened come from Resend. Health by mailbox type is on <a href="/admin/audience">Contacts &amp; sequences</a>.</p>
    <Kpis items={[['Marketing emails sent today', sentToday], ['Waiting to send', plan.reduce((a, r) => a + r.n, 0), plan.length ? `last one ${plan[plan.length - 1].day}` : 'none waiting']]} />
    <div className="grid-2 top">
      <Box title="By campaign"><Table rows={byCampaign} cols={[['Campaign', (r) => campaignFamily(r.campaign) + (r.campaign && r.campaign.startsWith('nl-') ? ` #${r.campaign.split('-')[1]}${r.campaign.endsWith('-b') ? ' (subject B)' : ''}` : '')], ['Sent', (r) => r.sent], ['Waiting', (r) => r.queued], ['Delivered', (r) => r.delivered], ['Opened', (r) => r.opened], ['Failed', (r) => r.failed], ['Cancelled', (r) => <span className="muted" title="Duplicates or removed addresses">{r.cancelled}</span>]]} empty="No marketing email yet." /></Box>
      <Box title="Schedule (waiting emails per day)"><Table rows={plan} cols={[['Day', (r) => r.day], ['Emails', (r) => r.n]]} empty="Nothing waiting." /></Box>
    </div>
    <Box title="Emails">
      <form method="get" className="btn-row"><input name="q" defaultValue={who} placeholder="Search an email address" aria-label="Search" />
        <select name="status" defaultValue={status} aria-label="Status"><option value="">Any status</option><option value="sent">Sent</option><option value="queued">Waiting</option><option value="failed">Failed</option><option value="cancelled">Cancelled</option></select>
        <button className="btn btn-ghost btn-sm">Show</button></form>
      <Table rows={rows} cols={[['To', (m) => m.recipient], ['Subject', (m) => <span className="small">{m.subject}<br /><span className="muted">{m.kind === 'marketing' ? campaignFamily(m.campaign) : 'Account email'}</span></span>],
        ['Status', (m) => <span className="small"><S s={m.status} />{m.delivered_at ? ' · delivered' : ''}{m.opened_at ? ' · opened' : ''}{m.bounced_at ? ' · bounced' : ''}{m.error ? <><br /><span className="muted">{String(m.error).slice(0, 80)}</span></> : null}</span>],
        ['When', (m) => <span className="small">{m.status === 'queued' ? `goes ${String(m.send_after || '').replace('T', ' ').slice(0, 16)} UTC` : String(m.sent_at || m.created_at).replace('T', ' ').slice(0, 16) + ' UTC'}</span>]]} empty="No emails match." />
    </Box>
  </>);
});

// ---------- Telegram ----------
const TG_STATUS: Record<string, string> = { needs_person: 'Needs a person', with_person: 'Team replying', closed: 'Done' };
function TgInbox({ c }: { c: Ctx }) {
  const f = c.query.f === 'all' ? 'all' : 'attention';
  const rows = telegramConversations(f);
  return <Box title="Conversations" id="conversations">
    <p className="small muted">Adaeze answers everyone first. A conversation lands under <b>Needs a person</b> when someone sends /person or asks about money, withdrawals or their account. Open it to read the whole chat and reply on Telegram. While you are replying, Adaeze stays quiet in that chat for 12 hours.</p>
    <div className="btn-row"><a className={`btn btn-sm ${f === 'attention' ? 'btn-primary' : 'btn-ghost'}`} href="/admin/telegram#conversations">Needs a person</a><a className={`btn btn-sm ${f === 'all' ? 'btn-primary' : 'btn-ghost'}`} href="/admin/telegram?f=all#conversations">All conversations</a></div>
    <Table rows={rows} cols={[
      ['Last message', (r) => <D v={r.last_at} time />],
      ['Who', (r) => <>{r.user_id ? <a href={`/admin/champions/${r.user_id}`}>{r.name || `Champion #${r.user_id}`}</a> : (r.name || 'Telegram user')}{r.username ? <><br /><span className="small muted">@{r.username}</span></> : null}</>],
      ['Latest', (r) => <a href={`/admin/telegram/chat/${encodeURIComponent(r.chat_id)}`} className="small">{r.last_dir === 'out' ? 'Us: ' : ''}{String(r.last_body || '—').slice(0, 120)}</a>],
      ['Messages', (r) => r.n_in],
      ['Status', (r) => r.opted_out ? 'Sent /stop' : TG_STATUS[r.chat_status] || 'Adaeze handled it'],
    ]} empty={f === 'all' ? 'Nobody has messaged the bot yet.' : 'Nobody is waiting for a person.'} />
  </Box>;
}
get('/admin/telegram/chat/:chatId', 'admin:support', (c) => {
  const chatId = String(c.params.chatId);
  const tg = q.get<any>('SELECT * FROM tg_chats WHERE chat_id=?', chatId);
  if (!tg) throw new HttpError(404, 'Not found');
  const ch = q.get<any>("SELECT * FROM chats WHERE source='telegram' AND external_id=?", chatId);
  const msgs = q.all<any>('SELECT * FROM tg_messages WHERE chat_id=? ORDER BY id DESC LIMIT 200', chatId).reverse();
  const who = tg.name || (tg.username ? `@${tg.username}` : 'Telegram user');
  const isTeam = (m: any) => m.direction === 'out' && /\(ComboTrader team\):\n/.test(String(m.body || ''));
  page(c, `Telegram: ${who}`, <>
    <p><a href="/admin/telegram#conversations">← Telegram conversations</a></p>
    <Kpis items={[
      ['Who', tg.user_id ? <a href={`/admin/champions/${tg.user_id}`}>{who}</a> : who, tg.username ? `@${tg.username}` : (tg.user_id ? 'linked Champion' : 'no ComboTrader account linked')],
      ['Status', tg.opted_out ? 'Sent /stop' : TG_STATUS[ch?.status] || 'Adaeze handled it', ch?.status === 'with_person' ? 'Adaeze is quiet while you reply' : ''],
      ['Came from', tg.start_code || 'opened the bot directly'],
      ['First contact', <D v={tg.created_at} time />],
    ]} />
    <Box title="Conversation"><ol className="chat-log">{msgs.map((m) => <li key={m.id} className={m.direction === 'in' ? 'chat-visitor' : isTeam(m) ? 'chat-person' : 'chat-assistant'}>
      <b>{m.direction === 'in' ? who : isTeam(m) ? 'ComboTrader team' : 'Adaeze (AI)'}</b> <span className="small muted"><D v={m.created_at} time /></span><p>{m.body}</p></li>)}</ol></Box>
    {tg.opted_out ? <p className="muted">This person sent /stop. Telegram’s rules and ours mean we don’t message them again unless they write first.</p> :
      <Box title="Reply on Telegram">
        <form method="post" action={`/admin/telegram/chat/${encodeURIComponent(chatId)}/reply`} className="stack"><Csrf />
          <textarea name="reply" rows={5} required aria-label="Reply" placeholder="Your reply. It is sent from the ComboTrader bot, signed with your first name." />
          <div className="btn-row"><button className="btn btn-primary btn-sm">Send on Telegram</button></div>
        </form>
        <p className="small muted">Never ask for passwords, PINs or one-time codes. For account questions, ask them to send <code>/link their@email</code> so you can see their account.</p>
      </Box>}
    <div className="btn-row">{ch && ch.status !== 'closed' ? <Act action={`/admin/telegram/chat/${encodeURIComponent(chatId)}/done`} label="Mark as done (Adaeze answers again)" /> : null}</div>
  </>);
});
post('/admin/telegram/chat/:chatId/reply', 'admin:support', async (c) => {
  const chatId = String(c.params.chatId), back = `/admin/telegram/chat/${encodeURIComponent(chatId)}`;
  try { await replyOnTelegram(chatId, c.str('reply', 3500), c.user!); c.redirect(back, ['ok', 'Sent on Telegram.']); }
  catch (e: any) { c.redirect(back, ['error', e.message]); }
});
post('/admin/telegram/chat/:chatId/done', 'admin:support', (c) => {
  q.run("UPDATE chats SET status='closed', updated_at=? WHERE source='telegram' AND external_id=?", now(), String(c.params.chatId));
  c.redirect('/admin/telegram#conversations', ['ok', 'Marked as done. Adaeze will answer this person again.']);
});
get('/admin/telegram', 'admin:content', (c) => {
  const st = telegramStats(), ads = telegramAds(), bot = botLink(), ch = channelUrl();
  page(c, 'Telegram', <>
    <p className="muted">How ComboTrader grows on Telegram, within Telegram’s rules: a bot can only reply to people who message it first, so nobody is contacted uninvited and we never post in other people’s groups.</p>
    <TgInbox c={c} />
    <div className="grid-2 top">
      <Box title="1. The bot: the front door">
        <p>{tgLive() ? (bot ? <>Connected: <a href={bot} target="_blank" rel="noopener">{bot.replace('https://', '')}</a>.</> : 'Token set; connecting…') : <b>No TELEGRAM_BOT_TOKEN on the server.</b>} Anyone who opens it can ask Adaeze questions, see open lots and ask for a person (see <a href="#conversations">Conversations</a> above). Champions send <code>/link their@email</code> to see their wallet, trades and payout dates.</p>
        <p className="small muted">Every channel post ends with a link to the bot. {st.people} people have opened it ({st.week} this week); {st.linked} Champions have linked their account.</p>
        {c.can('super') ? <Act action="/admin/telegram/connect" label="Connect / refresh the bot" /> : null}
      </Box>
      <Box title="2. Telegram communities (Ibrahim)">
        <p>Ibrahim, the Prospector, now also looks for Nigerian Telegram channels and groups about farming, cooperatives, savings and diaspora investing, and drafts partnership emails to their admins (a mention, a co-hosted Q&amp;A, a post by the admin). Each email waits for your approval in <a href="/admin/prospects">Prospects</a>.</p>
      </Box>
      <Box title="3. Champions share">
        <p>Champions can share their invite and Harvest Cards on Telegram, and invite friends through the bot with their own link (<code>t.me/…?start=r_CODE</code>): the bot greets them and keeps the referral. Your channel {ch ? <a href={ch} target="_blank" rel="noopener">{ch.replace('https://', '')}</a> : ''} is in the website footer.</p>
      </Box>
      <Box title="Where people come from">
        {st.sources.length ? <Table rows={st.sources} cols={[['Came from', (r) => r.code === 'direct' ? 'Opened the bot directly' : r.code === 'channel' ? 'Channel posts' : String(r.code).startsWith('r_') ? `Champion invite (${String(r.code).slice(2)})` : String(r.code).startsWith('ad_') ? `Ad #${String(r.code).slice(3)}` : r.code], ['People', (r) => r.n]]} /> : <p className="muted">Nobody yet.</p>}
      </Box>
    </div>
    <Box title="4. Telegram Ads">
      <p className="small muted">Telegram Ads are bought and placed by a person at <a href="https://ads.telegram.org" target="_blank" rel="noopener">ads.telegram.org</a> (Telegram has no API for them). Temi drafts the texts here (160 characters at most, checked against the playbook); each has its own bot link so you can see how many people and sign-ups each ad brings.</p>
      <div className="btn-row"><Act action="/admin/telegram/ads" label="Draft ad texts" /></div>
      {ads.length ? <Table rows={ads} cols={[['Ad text', (a) => <span className="small">{a.text}</span>], ['Link to use', (a) => bot ? <code className="small">{botLink(a.code)}</code> : <span className="muted">connect the bot</span>], ['People', (a) => a.starts], ['Sign-ups', (a) => a.signups], ['', (a) => <Act action={`/admin/telegram/ads/${a.id}/delete`} label="Remove" />]]} /> : <p className="muted">No ad texts yet.</p>}
    </Box>
  </>);
});
post('/admin/telegram/connect', 'admin:super', async (c) => { try { c.redirect('/admin/telegram', ['ok', `Telegram bot: ${await setupTelegramBot()}.`]); } catch (e: any) { c.redirect('/admin/telegram', ['error', e.message]); } });
post('/admin/telegram/ads', 'admin:content', async (c) => { const n = await draftTelegramAds(c.user!.id); c.redirect('/admin/telegram', ['ok', `${n} ad text${n === 1 ? '' : 's'} drafted.`]); });
post('/admin/telegram/ads/:id/delete', 'admin:content', (c) => { q.run("UPDATE tg_ads SET status='deleted' WHERE id=?", Number(c.params.id)); c.redirect('/admin/telegram', ['ok', 'Removed.']); });

// ---------- Chat with Adaeze ----------
get('/admin/chief/chat', 'admin:any', (c) => {
  const msgs = chatHistory(c.user!.id, 60);
  const allowed = agentsFor(rolesOf(c.user!.admin_roles));
  const ins = q.all<any>('SELECT i.*, u.first_name FROM agent_instructions i LEFT JOIN users u ON u.id=i.created_by WHERE i.active=1 AND (i.until IS NULL OR i.until>?) ORDER BY i.id DESC', now());
  page(c, 'Chat with Adaeze', <>
    <p className="muted">Ask Adaeze anything about the business, or give an instruction or suggestion: she answers from the live numbers, runs one-off tasks on the right agent, and passes standing instructions on (for example “Temi, no soybean posts this week” or “Chidi, keep subject lines under 6 words”). You can direct: {allowed.map(agentLabel).join(', ')}. Agents follow written instructions in AI mode; the rules on money, promises and consent always come first. <a href="/admin/chief">Back to the brief</a></p>
    <Box title="Conversation">
      <div className="chat-thread" style={{ display: 'flex', flexDirection: 'column-reverse', gap: 10, maxHeight: 560, overflowY: 'auto' }} id="thread">
        {msgs.length ? [...msgs].reverse().map((m) => <div key={m.id} style={{ alignSelf: m.role === 'admin' ? 'flex-end' : 'flex-start', maxWidth: '78%', background: m.role === 'admin' ? 'var(--green, #1F4D2B)' : 'var(--paper-2, #F3EEE2)', color: m.role === 'admin' ? '#fff' : 'inherit', borderRadius: 12, padding: '8px 12px' }}>
          <div className="small" style={{ opacity: 0.7 }}>{m.role === 'admin' ? 'You' : 'Adaeze'} · {new Date(Date.parse(m.created_at) + 3600e3).toISOString().slice(5, 16).replace('T', ' ')}</div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>
          {m.actions ? <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>{(JSON.parse(m.actions) as string[]).map((a, i) => <li key={i}>{a}</li>)}</ul> : null}
        </div>) : <p className="muted">No messages yet. Try “How are the open lots doing?” or “Tell Temi to focus on the sesame lot until it closes.”</p>}
      </div>
      <form method="post" action="/admin/chief/chat" className="stack" style={{ marginTop: 12 }}><Csrf />
        <textarea name="message" rows={3} required placeholder="Ask a question or give Adaeze an instruction…" aria-label="Message" />
        <div className="btn-row"><button className="btn btn-primary">Send</button></div>
      </form>
    </Box>
    <Box title={`Standing instructions to agents (${ins.length})`}>
      {ins.length ? <ul className="list">{ins.map((i) => <li key={i.id}><span><b>{agentLabel(i.agent)}</b>: {i.text}<br /><span className="small muted">#{i.id} · from {i.first_name || 'an admin'}{i.via === 'chief chat' ? ' via Adaeze' : ''} · {String(i.created_at).slice(0, 10)}{i.until ? ` · until ${String(i.until).slice(0, 10)}` : ''}</span></span>
        {allowed.includes(i.agent) ? <Act action={`/admin/chief/instructions/${i.id}/end`} label="End" /> : null}</li>)}</ul> : <p className="muted">None. Instructions you give Adaeze for an agent appear here, and each agent reads its own with every task.</p>}
    </Box>
  </>);
});
post('/admin/chief/chat', 'admin:any', async (c) => { await chatWithChief(c.user!, c.str('message', 2000)); c.redirect('/admin/chief/chat#thread'); });
post('/admin/chief/instructions/:id/end', 'admin:any', (c) => {
  const row = q.get<any>('SELECT * FROM agent_instructions WHERE id=?', Number(c.params.id));
  if (row && agentsFor(rolesOf(c.user!.admin_roles)).includes(row.agent)) { endInstruction(row.id); audit(c.user!.id, 'instruction.end', String(row.id)); }
  c.redirect('/admin/chief/chat', ['ok', 'Instruction ended.']);
});
post('/admin/chief/decide/:id', 'admin:any', (c) => { const a = c.str('action', 12) === 'done' ? 'done' : 'dismissed'; c.redirect('/admin/chief#decisions', ['ok', chiefDecide(Number(c.params.id), c.user!.id, rolesOf(c.user!.admin_roles), a, c.str('note', 500))]); });
post('/admin/agents/provider', 'admin:super', (c) => {
  const p = c.str('provider', 20) === 'openai' ? 'openai' : 'anthropic';
  if (!providerReady(p)) return c.redirect('/admin/agents', ['error', `Add the ${p === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'} on the server first.`]);
  setSetting('ai_provider', p); audit(c.user!.id, 'ai.provider', p);
  c.redirect('/admin/agents', ['ok', `Agents now use ${providerName(p)}.`]);
});
post('/admin/agents/fallback', 'admin:super', (c) => { setSetting('ai_fallback', c.str('on', 1) === '1'); audit(c.user!.id, 'ai.fallback', c.str('on', 1)); c.redirect('/admin/agents', ['ok', 'Saved.']); });
post('/admin/agents/credit', 'admin:super', (c) => {
  const v = Math.max(0, Number(c.str('usd', 20)) || 0);
  setSetting('ai_credit_usd', v); setSetting('ai_credit_at', now()); audit(c.user!.id, 'ai.credit_recorded', undefined, { usd: v });
  c.redirect('/admin/agents', ['ok', `Recorded $${v.toFixed(2)} of Claude credit.`]);
});
post('/admin/marketing/intro-series', 'admin:content', async (c) => { c.redirect('/admin/marketing', ['ok', await postIntroSeries(2, c.user!.id)]); });
post('/admin/chief/run', 'admin:any', async (c) => { const r = await runChief('manual'); c.redirect('/admin/chief', ['ok', r === 'off' ? 'The Chief of Staff is switched off in Settings → Agents.' : `Done: ${r}.`]); });
post('/admin/chief/assign', 'admin:super', (c) => { setSetting('chief_assign', c.str('on', 1) === '1'); audit(c.user!.id, 'chief.assign', undefined, c.str('on', 1)); c.redirect('/admin/chief', ['ok', 'Saved.']); });
post('/admin/chief/approve-safe', 'admin:any', (c) => { const n = chiefApproveSafe(c.user!.id); c.redirect('/admin/chief#triage', ['ok', `${n} approved.`]); });
post('/admin/chief/task', 'admin:any', async (c) => {
  const kind = c.str('kind', 40) as TaskKind;
  if (!(kind in TASK_KINDS)) return c.redirect('/admin/chief', ['error', 'Unknown task.']);
  const lot = c.str('lot_code', 30).toUpperCase(), v = c.str('value', 60);
  const detail: Record<string, unknown> = {};
  if (kind === 'social.promote_lot' || kind === 'email.lot_push') { if (!lot) return c.redirect('/admin/chief', ['error', 'Give the lot code.']); detail.lot_code = lot; detail.pct_before = chiefLotPct(lot); }
  if (kind === 'social.pause_promotion') detail.days = Math.min(30, Math.max(1, Number(v) || 7));
  if (kind === 'social.boost_topic') { if (!v) return c.redirect('/admin/chief', ['error', 'Give the topic.']); detail.topic = v; }
  const r = await assignTask({ kind, detail, reason: 'Asked by an admin' }, c.user!.id);
  c.redirect('/admin/chief', [r.ok ? 'ok' : 'error', r.message]);
});
