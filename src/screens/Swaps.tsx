import { FormEvent, useEffect, useState } from 'react'
import { ago, bankLine, BankDetails, conv, Currency, fmt, IncomingOffer, Method, methodFor, other, Profile, Step, supabase, Swap } from '../lib'
import { Arrow, Dialog, ErrorNote, Initial, Money, rpc, Trust, useAction, useLive, useToast } from '../ui'
import { ReportDialog as ReportPerson } from './People'

interface MyRequest { id: string; want: Currency; amount: number; filled: number; rate: number; usd_methods: Method[]; ils_methods: Method[]; status: string; created_at: string }
interface OutOffer { id: string; amount: number; usd_method: Method; ils_method: Method; created_at: string
  requests: { want: Currency; rate: number; profiles: { display_name: string } | null } | null }

const SWAP_SELECT = '*, swap_steps(*), requester_p:profiles!swaps_requester_fkey(display_name), taker_p:profiles!swaps_taker_fkey(display_name)'

interface ToRate { swap_id: string; community_id: string; other_id: string; other_name: string; finished_at: string }

async function loadAll(me: string, c: string) {
  const [inc, reqs, outs, swaps, rate] = await Promise.all([
    rpc<IncomingOffer[]>('list_incoming_offers', { p_community: c }),
    supabase.from('requests').select('*').eq('user_id', me).eq('community_id', c).in('status', ['open', 'filled']).order('created_at', { ascending: false }),
    supabase.from('offers').select('id, amount, usd_method, ils_method, created_at, requests!inner(want, rate, community_id, profiles(display_name))')
      .eq('from_user', me).eq('status', 'pending').eq('requests.community_id', c).order('created_at', { ascending: false }),
    supabase.from('swaps').select(SWAP_SELECT).eq('community_id', c).order('created_at', { ascending: false }).limit(60),
    rpc<ToRate[]>('swaps_to_rate'),
  ])
  for (const r of [reqs, outs, swaps]) if (r.error) throw r.error
  return { inc, reqs: reqs.data as MyRequest[], outs: outs.data as unknown as OutOffer[], swaps: swaps.data as unknown as Swap[],
           toRate: rate.filter(x => x.community_id === c) }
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
  const { data, error, reload } = useLive(() => loadAll(me.id, me.community_id), ['offers', 'requests', 'swaps', 'swap_steps'], [me.id, me.community_id])
  const { run, error: actErr } = useAction()
  const toast = useToast()
  if (!data) return error ? <ErrorNote error={error} /> : <p className="empty">Loading…</p>
  const open = data.swaps.filter(s => s.status === 'active' || s.status === 'disputed')
  const past = data.swaps.filter(s => s.status === 'done' || s.status === 'cancelled')

  return (
    <>
      <ErrorNote error={error || actErr} />
      {data.toRate.slice(0, 2).map(t => <HowDidItGo key={t.swap_id} t={t} community={me.community_id} onDone={reload} />)}
      <section>
        <h2>In progress</h2>
        {open.length ? open.map(s => <SwapView key={s.id} s={s} me={me.id} />)
          : <p className="empty">No open swaps. Find one on the board.</p>}
      </section>

      {data.inc.length > 0 && <section>
        <h2>Offers for you</h2>
        <ul className="rows">{data.inc.map(o => (
          <li key={o.id} className="line">
            <Initial name={o.display_name} />
            <div>
              <div className="who"><b>{o.display_name}</b><Trust tier={o.tier} mutuals={o.mutuals} completed={o.completed} /></div>
              <div className="flow" style={{ margin: 0 }}>Sends <Money amount={o.amount} cur={o.want} className="big" /> <span className="gives">for <Money amount={conv(o.amount, o.want, o.rate)} cur={other(o.want)} /></span></div>
              <div className="small">$ by {o.usd_method} · ₪ by {o.ils_method} · {ago(o.created_at)}{o.message ? ` · "${o.message}"` : ''}</div>
              <div className="acts" style={{ marginBlockStart: 10 }}>
                <button className="btn" onClick={() => run(async () => { await rpc('accept_offer', { p_offer: o.id }); toast('Accepted. Swap started') })}>Accept</button>
                <button className="btn2" onClick={() => run(() => rpc('answer_offer', { p_offer: o.id, p_status: 'declined' }))}>Decline</button>
              </div>
            </div>
            <span />
          </li>))}</ul>
      </section>}

      {(data.reqs.length > 0 || data.outs.length > 0) && <section>
        <h2>Waiting on others</h2>
        <ul className="rows">
          {data.reqs.map(r => (
            <li key={r.id} className="line two">
              <div>Your request for <Money amount={r.amount} cur={r.want} />
                <div className="small">{fmt(r.filled, r.want)} matched · $ by {r.usd_methods.join('/')} · ₪ by {r.ils_methods.join('/')}</div></div>
              <button className="link quiet" onClick={() => run(async () => { await rpc('close_request', { p_id: r.id }); toast('Request closed') })}>Close</button>
            </li>))}
          {data.outs.map(o => (
            <li key={o.id} className="line two">
              <div>Your offer of {o.requests ? <Money amount={o.amount} cur={o.requests.want} /> : o.amount} to {o.requests?.profiles?.display_name}
                <div className="small">Waiting for an answer · $ by {o.usd_method} · ₪ by {o.ils_method}</div></div>
              <button className="link quiet" onClick={() => run(() => rpc('answer_offer', { p_offer: o.id, p_status: 'withdrawn' }))}>Withdraw</button>
            </li>))}
        </ul>
      </section>}

      {past.length > 0 && <section>
        <h2>Finished</h2>
        <ul className="rows">{past.map(s => {
          const mine = s.requester === me.id
          const name = (mine ? s.taker_p : s.requester_p)?.display_name || ''
          const [sa, sc] = mine ? [s.taker_gets, other(s.want)] : [s.requester_gets, s.want]
          const [ga, gc] = mine ? [s.requester_gets, s.want] : [s.taker_gets, other(s.want)]
          return <li key={s.id} className="line">
            <Initial name={name} />
            <div><b>{name}</b> <span className="small">{new Date(s.created_at).toLocaleDateString()}</span>
              <div className="flow" style={{ margin: 0 }}><Money amount={sa} cur={sc} /><Arrow /><Money amount={ga} cur={gc} /></div></div>
            <span className="small">{s.status === 'done' ? 'Done' : 'Cancelled'}</span>
          </li>
        })}</ul>
      </section>}
    </>
  )
}

