import { FormEvent, useState } from 'react'
import { ILS_METHODS, Method, Profile as P, supabase, USD_METHODS } from '../lib'
import { ErrorNote, Initial, useAction, useLive, useToast } from '../ui'

const HINT: Record<string, string> = {
  Zelle: 'Email or US phone on your Zelle', Bit: 'Israeli phone on your Bit',
  PayBox: 'Israeli phone on your PayBox', 'Bank transfer': 'Bank, branch and account',
}

async function load(me: string) {
  const [pm, members, vouches] = await Promise.all([
    supabase.from('payment_methods').select('method, handle').eq('user_id', me),
    supabase.from('profiles').select('id, display_name, area').in('role', ['member', 'admin']).neq('id', me).order('display_name'),
    supabase.from('vouches').select('vouchee').eq('voucher', me),
  ])
  for (const r of [pm, members, vouches]) if (r.error) throw r.error
  return {
    handles: Object.fromEntries((pm.data || []).map(x => [x.method, x.handle])) as Record<string, string>,
    members: members.data as { id: string; display_name: string; area: string | null }[],
    circle: new Set((vouches.data || []).map(v => v.vouchee as string)),
  }
}

export default function Profile({ me, onChanged }: { me: P; onChanged: () => void }) {
  const { data, error, reload } = useLive(() => load(me.id), ['vouches'], [me.id])
  const [name, setName] = useState(me.display_name)
  const [area, setArea] = useState(me.area || '')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState('')
  const act = useAction()
  const toast = useToast()
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const val = (m: Method) => edits[m] ?? data.handles[m] ?? ''
  const handled = [...new Set([...USD_METHODS, ...ILS_METHODS])].filter(m => m !== 'Cash')

  const save = (e: FormEvent) => {
    e.preventDefault()
    act.run(async () => {
      const p = await supabase.from('profiles').update({ display_name: name.trim(), area: area.trim() || null }).eq('id', me.id)
      if (p.error) throw p.error
      for (const m of handled) {
        const v = val(m).trim()
        const r = v
          ? await supabase.from('payment_methods').upsert({ user_id: me.id, method: m, handle: v })
          : await supabase.from('payment_methods').delete().eq('user_id', me.id).eq('method', m)
        if (r.error) throw r.error
      }
      setEdits({}); await reload(); onChanged(); toast('Saved')
    })
  }
  const toggle = (id: string, inCircle: boolean) => act.run(async () => {
    const r = inCircle
      ? await supabase.from('vouches').delete().eq('voucher', me.id).eq('vouchee', id)
      : await supabase.from('vouches').insert({ voucher: me.id, vouchee: id })
    if (r.error) throw r.error
    await reload()
  })
  const shown = data.members.filter(m => (m.display_name + ' ' + (m.area || '')).toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(data.circle.has(b.id)) - Number(data.circle.has(a.id)))

  return (<>
    <section>
      <form onSubmit={save}>
        <h2>You</h2>
        <div className="row2">
          <div><label htmlFor="pn">Name</label><input id="pn" value={name} onChange={e => setName(e.target.value)} minLength={2} maxLength={40} required /></div>
          <div><label htmlFor="pa">Neighbourhood</label><input id="pa" value={area} onChange={e => setArea(e.target.value)} maxLength={60} /></div>
        </div>
        <h3 style={{ marginBlockStart: 28 }}>Where you get paid</h3>
        <p className="mute">Shown only to the person you're swapping with, while the swap is open.</p>
        {handled.map(m => (
          <div key={m}><label htmlFor={`pm-${m}`}>{m} <span className={USD_METHODS.includes(m) && !ILS_METHODS.includes(m) ? 'usd' : ILS_METHODS.includes(m) && !USD_METHODS.includes(m) ? 'ils' : 'mute'}>
            {m === 'Zelle' ? '$' : m === 'Bank transfer' ? '$ or ₪' : '₪'}</span></label>
            <input id={`pm-${m}`} value={val(m)} placeholder={HINT[m]} maxLength={120} onChange={e => setEdits({ ...edits, [m]: e.target.value })} /></div>))}
        <ErrorNote error={act.error} />
        <div className="acts split">
          <button type="button" className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button>
          <button className="btn" disabled={act.busy}>Save</button>
        </div>
      </form>
    </section>
    <section>
      <h2>People you know</h2>
      <p className="mute">Mark only people you know in real life. Swaps with them are a single round.</p>
      <input aria-label="Find a member" placeholder="Find a member" value={filter} onChange={e => setFilter(e.target.value)} />
      <ul className="rows">{shown.map(m => {
        const inC = data.circle.has(m.id)
        return <li key={m.id} className="line">
          <Initial name={m.display_name} />
          <div><b>{m.display_name}</b><div className="small">{inC ? '✓ You know them' : m.area}</div></div>
          <button className={inC ? 'link quiet' : 'btn2'} onClick={() => toggle(m.id, inC)} disabled={act.busy}>{inC ? 'Remove' : 'I know them'}</button>
        </li>
      })}</ul>
      {!shown.length && <p className="empty">No members match.</p>}
    </section>
  </>)
}
