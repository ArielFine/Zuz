import { FormEvent, useEffect, useState } from 'react'
import { ago, conv, Currency, fmt, IncomingOffer, Method, methodFor, other, Profile, Step, supabase, Swap } from '../lib'
import { Avatar, Dialog, ErrorNote, rpc, TrustBadge, useAction, useLive, useToast } from '../ui'

interface MyRequest { id: string; want: Currency; amount: number; filled: number; rate: number; usd_methods: Method[]; ils_methods: Method[]; status: string; created_at: string }
interface OutOffer { id: string; amount: number; usd_method: Method; ils_method: Method; created_at: string
  requests: { want: Currency; rate: number; profiles: { display_name: string } | null } | null }

const SWAP_SELECT = '*, swap_steps(*), requester_p:profiles!swaps_requester_fkey(display_name), taker_p:profiles!swaps_taker_fkey(display_name)'

async function loadAll(me: string) {
  const [inc, reqs, outs, swaps] = await Promise.all([
    rpc<IncomingOffer[]>('list_incoming_offers'),
    supabase.from('requests').select('*').eq('user_id', me).in('status', ['open', 'filled']).order('created_at', { ascending: false }),
    supabase.from('offers').select('id, amount, usd_method, ils_method, created_at, requests(want, rate, profiles(display_name))')
      .eq('from_user', me).eq('status', 'pending').order('created_at', { ascending: false }),
    supabase.from('swaps').select(SWAP_SELECT).order('created_at', { ascending: false }).limit(60),
  ])
  for (const r of [reqs, outs, swaps]) if (r.error) throw r.error
  return { inc, reqs: reqs.data as MyRequest[], outs: outs.data as unknown as OutOffer[], swaps: swaps.data as unknown as Swap[] }
}

/** True if `me` should act on this step now. */
export function canAct(s: Swap, st: Step, me: string) {
  if (s.status !== 'active' || st.actor !== me || st.done_at) return false
  const steps = s.swap_steps
  if (st.kind === 'confirm' && !steps.find(x => x.round === st.round && x.seq === st.seq - 1)?.done_at) return false
  if (s.rounds > 1 && steps.some(x => !x.done_at && (x.round < st.round || (x.round === st.round && x.seq < st.seq)))) return false
  return true
}