function SwapView({ s, me }: { s: Swap; me: string }) {
  const mine = s.requester === me
  const them = mine ? s.taker : s.requester
  const name = (mine ? s.taker_p : s.requester_p)?.display_name || 'They'
  const [sendAmt, sendCur] = mine ? [s.taker_gets, other(s.want)] : [s.requester_gets, s.want]
  const [getAmt, getCur] = mine ? [s.requester_gets, s.want] : [s.taker_gets, other(s.want)]
  const [handles, setHandles] = useState<{ method: Method; handle: string }[]>([])
  const [banks, setBanks] = useState<BankDetails[]>([])
  const [all, setAll] = useState(false)
  const [dlg, setDlg] = useState<{ kind: 'send' | 'confirm'; st: Step } | 'report' | 'cancel' | null>(null)
  const toast = useToast()

  useEffect(() => {
    supabase.from('payment_methods').select('method, handle').eq('user_id', them).then(({ data }) => setHandles(data || []))
    // Only the account you pay into, and only for a bank-transfer leg: the database decides.
    supabase.from('bank_details').select('currency, holder, bank, branch, routing, account').eq('user_id', them).then(({ data }) => setBanks((data || []) as BankDetails[]))
  }, [them])

  const steps = [...s.swap_steps].sort((a, b) => a.round - b.round || a.seq - b.seq)
  const done = steps.filter(x => x.done_at).length
  const current = steps.find(x => !x.done_at)?.round ?? s.rounds
  const mineNow = steps.find(x => canAct(s, x, me))
  const theirsNow = steps.find(x => !x.done_at && x.actor !== me && canAct(s, x, x.actor))
  const sent = steps.filter(x => x.kind === 'send' && x.actor === me && x.done_at).reduce((a, x) => a + Number(x.amount), 0)
  const got = steps.filter(x => x.kind === 'confirm' && x.actor === me && x.done_at).reduce((a, x) => a + Number(x.amount), 0)
  const anySent = steps.some(x => x.kind === 'send' && x.done_at)
  const handleFor = (m: Method, c?: Currency) => {
    const b = m === 'Bank transfer' && banks.find(x => x.currency === c)
    return b ? bankLine(b) : handles.find(h => h.method === m)?.handle
  }

  const say = (st: Step, mineStep: boolean) => {
    const m = methodFor(st.currency, s)
    const amt = <Money amount={st.amount} cur={st.currency} />
    if (mineStep && st.kind === 'send') return m === 'Cash'
      ? <>Your turn: hand {amt} in cash to {name}</>
      : <>Your turn: send {amt} to {name} by {m}{handleFor(m, st.currency) && <> ({handleFor(m, st.currency)})</>}</>
    if (mineStep) return <>Your turn: check that {amt} from {name} arrived{m === 'Cash' ? '' : ` in your ${m === 'Bank transfer' ? 'bank' : m}`}</>
    if (st.kind === 'send') return <>Waiting for {name} to send {amt} by {m}</>
    return <>Waiting for {name} to confirm your {amt} arrived</>
  }
  const viewReceipt = async (path: string) => {
    const { data, error } = await supabase.storage.from('receipts').createSignedUrl(path, 120)
    if (error) toast(error.message); else window.open(data.signedUrl, '_blank', 'noopener')
  }

  return (
    <article className="swap">
      <div className="who"><Initial name={name} /><b style={{ fontSize: 18 }}>{name}</b>
        {s.tier === 'circle' ? <span className="trust known">You know them</span> : <span className="trust">{s.tier === 'fof' ? 'Friend of a friend' : 'New to you'}</span>}</div>
      <div className="flow">You send <Money amount={sendAmt} cur={sendCur} className="big" /><Arrow />you get <Money amount={getAmt} cur={getCur} className="big" /></div>

      <div className="dots" aria-label={`Round ${current} of ${s.rounds}`}>
        {Array.from({ length: s.rounds }, (_, i) => {
          const r = i + 1, finished = steps.filter(x => x.round === r).every(x => x.done_at)
          return <span key={r} className={`dot${finished ? ' done' : r === current ? ' on' : ''}`} />
        })}
        <span>{s.rounds > 1 ? `Round ${current} of ${s.rounds}` : 'One round'}</span>
      </div>
      <div className="meters">
        <div className={sendCur.toLowerCase()}><span className="mute">Sent {fmt(sent, sendCur)} of {fmt(sendAmt, sendCur)}</span>
          <div className="meter"><i style={{ inlineSize: `${(sent / sendAmt) * 100}%` }} /></div></div>
        <div className={getCur.toLowerCase()}><span className="mute">Got {fmt(got, getCur)} of {fmt(getAmt, getCur)}</span>
          <div className="meter"><i style={{ inlineSize: `${(got / getAmt) * 100}%` }} /></div></div>
      </div>

      <div className="now">
        {s.status === 'disputed' ? <p className="wait">Reported. Paused until a community admin looks at it.</p>
          : mineNow ? <>
            <p>{say(mineNow, true)}</p>
            <button className="btn" onClick={() => setDlg({ kind: mineNow.kind, st: mineNow })}>{mineNow.kind === 'send' ? 'I sent it' : 'It arrived'}</button>
          </> : theirsNow ? <p className="wait">{say(theirsNow, false)}</p> : <p className="wait">Nothing to do right now.</p>}
      </div>

      <div className="acts split" style={{ marginBlockStart: 8 }}>
        <button className="link quiet" onClick={() => setAll(!all)}>{done} of {steps.length} steps done · {all ? 'Hide steps' : 'Show all steps'}</button>
        {s.status === 'active' && <span>
          {!anySent && <button className="link quiet" onClick={() => setDlg('cancel')}>Cancel</button>}
          <button className="link quiet" onClick={() => setDlg('report')}>Report a problem</button></span>}
      </div>
      {all && <ol className="steps">{steps.map(st => {
        const m = methodFor(st.currency, s), who = st.actor === me ? 'You' : name
        return <li key={`${st.round}-${st.seq}`} className={st.done_at ? 'done' : ''}>
          <span className="tick">{st.done_at ? '✓' : '·'}</span>
          <span style={{ flex: 1 }}>{s.rounds > 1 && `R${st.round} · `}{who} {st.kind === 'send' ? <>send{who === 'You' ? '' : 's'} <Money amount={st.amount} cur={st.currency} /> by {m}</> : <>confirm{who === 'You' ? '' : 's'} <Money amount={st.amount} cur={st.currency} /> arrived</>}</span>
          {st.receipt_path && <button className="link quiet" onClick={() => viewReceipt(st.receipt_path!)}>Receipt</button>}
        </li>
      })}</ol>}

      {dlg && typeof dlg === 'object' && dlg.kind === 'send' && <SendDialog s={s} st={dlg.st} name={name} handle={handleFor(methodFor(dlg.st.currency, s), dlg.st.currency)} onClose={() => setDlg(null)} />}
      {dlg && typeof dlg === 'object' && dlg.kind === 'confirm' && <ConfirmDialog s={s} st={dlg.st} name={name} onClose={() => setDlg(null)} />}
      {dlg === 'report' && <ReportDialog s={s} onClose={() => setDlg(null)} />}
      {dlg === 'cancel' && <CancelDialog s={s} onClose={() => setDlg(null)} />}
    </article>
  )
}

