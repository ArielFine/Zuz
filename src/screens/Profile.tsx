import { FormEvent, useState } from 'react'
import { BankDetails, Currency, ILS_METHODS, Method, Profile as P, supabase, USD_METHODS } from '../lib'
import { ErrorNote, Initial, ShareButton, Switch, Unverified, useAction, useGate, useLive, useToast } from '../ui'

const HINT: Record<string, string> = {
  Zelle: 'Email or US phone on your Zelle', Bit: 'Israeli phone on your Bit', PayBox: 'Israeli phone on your PayBox',
}
// Bank transfers have their own section, one account per currency.
const HANDLED = [...new Set([...USD_METHODS, ...ILS_METHODS])].filter(m => m !== 'Cash' && m !== 'Bank transfer')

type Bank = Omit<BankDetails, 'user_id' | 'currency'>
const EMPTY: Bank = { holder: '', bank: '', branch: '', routing: '', account: '' }
interface Prefs { daily: boolean; swaps: boolean; admin: boolean }

async function load(me: string) {
  const [pm, banks, members, vouches, prefs] = await Promise.all([
    supabase.from('payment_methods').select('method, handle').eq('user_id', me),
    supabase.from('bank_details').select('currency, holder, bank, branch, routing, account').eq('user_id', me),
    supabase.from('profiles').select('id, display_name, area, role').in('role', ['pending', 'member', 'admin']).neq('id', me).order('display_name'),
    supabase.from('vouches').select('vouchee').eq('voucher', me),
    supabase.from('email_prefs').select('daily, swaps, admin').eq('user_id', me).maybeSingle(),
  ])
  for (const r of [pm, banks, members, vouches, prefs]) if (r.error) throw r.error
  const bank = (c: Currency) => {
    const b = (banks.data || []).find(x => x.currency === c)
    return b ? { holder: b.holder, bank: b.bank, branch: b.branch || '', routing: b.routing || '', account: b.account } : EMPTY
  }
  return {
    handles: Object.fromEntries((pm.data || []).map(x => [x.method, x.handle])) as Record<string, string>,
    usBank: bank('USD'), ilBank: bank('ILS'),
    members: members.data as { id: string; display_name: string; area: string | null; role: P['role'] }[],
    circle: new Set((vouches.data || []).map(v => v.vouchee as string)),
    prefs: (prefs.data || { daily: true, swaps: true, admin: true }) as Prefs,
  }
}

/** Checks a bank form. Empty means "no account"; partly filled is an error. */
function checkBank(b: Bank, c: Currency): string | null {
  const vals = [b.holder, b.bank, b.account, c === 'USD' ? b.routing : b.branch].map(v => (v || '').trim())
  if (vals.every(v => !v)) return null
  const where = c === 'USD' ? 'US bank account' : 'Israeli bank account'
  if (vals.some(v => !v)) return `Fill in every field of your ${where}, or clear them all`
  if (c === 'USD' && !/^\d{9}$/.test(b.routing!.trim())) return 'A US routing number has 9 digits'
  return null
}

