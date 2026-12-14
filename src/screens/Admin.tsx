import { Currency, fmt, Method, other, Profile, supabase } from '../lib'
import { Avatar, ErrorNote, rpc, useAction, useLive, useToast } from '../ui'

interface Report { id: string; details: string; created_at: string; reporter_name: string; requester_name: string
  taker_name: string; want: Currency; requester_gets: number; taker_gets: number; usd_method: Method; ils_method: Method
  swap_status: string; steps_done: number; steps_total: number }

async function load() {
  const [c, people, reports] = await Promise.all([
    supabase.from('communities').select('name, invite_code').single(),
    supabase.from('profiles').select('id, display_name, area, role, created_at').order('created_at', { ascending: false }),
    rpc<Report[]>('list_reports'),
  ])
  if (c.error) throw c.error
  if (people.error) throw people.error
  return { c: c.data, people: people.data as (Profile & { created_at: string })[], reports }
}

export default function Admin({ me }: { me: Profile }) {
  const { data, error, reload } = useLive(load, ['swaps'])
  const act = useAction()
  const toast = useToast()
  if (!data) return error ? <ErrorNote error={error} /> : <div className="card empty">Loading…</div>
  const link = `${location.origin}/?invite=${data.c.invite_code}`
  const wa = `https://wa.me/?text=${encodeURIComponent(`Join our dollar/shekel swap board: ${link}`)}`
  const role = (id: string, r: string, msg: string) => act.run(async () => { await rpc('set_member_role', { p_user: id, p_role: r }); toast(msg); await reload() })
  const resolve = (id: string, o: string) => act.run(async () => { await rpc('resolve_report', { p_report: id, p_outcome: o }); toast('Report closed'); await reload() })
  const pending = data.people.filter(p => p.role === 'pending')
  const members = data.people.filter(p => p.role === 'member' || p.role === 'admin')

  return (
    <div className="grid">
      <div>
        <ErrorNote error={act.error} />
        <section>
          <h2>Waiting to join ({pending.length})</h2>
          <div className="card">
            {pending.map(p => <div className="tier line3" key={p.id}>
              <Avatar id={p.id} name={p.display_name} />
              <div><b>{p.display_name}</b><div className="mute">{p.area || 'No area given'} · asked {new Date(p.created_at).toLocaleDateString()}</div></div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="p" onClick={() => role(p.id, 'member', `${p.display_name} approved`)}>Approve</button>
                <button className="g" onClick={() => role(p.id, 'banned', 'Declined')}>Decline</button></div>
            </div>)}
            {!pending.length && <p className="mute" style={{ margin: 0 }}>No one is waiting. Approve only people someone in the group can vouch for.</p>}
          </div>
        </section>
        <section>
          <h2>Reported swaps</h2>
          <div className="list">
            {data.reports.map(r => <div className="card" key={r.id}>
              <b>{r.requester_name} ⇄ {r.taker_name}</b>
              <div className="mute">{fmt(r.requester_gets, r.want)} for {fmt(r.taker_gets, other(r.want))} ($ by {r.usd_method}, ₪ by {r.ils_method}) · {r.steps_done} of {r.steps_total} steps done</div>
              <p>"{r.details}" <span className="mute">— {r.reporter_name}, {new Date(r.created_at).toLocaleString()}</span></p>
              <div className="dlgacts" style={{ justifyContent: 'flex-start' }}>
                <button className="s" onClick={() => resolve(r.id, 'active')}>Resume swap</button>
                <button className="s" onClick={() => resolve(r.id, 'done')}>Mark finished</button>
                <button className="s" onClick={() => resolve(r.id, 'cancelled')}>Close as cancelled</button>
              </div>
            </div>)}
            {!data.reports.length && <div className="card empty">No open reports.</div>}
          </div>
        </section>
      </div>
      <aside>
        <div className="card">
          <h2>Invite people</h2>
          <p className="mute" style={{ marginTop: 0 }}>{data.c.name}</p>
          <div className="code">{data.c.invite_code}</div>
          <p className="mute" style={{ overflowWrap: 'anywhere' }}>{link}</p>
          <div className="dlgacts" style={{ justifyContent: 'flex-start' }}>
            <a className="p" href={wa} target="_blank" rel="noreferrer" style={{ display: 'inline-grid', placeItems: 'center', minHeight: 44, padding: '0 16px', borderRadius: 12, textDecoration: 'none', fontWeight: 500 }}>Share on WhatsApp</a>
            <button className="s" onClick={() => navigator.clipboard.writeText(link).then(() => toast('Link copied'), () => toast('Copy failed'))}>Copy link</button>
          </div>
        </div>
        <div className="card">
          <h2>Members ({members.length})</h2>
          {members.map(p => <div className="tier line3" key={p.id}>
            <Avatar id={p.id} name={p.display_name} />
            <div><b>{p.display_name}</b><div className="mute">{p.role === 'admin' ? 'Admin' : p.area}</div></div>
            {p.id !== me.id && <div>
              {p.role !== 'admin' && <button className="g" onClick={() => role(p.id, 'admin', `${p.display_name} is now an admin`)}>Make admin</button>}
              <button className="g" onClick={() => role(p.id, 'banned', `${p.display_name} removed`)}>Remove</button></div>}
          </div>)}
        </div>
      </aside>
    </div>
  )
}