export default function Swaps({ me }: { me: Profile }) {
  const { data, error } = useLive(() => loadAll(me.id), ['offers', 'requests', 'swaps', 'swap_steps'], [me.id])
  const { run, error: actErr } = useAction()
  const toast = useToast()
  if (!data) return error ? <ErrorNote error={error} /> : <div className="card empty">Loading…</div>
  const open = data.swaps.filter(s => s.status === 'active' || s.status === 'disputed')
  const past = data.swaps.filter(s => s.status === 'done' || s.status === 'cancelled')

  return (
    <div className="grid">
      <div>
        <ErrorNote error={error || actErr} />
        <section>
          <h2>Swaps in progress</h2>
          <div className="list">
            {open.map(s => <SwapCard key={s.id} s={s} me={me.id} />)}
            {!open.length && <div className="card empty">No open swaps. Take a request on the board to start one.</div>}
          </div>
        </section>
        <section>
          <h2>Offers on your requests</h2>
          <div className="list">
            {data.inc.map(o => (
              <article className="card post" key={o.id}>
                <Avatar id={o.from_user} name={o.display_name} />
                <div>
                  <div className="who"><b>{o.display_name}</b><TrustBadge tier={o.tier} mutuals={o.mutuals} completed={o.completed} /><span className="mute">{ago(o.created_at)}</span></div>
                  <div className="amt">Offers <em>{fmt(o.amount, o.want)}</em></div>
                  <div className="mute">Dollars by {o.usd_method}, shekels by {o.ils_method}</div>
                  <div className="mute">For {fmt(conv(o.amount, o.want, o.rate), other(o.want))} from you · {fmt(o.remaining, o.want)} still open on your request</div>
                  {o.message && <p style={{ margin: '8px 0 0' }}>"{o.message}"</p>}
                </div>
                <div className="acts">
                  <button className="p" onClick={() => run(async () => { await rpc('accept_offer', { p_offer: o.id }); toast('Offer accepted, swap started') })}>Accept</button>
                  <button className="s" onClick={() => run(() => rpc('answer_offer', { p_offer: o.id, p_status: 'declined' }))}>Decline</button>
                </div>
              </article>
            ))}
            {!data.inc.length && <div className="card empty">No new offers.</div>}
          </div>
        </section>
        {past.length > 0 && <section>
          <h2>Finished</h2>
          <div className="card">{past.map(s => {
            const mine = s.requester === me.id
            const name = (mine ? s.taker_p : s.requester_p)?.display_name
            const send = mine ? fmt(s.taker_gets, other(s.want)) : fmt(s.requester_gets, s.want)
            const get = mine ? fmt(s.requester_gets, s.want) : fmt(s.taker_gets, other(s.want))
            return <div className="tier" key={s.id} style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
              <div><b>{name}</b> · you sent {send}, got {get}<div className="mute">{new Date(s.created_at).toLocaleDateString()}</div></div>
              <span className={`badge ${s.status === 'done' ? 'b-circle' : 'b-new'}`}>{s.status === 'done' ? 'Done' : 'Cancelled'}</span></div>
          })}</div>
        </section>}
      </div>
      <aside>
        <div className="card">
          <h2>Your requests</h2>
          {data.reqs.map(r => (
            <div className="tier" key={r.id} style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
              <div><b>Want {fmt(r.amount, r.want)}</b>
                <div className="mute">{fmt(r.filled, r.want)} matched · $ by {r.usd_methods.join('/')} · ₪ by {r.ils_methods.join('/')}</div>
                <div className="bar"><i style={{ width: `${(r.filled / r.amount) * 100}%` }} /></div></div>
              <button className="g" onClick={() => run(async () => { await rpc('close_request', { p_id: r.id }); toast('Request closed') })}>Close</button>
            </div>))}
          {!data.reqs.length && <p className="mute">None open.</p>}
        </div>
        {data.outs.length > 0 && <div className="card">
          <h2>Offers you sent</h2>
          {data.outs.map(o => (
            <div className="tier" key={o.id} style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
              <div><b>{o.requests ? fmt(o.amount, o.requests.want) : o.amount}</b> to {o.requests?.profiles?.display_name}
                <div className="mute">$ by {o.usd_method}, ₪ by {o.ils_method} · waiting for an answer</div></div>
              <button className="g" onClick={() => run(() => rpc('answer_offer', { p_offer: o.id, p_status: 'withdrawn' }))}>Withdraw</button>
            </div>))}
        </div>}
      </aside>
    </div>
  )
}

