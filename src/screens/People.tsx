import { FormEvent, useState } from 'react'
import { canSee, Profile, REPORT_REASONS, ReportReason, supabase } from '../lib'
import { Dialog, ErrorNote, Initial, rpc, Unverified, useAction, useGate, useHere, useLive, useToast } from '../ui'
import { uploadShot } from './Feedback'

interface Member { user_id: string; role: Profile['role']; profiles: { display_name: string } | null }
interface Known { user_id: string; display_name: string; i_know: boolean; knows_me: boolean; communities: string[] }

async function load(me: Profile, seeing: boolean) {
  const [members, vouches, known] = await Promise.all([
    seeing ? supabase.from('community_members').select('user_id, role, profiles(display_name)')
      .eq('community_id', me.community_id).in('role', ['pending', 'member', 'admin']).neq('user_id', me.id)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('vouches').select('vouchee').eq('voucher', me.id),
    rpc<Known[]>('people_you_know'),
  ])
  if (members.error) throw members.error
  if (vouches.error) throw vouches.error
  return {
    members: ((members.data || []) as unknown as Member[]).sort((a, b) =>
      (a.profiles?.display_name || '').localeCompare(b.profiles?.display_name || '')),
    circle: new Set((vouches.data || []).map(v => v.vouchee as string)),
    known,
  }
}

/** People: who's in this community (names only), and the people you have a real link with. */
export default function People({ me }: { me: Profile }) {
  const here = useHere()
  const seeing = canSee({ role: me.role, via: me.via || 'invite' })
  const { data, error, reload } = useLive(() => load(me, seeing), ['vouches', 'community_members'], [me.id, me.community_id, seeing])
  const [filter, setFilter] = useState('')
  const [report, setReport] = useState<{ id: string; name: string } | null>(null)
  const act = useAction()
  const { gate } = useGate()
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const toggle = (id: string, inCircle: boolean) => act.run(async () => {
    const r = inCircle
      ? await supabase.from('vouches').delete().eq('voucher', me.id).eq('vouchee', id)
      : await supabase.from('vouches').insert({ voucher: me.id, vouchee: id })
    if (r.error) throw r.error
    await reload()
  })
  const shown = data.members.filter(m => (m.profiles?.display_name || '').toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(data.circle.has(b.user_id)) - Number(data.circle.has(a.user_id)) || Number(a.role === 'pending') - Number(b.role === 'pending'))

  return (<>
    <ErrorNote error={act.error} />
    {seeing ? <section>
      <h2>In {here.name} · {data.members.length + 1}</h2>
      <p className="mute">Names only. Mark people you know in real life: swaps with them are a single round, in every community you share.</p>
      <input aria-label="Find a member" placeholder="Find a member" value={filter} onChange={e => setFilter(e.target.value)} />
      <ul className="rows">{shown.map(m => {
        const name = m.profiles?.display_name || '…', inC = data.circle.has(m.user_id), unv = m.role === 'pending'
        return <li key={m.user_id} className="line person">
          <Initial name={name} />
          <div><b>{name}</b>{unv && <Unverified />}{m.role === 'admin' && <span className="tag">admin</span>}
            <div className="small">{inC ? '✓ You know them' : unv ? 'Waiting for admin approval' : ''}</div></div>
          <div className="acts" style={{ margin: 0, gap: 4 }}>
            {!unv && <button className={inC ? 'link quiet' : 'btn2'} onClick={() => gate(() => toggle(m.user_id, inC))} disabled={act.busy}>{inC ? 'Remove' : 'I know them'}</button>}
            <button className="link quiet" onClick={() => setReport({ id: m.user_id, name })}>Report</button>
          </div>
        </li>
      })}</ul>
      {!shown.length && <p className="empty">{filter ? 'No members match.' : 'No one else is here yet.'}</p>}
    </section> : <section>
      <h2>{here.name}</h2>
      <p className="mute">Its members show here once an admin approves you.</p>
    </section>}

    <section>
      <h2>People you know</h2>
      <p className="mute">People you share a community with, and people who marked "I know them" for each other with you. No one else can find you here.</p>
      <ul className="rows">{data.known.map(k => (
        <li key={k.user_id} className="line">
          <Initial name={k.display_name} />
          <div><b>{k.display_name}</b>
            <div className="small">{k.i_know && k.knows_me ? 'You know each other' : k.i_know ? 'You know them' : k.knows_me ? 'They know you' : 'Shares a community with you'}
              {k.communities.length ? ` · ${k.communities.join(', ')}` : ''}</div></div>
          <span />
        </li>))}</ul>
      {!data.known.length && <p className="empty">Once you're approved in a community, the people in it show here.</p>}
    </section>
    {report && <ReportDialog person={report} community={me.community_id} onClose={() => setReport(null)} />}
  </>)
}

/** Report a person to this community's admins (and the app owners). */
export function ReportDialog({ person, community, onClose }: { person: { id: string; name: string }; community: string; onClose: () => void }) {
  const [reason, setReason] = useState<ReportReason | null>(null)
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const { busy, error, run, setError } = useAction()
  const toast = useToast()
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (!reason) { setError('Choose what happened'); return }
    run(async () => {
      await rpc('report_person', { p_community: community, p_user: person.id, p_reason: reason, p_body: body, p_screenshot: await uploadShot(file) })
      toast(reason === 'admin' ? 'Sent to the people who run Zuz' : 'Sent to the admins'); onClose()
    })
  }
  return (
    <Dialog title={`Report ${person.name}`} onClose={onClose}>
      <form onSubmit={send}>
        <p className="mute" style={{ marginBlockStart: 0 }}>{reason === 'admin'
          ? 'This goes to the people who run Zuz, not to the community admins.'
          : `This goes to the admins of this community and the people who run Zuz. ${person.name} won't see it.`}</p>
        <div className="reasons" role="radiogroup" aria-label="What happened?">
          {(Object.keys(REPORT_REASONS) as ReportReason[]).map(r => (
            <label key={r}><input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />{REPORT_REASONS[r]}</label>))}
        </div>
        <label htmlFor="rp-body">What happened? (optional)</label>
        <textarea id="rp-body" rows={3} maxLength={2000} value={body} onChange={e => setBody(e.target.value)} />
        <label htmlFor="rp-shot">Screenshot (optional)</label>
        <input id="rp-shot" type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0] || null)} />
        <ErrorNote error={error} />
        <div className="acts end">
          <button type="button" className="btn2" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send report'}</button>
        </div>
      </form>
    </Dialog>
  )
}