function SendDialog({ s, st, name, handle, onClose }: { s: Swap; st: Step; name: string; handle?: string; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const { busy, error, run, setError } = useAction()
  const toast = useToast()
  const method = methodFor(st.currency, s)
  const needed = s.tier !== 'circle' && method !== 'Cash'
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
    <Dialog title="Mark as sent" onClose={onClose}>
      <form onSubmit={submit}>
        <p style={{ fontSize: 18 }}><Money amount={st.amount} cur={st.currency} className="big" /> to {name}{method === 'Cash' ? ' in cash' : <> by {method}{handle && <> at <b>{handle}</b></>}</>}</p>
        {method !== 'Cash' && !handle && <p className="mute">{name} hasn't added {method === 'Bank transfer' ? `${st.currency === 'USD' ? 'US' : 'Israeli'} bank` : method} details yet. Ask them directly.</p>}
        {method !== 'Cash' && <>
          <label htmlFor="rc">Receipt screenshot{needed ? '' : ' (optional)'}</label>
          <input id="rc" type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0] || null)} />
          <p className="mute" style={{ marginBlockStart: 6 }}>Only you and {name} can see it.</p></>}
        <ErrorNote error={error} />
        <div className="acts end"><button type="button" className="btn2" onClick={onClose}>Not yet</button><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'I sent it'}</button></div>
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
    <Dialog title="Did it arrive?" onClose={onClose}>
      <p style={{ fontSize: 18 }}><Money amount={st.amount} cur={st.currency} className="big" /> from {name}{method === 'Cash' ? ' in cash' : ` by ${method}`}</p>
      <div className="tip">{method === 'Cash'
        ? `Count the cash before you confirm.`
        : <>Open your own {method === 'Bank transfer' ? 'bank' : method} app and look for it there. <b>Don't go by their screenshot</b>: screenshots are easy to fake.</>}</div>
      <ErrorNote error={error} />
      <div className="acts end"><button className="btn2" onClick={onClose}>Not yet</button><button className="btn" disabled={busy} onClick={ok}>Yes, it arrived</button></div>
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
        <p className="mute">This pauses the swap so nobody sends more, and your community admins see what happened.</p>
        <label htmlFor="rp">What happened?</label>
        <textarea id="rp" rows={4} value={text} onChange={e => setText(e.target.value)} required maxLength={2000} />
        <ErrorNote error={error} />
        <div className="acts end"><button type="button" className="btn2" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || !text.trim()}>Send report</button></div>
      </form>
    </Dialog>
  )
}

