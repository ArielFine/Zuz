import { useEffect, useState } from 'react'
import { ago, Currency, FEEDBACK_KINDS, inviteUrl, Method, other, Profile, REPORT_REASONS, ReportReason } from '../lib'
import { supabase } from '../lib'
import { Arrow, ErrorNote, Initial, Money, rpc, ShareButton, Switch, Unverified, useAction, useHere, useLive, useToast } from '../ui'
import Stats from './Stats'

interface Report { id: string; details: string; created_at: string; reporter_name: string; requester_name: string
  taker_name: string; want: Currency; requester_gets: number; taker_gets: number; usd_method: Method; ils_method: Method
  swap_status: string; steps_done: number; steps_total: number }
interface Person { user_id: string; role: Profile['role']; via: string; joined_at: string; profiles: { display_name: string; area: string | null } | null }
interface EmailHealth { stuck: number; oldest: string | null; setup_missing: boolean; failed: number; last_error: string | null }
interface Community { name: string; description: string | null; listed: boolean }

async function load(c: string) {
  const [com, people, nudges, reports, code] = await Promise.all([
    supabase.from('communities').select('name, description, listed').eq('id', c).single(),
    supabase.from('community_members').select('user_id, role, via, joined_at, profiles(display_name, area)')
      .eq('community_id', c).order('joined_at', { ascending: false }),
    supabase.from('nudges').select('user_id, created_at').eq('community_id', c).order('created_at', { ascending: false }).limit(200),
    rpc<Report[]>('list_reports', { p_community: c }),
    rpc<string>('invite_code', { p_community: c }),
  ])
  for (const r of [com, people, nudges]) if (r.error) throw r.error
  const lastNudge: Record<string, string> = {}
  for (const n of nudges.data || []) lastNudge[n.user_id] ??= n.created_at
  const health = await rpc<EmailHealth[]>('email_health', { p_community: c }).then(h => h[0] ?? null, () => null)
  return { c: com.data as Community, code, people: people.data as unknown as Person[], lastNudge, reports, health }
}

