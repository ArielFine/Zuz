import { Currency, Method, other, Profile } from '../lib'
import { supabase } from '../lib'
import { Arrow, ErrorNote, Initial, Money, rpc, useAction, useLive, useToast } from '../ui'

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
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const link = `${location.origin}/?invite=${data.c.invite_code}`
  const wa = `https://wa.me/?text=${encodeURIComponent(`Join ${data.c.name} on Zuz to swap dollars and shekels with people you know: ${link}`)}`
  const role = (id: string, r: string, msg: string) => act.run(async () => { await rpc('set_member_role', { p_user: id, p_role: r }); toast(msg); await reload() })
  const resolve = (id: string, o: string) => act.run(async () => { await rpc('resolve_report', { p_report: id, p_outcome: o }); toast('Report closed'); await reload() })
  const pending = data.people.filter(p => p.role === 'pending')
  const members = data.people.filter(p => p.role === 'member' || p.role === 'admin')

  return (<>
    <ErrorNote error={act.error} />
    <section>
      <h2>Invite people to {data.c.name}</h2>
      <div className="code">{data.c.invite_code}</div>
      <p className="mute" style={{ overflowWrap: 'anywhere' }}>{link}</p>
      <div className="acts">
        <a className="btn" href={wa} target="_blank" rel="noreferrer" style={{ display: 'inline-grid', placeItems: 'center', minBlockSize: 44, paddingInline: 20, borderRadius: 999, textDecoration: 'none', fontWeight: 500 }}>Share on WhatsApp</a>
        <button className="btn2" onClick={() => navigator.clipboard.writeText(link).then(() => toast('Link copied'), () => toast('Copy failed'))}>Copy link</button>
      </div>
    </section>
    <section>
      <h2>Waiting to join</h2>
      <ul className="rows">{pending.map(p => <li key={p.id} className="line">
        <Initial name={p.display_name} />
        <div><b>{p.display_name}</b><div className="small">{p.area || 'No area given'} · asked {new Date(p.created_at).toLocaleDateString()}</div></div>
        <span style={{ display: 'flex', gap: 6 }}>
          <button className="btn" onClick={() => role(p.id, 'member', `${p.display_name} approved`)}>Approve</button>
          <button className="link quiet" onClick={() => role(p.id, 'banned', 'Declined')}>Decline</button></span>
      </li>)}</ul>
      {!pending.length && <p className="mute">No one is waiting. Approve only people someone in the group can vouch for.</p>}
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