export default function Profile({ me, email, onChanged }: { me: P; email: string | null; onChanged: () => void }) {
  const { data, error, reload } = useLive(() => load(me.id), ['vouches', 'profiles'], [me.id])
  const [name, setName] = useState(me.display_name)
  const [area, setArea] = useState(me.area || '')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [us, setUs] = useState<Bank | null>(null)
  const [il, setIl] = useState<Bank | null>(null)
  const [filter, setFilter] = useState('')
  const act = useAction()
  const prefAct = useAction()
  const toast = useToast()
  const { gate, ask } = useGate()
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const val = (m: Method) => edits[m] ?? data.handles[m] ?? ''
  const usB = us ?? data.usBank, ilB = il ?? data.ilBank
  const pending = me.role === 'pending'

  const save = (e: FormEvent) => {
    e.preventDefault()
    const bad = checkBank(usB, 'USD') || checkBank(ilB, 'ILS')
    if (bad) { act.setError(bad); return }
    act.run(async () => {
      const p = await supabase.from('profiles').update({ display_name: name.trim(), area: area.trim() || null }).eq('id', me.id)
      if (p.error) throw p.error
      for (const m of HANDLED) {
        const v = val(m).trim()
        const r = v
          ? await supabase.from('payment_methods').upsert({ user_id: me.id, method: m, handle: v })
          : await supabase.from('payment_methods').delete().eq('user_id', me.id).eq('method', m)
        if (r.error) throw r.error
      }
      for (const [c, b] of [['USD', usB], ['ILS', ilB]] as [Currency, Bank][]) {
        const filled = !checkBank(b, c) && [b.holder, b.bank, b.account].every(v => v.trim())
        const r = filled
          ? await supabase.from('bank_details').upsert({
              user_id: me.id, currency: c, holder: b.holder.trim(), bank: b.bank.trim(), account: b.account.trim(),
              routing: c === 'USD' ? b.routing!.trim() : null, branch: c === 'ILS' ? b.branch!.trim() : null,
              updated_at: new Date().toISOString() })
          : await supabase.from('bank_details').delete().eq('user_id', me.id).eq('currency', c)
        if (r.error) throw r.error
      }
      // The old single "Bank transfer" box is replaced by the two accounts above.
      if (data.handles['Bank transfer']) await supabase.from('payment_methods').delete().eq('user_id', me.id).eq('method', 'Bank transfer')
      setEdits({}); setUs(null); setIl(null); await reload(); onChanged(); toast('Saved')
    })
  }
  const toggle = (id: string, inCircle: boolean) => act.run(async () => {
    const r = inCircle
      ? await supabase.from('vouches').delete().eq('voucher', me.id).eq('vouchee', id)
      : await supabase.from('vouches').insert({ voucher: me.id, vouchee: id })
    if (r.error) throw r.error
    await reload()
  })
  const setPref = (k: keyof Prefs, on: boolean) => prefAct.run(async () => {
    const { error } = await supabase.from('email_prefs').update({ [k]: on }).eq('user_id', me.id)
    if (error) throw error
    await reload(); toast(on ? 'Turned on' : 'Turned off')
  })
  const shown = data.members.filter(m => (m.display_name + ' ' + (m.area || '')).toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(data.circle.has(b.id)) - Number(data.circle.has(a.id)) || Number(a.role === 'pending') - Number(b.role === 'pending'))
  const field = (b: Bank, set: (b: Bank) => void, k: keyof Bank, id: string, label: string, ph: string, extra: Record<string, unknown> = {}) =>
    <div><label htmlFor={id}>{label}</label><input id={id} value={b[k] || ''} placeholder={ph} onChange={e => set({ ...b, [k]: e.target.value })} {...extra} /></div>

  return (<>
    <section>
      <form onSubmit={save}>
        <h2 style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>You {pending && <span className="badge">Waiting for admin approval</span>}</h2>
        {pending && <p className="mute">You can look around and set up your profile now. An admin approves you before your first swap. <button type="button" className="link" onClick={ask}>Nudge the admin</button></p>}
        <div className="row2">
          <div><label htmlFor="pn">Name</label><input id="pn" value={name} onChange={e => setName(e.target.value)} minLength={2} maxLength={40} required /></div>
          <div><label htmlFor="pa">Neighbourhood</label><input id="pa" value={area} onChange={e => setArea(e.target.value)} maxLength={60} /></div>
        </div>
        <h3 style={{ marginBlockStart: 28 }}>Where you get paid</h3>
        <p className="mute">Shown only to the person you're swapping with, while the swap is open. Never in emails.</p>
        {HANDLED.map(m => (
          <div key={m}><label htmlFor={`pm-${m}`}>{m} <span className={m === 'Zelle' ? 'usd' : 'ils'}>{m === 'Zelle' ? '$' : '₪'}</span></label>
            <input id={`pm-${m}`} value={val(m)} placeholder={HINT[m]} maxLength={120} onChange={e => setEdits({ ...edits, [m]: e.target.value })} /></div>))}

        <fieldset className="bank">
          <legend>US bank account <span className="usd">$</span></legend>
          <p className="small" style={{ margin: 0 }}>For dollars sent by bank transfer. Only the person paying you sees it, during the swap.</p>
          {field(usB, setUs, 'holder', 'us-holder', 'Name on the account', 'e.g. Avi Cohen', { maxLength: 80, autoComplete: 'name' })}
          {field(usB, setUs, 'bank', 'us-bank', 'Bank', 'e.g. Chase', { maxLength: 60 })}
          <div className="row2">
            {field(usB, setUs, 'routing', 'us-routing', 'Routing number', '9 digits', { inputMode: 'numeric', maxLength: 9 })}
            {field(usB, setUs, 'account', 'us-account', 'Account number', '', { inputMode: 'numeric', maxLength: 34 })}
          </div>
        </fieldset>
        <fieldset className="bank">
          <legend>Israeli bank account <span className="ils">₪</span></legend>
          <p className="small" style={{ margin: 0 }}>For shekels sent by bank transfer. Only the person paying you sees it, during the swap.</p>
          {field(ilB, setIl, 'holder', 'il-holder', 'Name on the account', 'e.g. Avi Cohen', { maxLength: 80, autoComplete: 'name' })}
          {field(ilB, setIl, 'bank', 'il-bank', 'Bank', 'e.g. 12 Hapoalim', { maxLength: 60 })}
          <div className="row2">
            {field(ilB, setIl, 'branch', 'il-branch', 'Branch (snif)', 'e.g. 600', { inputMode: 'numeric', maxLength: 20 })}
            {field(ilB, setIl, 'account', 'il-account', 'Account number', '', { inputMode: 'numeric', maxLength: 34 })}
          </div>
        </fieldset>
        {data.handles['Bank transfer'] && <p className="small">Your old bank details were "{data.handles['Bank transfer']}". Put them in the right account above; saving clears the old box.</p>}

        <ErrorNote error={act.error} />
        <div className="acts split">
          <button type="button" className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button>
          <button className="btn" disabled={act.busy}>Save</button>
        </div>
      </form>
    </section>

    <section>
      <h2>Emails</h2>
      {email ? <p className="mute">Sent to {email}, the address you sign in with.</p>
        : <p className="mute">This account has no email address, so Zuz can't email you. Sign in with Google to get emails.</p>}
      <Switch id="pref-daily" label="Daily update" hint="New requests and members, around 8am. Skipped when there's nothing new."
        on={data.prefs.daily} disabled={!email || prefAct.busy} onChange={on => setPref('daily', on)} />
      <Switch id="pref-swaps" label="Swap emails" hint="When someone sends you money, and a reminder if a swap waits on you for a day."
        on={data.prefs.swaps} disabled={!email || prefAct.busy} onChange={on => setPref('swaps', on)} />
      {me.role === 'admin' && <Switch id="pref-admin" label="New-member alerts" hint="Admins only: when someone joins or nudges you."
        on={data.prefs.admin} disabled={!email || prefAct.busy} onChange={on => setPref('admin', on)} />}
      <ErrorNote error={prefAct.error} />
    </section>

    <section>
      <h2>Invite people you know</h2>
      <p className="mute">Zuz works best when your circle is on it. Share the invite link with friends and family who swap.</p>
      <ShareButton className="btn share" />
    </section>

    <section>
      <h2>People you know</h2>
      <p className="mute">Mark only people you know in real life. Swaps with them are a single round.</p>
      <input aria-label="Find a member" placeholder="Find a member" value={filter} onChange={e => setFilter(e.target.value)} />
      <ul className="rows">{shown.map(m => {
        const inC = data.circle.has(m.id), unv = m.role === 'pending'
        return <li key={m.id} className="line">
          <Initial name={m.display_name} />
          <div><b>{m.display_name}</b>{unv && <Unverified />}<div className="small">{inC ? '✓ You know them' : unv ? 'Waiting for admin approval' : m.area}</div></div>
          {unv ? <span /> : <button className={inC ? 'link quiet' : 'btn2'} onClick={() => gate(() => toggle(m.id, inC))} disabled={act.busy}>{inC ? 'Remove' : 'I know them'}</button>}
        </li>
      })}</ul>
      {!shown.length && <p className="empty">No members match.</p>}
    </section>
  </>)
}