export default function Admin({ me }: { me: Profile }) {
  const here = useHere()
  const isAdmin = me.role === 'admin'
  return (<>
    {isAdmin && <Running me={me} />}
    {!isAdmin && here.isOwner && <p className="mute">You're not an admin of {here.name}. As an app owner you see all feedback and stats.</p>}
    <FeedbackList community={me.community_id} isOwner={here.isOwner} isAdmin={isAdmin} />
    <Stats community={isAdmin ? me.community_id : null} isOwner={here.isOwner} />
  </>)
}

/** Approvals, community settings, invite, reported swaps and members: admins of this community. */
function Running({ me }: { me: Profile }) {
  const { data, error, reload } = useLive(() => load(me.community_id), ['swaps', 'community_members', 'nudges'], [me.community_id])
  const act = useAction()
  const toast = useToast()
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const link = inviteUrl(data.code)
  const name = (p: Person) => p.profiles?.display_name || '…'
  const role = (id: string, r: string, msg: string) => act.run(async () => {
    await rpc('set_member_role', { p_community: me.community_id, p_user: id, p_role: r }); toast(msg); await reload() })
  const resolve = (id: string, o: string) => act.run(async () => { await rpc('resolve_report', { p_report: id, p_outcome: o }); toast('Report closed'); await reload() })
  // Most recent nudge first, then newest joiner.
  const pending = data.people.filter(p => p.role === 'pending')
    .sort((a, b) => (data.lastNudge[b.user_id] || '').localeCompare(data.lastNudge[a.user_id] || '') || b.joined_at.localeCompare(a.joined_at))
  const members = data.people.filter(p => p.role === 'member' || p.role === 'admin')
  const banned = data.people.filter(p => p.role === 'banned')

  return (<>
    <ErrorNote error={act.error} />
    <EmailNote h={data.health} />
    <section>
      <h2>Waiting for approval{pending.length ? ` · ${pending.length}` : ''}</h2>
      {pending.map(p => <div key={p.user_id} className="waiting">
        <div className="line" style={{ padding: 0 }}>
          <Initial name={name(p)} />
          <div><b>{name(p)}</b><Unverified />
            <div className="small">{p.profiles?.area || 'No area given'} · {p.via === 'browse' ? 'asked from Browse' : 'invite link'} · joined {ago(p.joined_at)}</div>
            {data.lastNudge[p.user_id] && <div className="small" style={{ color: 'var(--ink)' }}>Nudged you {ago(data.lastNudge[p.user_id])}</div>}</div>
          <span />
        </div>
        <div className="acts">
          <button className="btn" disabled={act.busy} onClick={() => role(p.user_id, 'member', `${name(p)} approved`)}>Approve</button>
          <button className="btn2" disabled={act.busy} onClick={() => role(p.user_id, 'banned', `${name(p)} removed`)}>Remove</button>
        </div>
      </div>)}
      {!pending.length && <p className="mute">No one is waiting. People who join with your invite link can look around straight away, but can't swap until you approve them. People who ask from Browse see nothing until you approve them. Approve only people someone in the group knows.</p>}
    </section>
    <Settings c={data.c} id={me.community_id} onSaved={reload} />
    <section>
      <h2>Invite people to {data.c.name}</h2>
      <div className="code">{data.code}</div>
      <p className="mute" style={{ overflowWrap: 'anywhere' }}>{link}</p>
      <div className="acts">
        <ShareButton className="btn share" label="Share invite" />
        <button className="btn2" onClick={() => navigator.clipboard.writeText(link).then(() => toast('Link copied'), () => toast('Copy failed'))}>Copy link</button>
      </div>
    </section>
    <section>
      <h2>Reported swaps</h2>
      <ul className="rows">{data.reports.map(r => <li key={r.id} style={{ paddingBlock: 14 }}>
        <b>{r.requester_name} and {r.taker_name}</b>
        <div className="flow" style={{ margin: 0 }}><Money amount={r.requester_gets} cur={r.want} /><Arrow /><Money amount={r.taker_gets} cur={other(r.want)} />
          <span className="small">$ by {r.usd_method}, ₪ by {r.ils_method} · {r.steps_done} of {r.steps_total} steps done</span></div>
        <p style={{ marginBlock: 8 }}>"{r.details}" <span className="small">{r.reporter_name}, {new Date(r.created_at).toLocaleString()}</span></p>
        <div className="acts" style={{ marginBlockStart: 0 }}>
          <button className="btn2" onClick={() => resolve(r.id, 'active')}>Resume swap</button>
          <button className="btn2" onClick={() => resolve(r.id, 'done')}>Mark finished</button>
          <button className="btn2" onClick={() => resolve(r.id, 'cancelled')}>Close as cancelled</button>
        </div>
      </li>)}</ul>
      {!data.reports.length && <p className="mute">No open reports.</p>}
    </section>
    <section>
      <h2>Members · {members.length}</h2>
      <ul className="rows">{members.map(p => <li key={p.user_id} className="line">
        <Initial name={name(p)} />
        <div><b>{name(p)}</b><div className="small">{p.role === 'admin' ? 'Admin' : p.profiles?.area}</div></div>
        {p.user_id !== me.id ? <span>
          {p.role !== 'admin' && <button className="link quiet" onClick={() => role(p.user_id, 'admin', `${name(p)} is now an admin`)}>Make admin</button>}
          <button className="link quiet" onClick={() => role(p.user_id, 'banned', `${name(p)} removed`)}>Remove</button></span> : <span />}
      </li>)}</ul>
      {banned.length > 0 && <>
        <h3>Removed</h3>
        <ul className="rows">{banned.map(p => <li key={p.user_id} className="line two">
          <div><b>{name(p)}</b></div>
          <button className="link quiet" onClick={() => role(p.user_id, 'member', `${name(p)} is back`)}>Let back in</button>
        </li>)}</ul></>}
    </section>
  </>)
}

function Settings({ c, id, onSaved }: { c: Community; id: string; onSaved: () => void }) {
  const [name, setName] = useState(c.name)
  const [desc, setDesc] = useState(c.description || '')
  const [listed, setListed] = useState(c.listed)
  useEffect(() => { setName(c.name); setDesc(c.description || ''); setListed(c.listed) }, [c])
  const { busy, error, run } = useAction()
  const toast = useToast()
  const save = (l = listed) => run(async () => {
    await rpc('update_community', { p_community: id, p_name: name, p_description: desc, p_listed: l }); toast('Saved'); onSaved() })
  return (
    <section>
      <h2>Community</h2>
      <label htmlFor="cs-name">Name</label>
      <input id="cs-name" value={name} onChange={e => setName(e.target.value)} maxLength={60} />
      <label htmlFor="cs-desc">Short description</label>
      <textarea id="cs-desc" rows={2} maxLength={200} value={desc} onChange={e => setDesc(e.target.value)}
        placeholder="Who it's for, e.g. Families in Baka and Katamon" />
      <Switch id="cs-listed" label={listed ? 'Listed' : 'Unlisted'} on={listed} disabled={busy}
        hint={listed ? 'Shown in Browse: anyone signed in can ask to join. They see nothing until you approve them.'
                     : 'Only people with your invite link can join.'}
        onChange={on => { setListed(on); save(on) }} />
      <ErrorNote error={error} />
      <div className="acts end"><button className="btn2" disabled={busy || (name === c.name && desc === (c.description || ''))} onClick={() => save()}>Save</button></div>
    </section>
  )
}

interface Fb { id: string; kind: string; created_at: string; from_name: string | null; community: string | null; about_name: string | null
  reason: ReportReason | null; rating: 'up' | 'down' | null; answers: Record<string, string | number> | null; body: string | null; screenshot_path: string | null }
const KIND_LABEL: Record<string, string> = { ...FEEDBACK_KINDS, report: 'Report about a person', swap: 'After a swap', survey: 'Survey' }

/** Admins see reports about people in their community; app owners see all feedback. Newest first. */
function FeedbackList({ community, isOwner, isAdmin }: { community: string; isOwner: boolean; isAdmin: boolean }) {
  const [kind, setKind] = useState<string>('')
  const [all, setAll] = useState(isOwner)
  const p_community = isOwner && all ? null : community
  const { data, error } = useLive(() => rpc<Fb[]>('list_feedback', { p_kind: kind || null, p_community }), [], [kind, p_community])
  const kinds = isOwner ? ['', 'report', 'broke', 'idea', 'looks', 'swap', 'survey'] : []
  const open = async (path: string) => {
    const { data: s, error: e } = await supabase.storage.from('feedback').createSignedUrl(path, 120)
    if (!e && s) window.open(s.signedUrl, '_blank', 'noopener')
  }
  if (!isOwner && !isAdmin) return null
  return (
    <section>
      <h2>{isOwner ? 'Feedback' : 'Reports about people'}</h2>
      {!isOwner && <p className="mute">When someone reports a member of this community. The person reported doesn't see it.</p>}
      {isOwner && <>
        <div className="seg" role="group" aria-label="Which communities" style={{ marginBlockEnd: 10 }}>
          <button aria-pressed={all} onClick={() => setAll(true)}>All communities</button>
          {isAdmin && <button aria-pressed={!all} onClick={() => setAll(false)}>This community</button>}
        </div>
        <div className="chips" role="group" aria-label="Filter by type">{kinds.map(k =>
          <button key={k || 'all'} aria-pressed={kind === k} onClick={() => setKind(k)}>{k ? KIND_LABEL[k] : 'All'}</button>)}</div>
      </>}
      <ErrorNote error={error} />
      <ul className="rows feedback">{(data || []).map(f => <li key={f.id}>
        <div className="small"><b className="kind">{KIND_LABEL[f.kind]}</b> · {ago(f.created_at)}{f.community ? ` · ${f.community}` : ''}</div>
        {f.kind === 'report' && <p style={{ margin: '4px 0' }}><b>{f.about_name}</b>: {f.reason ? REPORT_REASONS[f.reason] : ''}</p>}
        {f.kind === 'swap' && <p style={{ margin: '4px 0', fontSize: 20 }}>{f.rating === 'up' ? '👍' : f.rating === 'down' ? '👎' : 'Dismissed'}</p>}
        {f.kind === 'survey' && f.answers && <p style={{ margin: '4px 0' }}>
          Ease {f.answers.ease ?? '–'}/5 · Trust {f.answers.trust ?? '–'}/5 · Looks {f.answers.looks ?? '–'}/5 · Recommend: {f.answers.recommend ?? '–'}
          {f.answers.missing && <><br />Missing: "{f.answers.missing}"</>}</p>}
        {f.body && <p style={{ margin: '4px 0' }}>"{f.body}"</p>}
        <div className="small">From {f.from_name || 'anonymous'}{f.screenshot_path && <> · <button className="link" onClick={() => open(f.screenshot_path!)}>Screenshot</button></>}</div>
      </li>)}</ul>
      {data && !data.length && <p className="mute">Nothing yet.</p>}
    </section>
  )
}

/** Shown only when emails are stuck or failing, with what to check in Supabase. */
function EmailNote({ h }: { h: EmailHealth | null }) {
  if (!h || (!h.stuck && !h.failed)) return null
  return <div className="notice warn" role="status">
    <div>
      {h.stuck > 0 && <p><b>Emails aren't going out.</b> {h.stuck === 1 ? '1 email is' : `${h.stuck} emails are`} waiting to be sent;
        the oldest was queued {ago(h.oldest!)}. {h.setup_missing
          ? <>The database doesn't know where the send-emails function is: set the <code>zuz_functions_url</code> Vault secret (README, Emails, step 4).</>
          : <>Check that the send-emails function is deployed and its secrets are set (README, Emails).</>}</p>}
      {h.failed > 0 && <p style={{ marginBlockStart: h.stuck ? 8 : 0 }}><b>{h.failed === 1 ? '1 email' : `${h.failed} emails`} failed in the last day.</b>
        {h.last_error && <> Last error: <span className="small">{h.last_error}</span></>}</p>}
    </div>
  </div>
}
