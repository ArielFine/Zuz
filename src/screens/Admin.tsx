import { ago, Currency, inviteUrl, Method, other, Profile } from '../lib'
import { supabase } from '../lib'
import { Arrow, ErrorNote, Initial, Money, rpc, ShareButton, Unverified, useAction, useLive, useToast } from '../ui'

interface Report { id: string; details: string; created_at: string; reporter_name: string; requester_name: string
  taker_name: string; want: Currency; requester_gets: number; taker_gets: number; usd_method: Method; ils_method: Method
  swap_status: string; steps_done: number; steps_total: number }
type Person = Profile & { created_at: string }
interface EmailHealth { stuck: number; oldest: string | null; setup_missing: boolean; failed: number; last_error: string | null }

async function load() {
  const [c, people, nudges, reports] = await Promise.all([
    supabase.from('communities').select('name, invite_code').single(),
    supabase.from('profiles').select('id, display_name, area, role, created_at').order('created_at', { ascending: false }),
    supabase.from('nudges').select('user_id, created_at').order('created_at', { ascending: false }).limit(200),
    rpc<Report[]>('list_reports'),
  ])
  // Before migration 0008 runs there is no email_health(); the tab works without it.
  const health = await rpc<EmailHealth[]>('email_health').then(h => h[0] ?? null, () => null)
  for (const r of [c, people, nudges]) if (r.error) throw r.error
  const lastNudge: Record<string, string> = {}
  for (const n of nudges.data || []) lastNudge[n.user_id] ??= n.created_at
  return { c: c.data!, people: people.data as Person[], lastNudge, reports, health }
}

export default function Admin({ me }: { me: Profile }) {
  const { data, error, reload } = useLive(load, ['swaps', 'profiles', 'nudges'])
  const act = useAction()
  const toast = useToast()
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const link = inviteUrl(data.c.invite_code)
  const role = (id: string, r: string, msg: string) => act.run(async () => { await rpc('set_member_role', { p_user: id, p_role: r }); toast(msg); await reload() })
  const resolve = (id: string, o: string) => act.run(async () => { await rpc('resolve_report', { p_report: id, p_outcome: o }); toast('Report closed'); await reload() })
  // Most recent nudge first, then newest joiner.
  const pending = data.people.filter(p => p.role === 'pending')
    .sort((a, b) => (data.lastNudge[b.id] || '').localeCompare(data.lastNudge[a.id] || '') || b.created_at.localeCompare(a.created_at))
  const members = data.people.filter(p => p.role === 'member' || p.role === 'admin')

  return (<>
    <ErrorNote error={act.error} />
    <EmailNote h={data.health} />
    <section>
      <h2>Waiting for approval{pending.length ? ` · ${pending.length}` : ''}</h2>
      {pending.map(p => <div key={p.id} className="waiting">
        <div className="line" style={{ padding: 0 }}>
          <Initial name={p.display_name} />
          <div><b>{p.display_name}</b><Unverified />
            <div className="small">{p.area || 'No area given'} · joined {ago(p.created_at)}</div>
            {data.lastNudge[p.id] && <div className="small" style={{ color: 'var(--ink)' }}>Nudged you {ago(data.lastNudge[p.id])}</div>}</div>
          <span />
        </div>
        <div className="acts">
          <button className="btn" disabled={act.busy} onClick={() => role(p.id, 'member', `${p.display_name} approved`)}>Approve</button>
          <button className="btn2" disabled={act.busy} onClick={() => role(p.id, 'banned', `${p.display_name} removed`)}>Remove</button>
        </div>
      </div>)}
      {!pending.length && <p className="mute">No one is waiting. New members can look around straight away, but can't swap until you approve them. Approve only people someone in the group knows.</p>}
    </section>
    <section>
      <h2>Invite people to {data.c.name}</h2>
      <div className="code">{data.c.invite_code}</div>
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
      <ul className="rows">{members.map(p => <li key={p.id} className="line">
        <Initial name={p.display_name} />
        <div><b>{p.display_name}</b><div className="small">{p.role === 'admin' ? 'Admin' : p.area}</div></div>
        {p.id !== me.id ? <span>
          {p.role !== 'admin' && <button className="link quiet" onClick={() => role(p.id, 'admin', `${p.display_name} is now an admin`)}>Make admin</button>}
          <button className="link quiet" onClick={() => role(p.id, 'banned', `${p.display_name} removed`)}>Remove</button></span> : <span />}
      </li>)}</ul>
    </section>
  </>)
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