function SwapCard({ s, me }: { s: Swap; me: string }) {
  const mine = s.requester === me
  const them = mine ? s.taker : s.requester
  const name = (mine ? s.taker_p : s.requester_p)?.display_name || 'They'
  const youSend = mine ? fmt(s.taker_gets, other(s.want)) : fmt(s.requester_gets, s.want)
  const youGet = mine ? fmt(s.requester_gets, s.want) : fmt(s.taker_gets, other(s.want))
  const [handles, setHandles] = useState<{ method: Method; handle: string }[]>([])
  const [dlg, setDlg] = useState<{ kind: 'send' | 'confirm'; st: Step } | 'report' | 'cancel' | null>(null)
  const toast = useToast()

  useEffect(() => {
    supabase.from('payment_methods').select('method, handle').eq('user_id', them).then(({ data }) => setHandles(data || []))
  }, [them])

  const steps = [...s.swap_steps].sort((a, b) => a.round - b.round || a.seq - b.seq)
  const rounds = Array.from({ length: s.rounds }, (_, i) => steps.filter(x => x.round === i + 1))
  const anySent = steps.some(x => x.kind === 'send' && x.done_at)
  const theyFirst = s.first_sender === them
  const allCash = s.usd_method === 'Cash' && s.ils_method === 'Cash'
  const note = s.status === 'disputed' ? 'Reported. This swap is paused until a community admin looks at it.'
    : allCash ? 'All cash: meet somewhere public and count it together. One round.'
    : s.tier === 'circle' ? 'You know each other: each side ticks Sent and Received, in any order.'
    : `${s.rounds} rounds, ${theyFirst ? `${name} sends first` : 'you send first'}. At most ${fmt(steps.find(x => x.actor === me && x.kind === 'send')?.amount ?? 0, steps.find(x => x.actor === me && x.kind === 'send')?.currency ?? 'USD')} of yours is out at a time.`

  const label = (st: Step) => {
    const a = fmt(st.amount, st.currency)
    if (st.kind === 'send') return (st.actor === me ? `You send ${a}` : `${name} sends ${a}`) + ` by ${methodFor(st.currency, s)}`
    return st.actor === me ? `You confirm ${a} arrived` : `${name} confirms ${a} arrived`
  }
  const viewReceipt = async (path: string) => {
    const { data, error } = await supabase.storage.from('receipts').createSignedUrl(path, 120)
    if (error) toast(error.message); else window.open(data.signedUrl, '_blank', 'noopener')
  }

  return (
    <article className="card">
      <div className="who"><Avatar id={them} name={name} />
        <div><b>{name}</b> <span className={`badge b-${s.tier}`}>{s.tier === 'circle' ? 'Circle' : s.tier === 'fof' ? 'Friend of friend' : 'Not connected'}</span>
          <div className="mute">You send {youSend} · you get {youGet} at ₪{s.rate} · dollars by {s.usd_method}, shekels by {s.ils_method}</div></div></div>
      <div className={`note ${s.status === 'disputed' ? '' : s.tier === 'circle' || allCash ? 'okn' : ''}`}>{note}</div>
      {handles.length > 0 && <p className="mute" style={{ marginBottom: 0 }}>{name}'s payment details: {handles.map(h => `${h.method}: ${h.handle}`).join(' · ')}</p>}
      {rounds.map((rs, i) => (
        <div className="round" key={i}>
          {s.rounds > 1 && <b>Round {i + 1} of {s.rounds}</b>}
          <ol className="steps">{rs.map(st => {
            const act = canAct(s, st, me)
            const waiting = !st.done_at && s.status === 'active' && st.actor !== me && canAct(s, st, st.actor)
            return (
              <li key={st.seq} className={st.done_at ? 'done' : act ? 'now' : ''}>
                <span className="dot">{st.done_at ? '✓' : st.seq}</span>
                <span>{label(st)}{waiting && <span className="mute"> · waiting</span>}</span>
                {act ? <button className="p" onClick={() => setDlg({ kind: st.kind, st })}>{st.kind === 'send' ? 'I sent it' : 'I received it'}</button>
                  : st.done_at && st.receipt_path ? <button className="g" onClick={() => viewReceipt(st.receipt_path!)}>Receipt</button> : <span />}
              </li>)
          })}</ol>
        </div>))}
      {s.status === 'active' && <div className="dlgacts split">
        <button className="g" onClick={() => setDlg('report')}>Report a problem</button>
        {!anySent && <button className="g" onClick={() => setDlg('cancel')}>Cancel swap</button>}
      </div>}
      {dlg && typeof dlg === 'object' && dlg.kind === 'send' && <SendDialog s={s} st={dlg.st} name={name} handles={handles} onClose={() => setDlg(null)} />}
      {dlg && typeof dlg === 'object' && dlg.kind === 'confirm' && <ConfirmDialog s={s} st={dlg.st} name={name} onClose={() => setDlg(null)} />}
      {dlg === 'report' && <ReportDialog s={s} onClose={() => setDlg(null)} />}
      {dlg === 'cancel' && <CancelDialog s={s} onClose={() => setDlg(null)} />}
    </article>
  )
}

function SendDialog({ s, st, name, handles, onClose }: { s: Swap; st: Step; name: string; handles: { method: Method; handle: string }[]; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const { busy, error, run, setError } = useAction()
  const toast = useToast()
  const method = methodFor(st.currency, s)
  const needed = s.tier !== 'circle' && method !== 'Cash'
  const handle = handles.find(h => h.method === method)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (needed && !file) { setError('Add a screenshot of the payment'); return }
    run(async () => {
      let path: string | null = null
      if (file) {
        const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '')
        path = `${s.id}/${crypto.randomUUID()}.${ext}`
        const { error } = await supabase.storage.from('receipts').upload(path, file, { contentType: file.type })
        if (error) throw error
      }
      const r = await rpc<string>('complete_step', { p_swap: s.id, p_round: st.round, p_seq: st.seq, p_receipt: path })
      toast(r === 'done' ? 'Swap complete' : 'Marked as sent'); onClose()
    })
  }
  return (
    <Dialog title={`Send ${fmt(st.amount, st.currency)} to ${name}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p style={{ marginTop: 0 }}>{method === 'Cash' ? 'Hand over the cash, then tick it here.'
          : handle ? <>Send by {method} to <b>{handle.handle}</b>.</> : <>Send by {method}. {name} hasn't added their {method} details yet, so ask them directly.</>}</p>
        {method !== 'Cash' && <>
          <label htmlFor="rc">Receipt screenshot{needed ? '' : ' (optional)'}</label>
          <input id="rc" type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0] || null)} />
          <p className="mute">Only you and {name} can see it.</p></>}
        <ErrorNote error={error} />
        <div className="dlgacts"><button type="button" className="s" onClick={onClose}>Cancel</button><button className="p" disabled={busy}>{busy ? 'Saving…' : 'I sent it'}</button></div>
      </form>
    </Dialog>
  )
}

function ConfirmDialog({ s, st, name, onClose }: { s: Swap; st: Step; name: string; onClose: () => void }) {
  const method = methodFor(st.currency, s)
  const { busy, error, run } = useAction()
  const toast = useToast()
  const ok = () => run(async () => {
    const r = await rpc<string>('complete_step', { p_swap: s.id, p_round: st.round, p_seq: st.seq })
    toast(r === 'done' ? 'Swap complete' : 'Confirmed'); onClose()
  })
  return (
    <Dialog title={`Did ${fmt(st.amount, st.currency)} arrive?`} onClose={onClose}>
      <p style={{ marginTop: 0 }}>{method === 'Cash' ? `Count the cash from ${name} before you confirm.`
        : `Open your own ${method === 'Bank transfer' ? 'bank' : method} app and check the money from ${name} is there. Don't rely on a screenshot: they can be faked.`}</p>
      <ErrorNote error={error} />
      <div className="dlgacts"><button className="s" onClick={onClose}>Not yet</button><button className="p" disabled={busy} onClick={ok}>Yes, it arrived</button></div>
    </Dialog>
  )
}

function ReportDialog({ s, onClose }: { s: Swap; onClose: () => void }) {
  const [text, setText] = useState('')
  const { busy, error, run } = useAction()
  const toast = useToast()
  const send = (e: FormEvent) => { e.preventDefault(); run(async () => { await rpc('report_swap', { p_swap: s.id, p_details: text }); toast('Reported to the admins'); onClose() }) }
  return (
    <Dialog title="Report a problem" onClose={onClose}>
      <form onSubmit={send}>
        <p className="mute" style={{ marginTop: 0 }}>This pauses the swap so no one sends more, and the community admins see what happened.</p>
        <label htmlFor="rp">What happened?</label>
        <textarea id="rp" rows={4} value={text} onChange={e => setText(e.target.value)} required maxLength={2000} />
        <ErrorNote error={error} />
        <div className="dlgacts"><button type="button" className="s" onClick={onClose}>Cancel</button><button className="p" disabled={busy || !text.trim()}>Send report</button></div>
      </form>
    </Dialog>
  )
}

function CancelDialog({ s, onClose }: { s: Swap; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const toast = useToast()
  return (
    <Dialog title="Cancel this swap?" onClose={onClose}>
      <p style={{ marginTop: 0 }}>Nothing has been sent yet, so either of you can back out. The amount goes back on the board.</p>
      <ErrorNote error={error} />
      <div className="dlgacts"><button className="s" onClick={onClose}>Keep it</button>
        <button className="p" disabled={busy} onClick={() => run(async () => { await rpc('cancel_swap', { p_swap: s.id }); toast('Swap cancelled'); onClose() })}>Cancel swap</button></div>
    </Dialog>
  )
}