function CancelDialog({ s, onClose }: { s: Swap; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const toast = useToast()
  return (
    <Dialog title="Cancel this swap?" onClose={onClose}>
      <p>Nothing has been sent yet, so either of you can back out. The amount goes back on the board.</p>
      <ErrorNote error={error} />
      <div className="acts end"><button className="btn2" onClick={onClose}>Keep it</button>
        <button className="btn" disabled={busy} onClick={() => run(async () => { await rpc('cancel_swap', { p_swap: s.id }); toast('Swap cancelled'); onClose() })}>Cancel swap</button></div>
    </Dialog>
  )
}

/** Once per finished swap: a one-tap thumbs up or down, an optional comment, or dismiss. */
function HowDidItGo({ t, community, onDone }: { t: ToRate; community: string; onDone: () => void }) {
  const [rating, setRating] = useState<'up' | 'down' | null>(null)
  const [comment, setComment] = useState('')
  const [report, setReport] = useState(false)
  const { busy, error, run } = useAction()
  const toast = useToast()
  const send = (r: 'up' | 'down' | null, c = '') => run(async () => {
    await rpc('rate_swap', { p_swap: t.swap_id, p_rating: r, p_comment: c || null })
    if (r) toast('Thanks for telling us')
    onDone()
  })
  return (
    <div className="rate-card" role="group" aria-label={`How did your swap with ${t.other_name} go?`}>
      <button className="x" aria-label="Dismiss" disabled={busy} onClick={() => send(null)}>×</button>
      <b>How did it go with {t.other_name}?</b>
      {!rating ? <div className="thumbs">
        <button className="btn2" aria-label="It went well" onClick={() => setRating('up')}>👍</button>
        <button className="btn2" aria-label="It didn't go well" onClick={() => setRating('down')}>👎</button>
      </div> : <>
        <label htmlFor={`rc-${t.swap_id}`} className="small">{rating === 'up' ? 'Anything to add? (optional)' : 'What went wrong? (optional)'}</label>
        <textarea id={`rc-${t.swap_id}`} rows={2} maxLength={2000} value={comment} onChange={e => setComment(e.target.value)} />
        <div className="acts" style={{ marginBlockStart: 8 }}>
          <button className="btn" disabled={busy} onClick={() => send(rating, comment)}>Send</button>
          {rating === 'down' && <button className="btn2" onClick={() => setReport(true)}>Report {t.other_name}</button>}
        </div>
      </>}
      <p className="small" style={{ marginBlockEnd: 0 }}>Goes to the people who make Zuz{rating === 'down' ? '. To warn the admins, use Report' : ''}.</p>
      <ErrorNote error={error} />
      {report && <ReportPerson person={{ id: t.other_id, name: t.other_name }} community={community} onClose={() => setReport(false)} />}
    </div>
  )
}
