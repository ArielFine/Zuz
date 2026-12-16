import { FormEvent, useMemo, useState } from 'react'
import { ago, BoardRow, conv, Currency, fmt, ILS_METHODS, Method, other, Profile, supabase, USD_METHODS } from '../lib'
import { match, parse } from '../search'
import { Arrow, Dialog, ErrorNote, HowTrust, Initial, Money, rpc, ShareButton, Trust, useAction, useGate, useLive, useToast } from '../ui'

const sym = (c: Currency) => (c === 'USD' ? '$' : '₪')
const round = (n: number, c: Currency) => String(Math.round(n * (c === 'USD' ? 100 : 1)) / (c === 'USD' ? 100 : 1))
const cap = (s: string) => s.replace(/\b\w/g, c => c.toUpperCase())

export default function Board({ me, rate, go }: { me: Profile; rate: number; go: (v: string) => void }) {
  const { data, error, reload } = useLive(() => rpc<BoardRow[]>('list_requests', { p_community: me.community_id }), ['requests', 'vouches'], [me.community_id])
  const [have, setHave] = useState<Currency>('ILS')
  const [haveAmt, setHaveAmt] = useState('')
  const [wantAmt, setWantAmt] = useState('')
  const [text, setText] = useState('')
  const [scope, setScope] = useState<'circle' | 'all'>('all')
  const [turned, setTurned] = useState(false)
  const [open, setOpen] = useState<BoardRow | null>(null)
  const [dlg, setDlg] = useState<{ kind: 'take' | 'offer'; row: BoardRow } | 'post' | 'how' | null>(null)
  const want = other(have)
  const { gate } = useGate()

  // Typing in one amount fills the other at today's rate.
  const setFromHave = (v: string, c = have) => { setHaveAmt(v); setWantAmt(Number(v) > 0 ? round(conv(Number(v), c, rate), other(c)) : '') }
  const setFromWant = (v: string, c = have) => { setWantAmt(v); setHaveAmt(Number(v) > 0 ? round(conv(Number(v), other(c), rate), c) : '') }
  const flip = () => { setHave(want); setHaveAmt(wantAmt); setWantAmt(haveAmt); setTurned(!turned) }

  // Plain language still works: "send me $300 for Bit in Katamon" sets the direction and amount.
  const onText = (v: string) => {
    setText(v)
    const p = parse(v)
    if (!p?.cur) return                       // just a method or a place: leave the direction alone
    const h = p.want ? other(p.want) : have
    if (h !== have) { setHave(h); setTurned(!turned) }
    if (p.amount) (p.cur === h ? setFromHave : setFromWant)(String(p.amount), h)
  }

  const extras = useMemo(() => parse(text), [text])
  const active = Number(haveAmt) > 0 || text.trim() !== ''
  const rows = useMemo(() => {
    let rs = (data || []).filter(r => r.user_id !== me.id && r.remaining > 0)
    if (scope === 'circle') rs = rs.filter(r => r.tier === 'circle')
    if (!active) return rs.map(r => ({ r, why: [] as string[] }))
    const q = { amount: Number(haveAmt) || null, cur: have, want, methods: extras?.methods || [], area: extras?.area || null }
    return rs.map(r => ({ r, m: match(r, q) })).filter(x => x.m)
      .sort((a, b) => b.m!.score - a.m!.score).map(x => ({ r: x.r, why: x.m!.why.filter(w => !w.startsWith('they give')) }))
  }, [data, scope, active, haveAmt, have, want, extras, me.id])

  const draft = {
    want, amount: wantAmt,
    usd: (extras?.methods || []).filter(m => USD_METHODS.includes(m)),
    ils: (extras?.methods || []).filter(m => ILS_METHODS.includes(m)),
    area: extras?.area ? cap(extras.area) : me.area || '',
    vis: scope,
  }

  return (
    <>
      <div className="box">
        <div className="legs">
          <label className="leg" style={{ margin: 0 }}>
            <span>I have</span>
            <div className={`amt ${have.toLowerCase()}`}><b>{sym(have)}</b>
              <input id="have" inputMode="decimal" placeholder="0" value={haveAmt} onChange={e => setFromHave(e.target.value.replace(/[^\d.]/g, ''))} aria-label={`Amount I have, in ${have === 'USD' ? 'dollars' : 'shekels'}`} /></div>
          </label>
          <button className={`flip${turned ? ' turned' : ''}`} onClick={flip} aria-label={`Switch: I have ${want === 'USD' ? 'dollars' : 'shekels'}`}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4" /></svg>
          </button>
          <label className="leg" style={{ margin: 0 }}>
            <span>I want</span>
            <div className={`amt ${want.toLowerCase()}`}><b>{sym(want)}</b>
              <input id="want" inputMode="decimal" placeholder="0" value={wantAmt} onChange={e => setFromWant(e.target.value.replace(/[^\d.]/g, ''))} aria-label={`Amount I want, in ${want === 'USD' ? 'dollars' : 'shekels'}`} /></div>
          </label>
        </div>
        <input className="extra" id="extra" value={text} onChange={e => onText(e.target.value)}
          placeholder="Bit, Katamon, or type a sentence" aria-label="Method, area or a sentence" />
        <div className="under">
          <div className="seg" role="group" aria-label="Search in">
            <span className="mute" style={{ alignSelf: 'center', paddingInline: '8px 4px' }}>Search in</span>
            <button aria-pressed={scope === 'circle'} onClick={() => setScope('circle')}>My circle</button>
            <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>Everyone</button>
          </div>
          <button className="link quiet" onClick={() => setDlg('how')}>How trust works</button>
        </div>
      </div>

      <div className="listhead">
        <h2>{active ? (rows.length ? 'Matches' : 'No matches yet') : 'Open requests'}</h2>
        <ShareButton />
      </div>
      <ErrorNote error={error} />
      {!data && !error && <p className="empty">Loading…</p>}
      {data && rows.length > 0 && <ul className="rows">{rows.map(({ r, why }) => (
        <li key={r.id}>
          <div className="req" role="button" tabIndex={0} onClick={() => setOpen(r)} onKeyDown={e => e.key === 'Enter' && setOpen(r)}>
            <Initial name={r.display_name} />
            <div>
              <div className="who"><b>{r.display_name}</b><Trust tier={r.tier} mutuals={r.mutuals} completed={r.completed} /></div>
              <div><Money amount={r.remaining} cur={r.want} className="big" /> <span className="gives">for <Money amount={conv(r.remaining, r.want, r.rate)} cur={other(r.want)} /></span></div>
              <div className="small">$ {r.usd_methods.join('/')} · ₪ {r.ils_methods.join('/')}{r.area ? ` · ${r.area}` : ''} · {ago(r.created_at)}{why.length ? ` · ${why.join(', ')}` : ''}</div>
            </div>
            <span className="pill">Swap</span>
          </div>
        </li>))}</ul>}
      {data && !rows.length && (
        <div className="empty">
          <p>{active ? `No one is offering ${want === 'USD' ? 'dollars' : 'shekels'} for that${scope === 'circle' ? ' in your circle' : ''} right now.`
            : scope === 'circle' ? 'No one in your circle has an open request.' : 'No open requests yet.'}</p>
          {scope === 'circle' && <button className="link" onClick={() => setScope('all')}>Search everyone</button>}
        </div>)}
      {data && (active || !rows.length) && <div className="acts" style={{ justifyContent: 'center' }}>
        <button className={rows.length ? 'link' : 'btn'} onClick={() => gate(() => setDlg('post'))}>Post this as a request</button></div>}
      {data && !active && rows.length > 0 && <p className="mute" style={{ textAlign: 'center', marginBlockStart: 16 }}>Fill in the box above to find a match or post your own.</p>}

      {open && <Details row={open} onClose={() => setOpen(null)} onPick={k => { const row = open; setOpen(null); gate(() => setDlg({ kind: k, row })) }} me={me} />}
      {dlg === 'how' && <HowTrust onClose={() => setDlg(null)} />}
      {dlg === 'post' && <PostDialog me={me} rate={rate} draft={draft} onClose={() => setDlg(null)} onDone={() => { setDlg(null); go('swaps') }} />}
      {dlg && typeof dlg === 'object' && <OfferDialog row={dlg.row} all={dlg.kind === 'take'} onClose={() => setDlg(null)}
        onStarted={() => { setDlg(null); go('swaps') }} onOffered={() => { setDlg(null); reload() }} />}
    </>
  )
}

function Details({ row: r, me, onClose, onPick }: { row: BoardRow; me: Profile; onClose: () => void; onPick: (k: 'take' | 'offer') => void }) {
  const [know, setKnow] = useState(false)
  const act = useAction()
  const toast = useToast()
  const { blocked, ask } = useGate()
  const vouch = () => act.run(async () => {
    const { error } = await supabase.from('vouches').insert({ voucher: me.id, vouchee: r.user_id })
    if (error) throw error
    toast(`${r.display_name} is in your circle now`); onClose()
  })
  return (
    <Dialog title={r.display_name} onClose={onClose}>
      <Trust tier={r.tier} mutuals={r.mutuals} completed={r.completed} />
      <div className="flow" style={{ fontSize: 17, marginBlock: 16 }}>
        <span>Wants</span><Money amount={r.remaining} cur={r.want} className="big" /><Arrow />
        <span>gives</span><Money amount={conv(r.remaining, r.want, r.rate)} cur={other(r.want)} className="big" />
      </div>
      <p className="mute">At ₪{r.rate} per dollar · dollars by {r.usd_methods.join(' or ')} · shekels by {r.ils_methods.join(' or ')}{r.area ? ` · ${r.area}` : ''}
        {r.remaining < r.amount && <> · {fmt(r.amount - r.remaining, r.want)} of {fmt(r.amount, r.want)} already matched</>}</p>
      {r.note && <p>"{r.note}"</p>}
      {r.visibility === 'circle' && <p className="mute">Only their circle can see this.</p>}
      <div className="acts">
        <button className="btn" onClick={() => onPick('take')}>Take all <Money amount={r.remaining} cur={r.want} className="" /></button>
        <button className="btn2" onClick={() => onPick('offer')}>Offer part</button>
      </div>
      {r.tier !== 'circle' && (!know
        ? <p style={{ marginBlockStart: 18 }}><button className="link quiet" onClick={() => blocked ? (onClose(), ask()) : setKnow(true)}>I know {r.display_name}</button></p>
        : <div className="tip">Only add people you'd hand cash to in person. Swaps with them skip the safety rounds, and people who know you will see them as a friend of a friend.
            <div className="acts"><button className="btn2" disabled={act.busy} onClick={vouch}>Yes, add to my circle</button></div></div>)}
      <ErrorNote error={act.error} />
    </Dialog>
  )
}

function Picks({ label, all, value, set }: { label: string; all: Method[]; value: Method[]; set: (m: Method[]) => void }) {
  return (<>
    <label>{label}</label>
    <div className="checks">{all.map(m => (
      <label key={m}><input type="checkbox" checked={value.includes(m)}
        onChange={e => set(e.target.checked ? [...value, m] : value.filter(x => x !== m))} />{m}</label>))}</div>
  </>)
}

interface Draft { want: Currency; amount: string; usd: Method[]; ils: Method[]; area: string; vis: 'circle' | 'all' }

function PostDialog({ me, rate, draft, onClose, onDone }: { me: Profile; rate: number; draft: Draft; onClose: () => void; onDone: () => void }) {
  const [want, setWant] = useState<Currency>(draft.want)
  const [amount, setAmount] = useState(draft.amount || '')
  const [myRate, setMyRate] = useState(rate.toFixed(2))
  const [usdM, setUsdM] = useState<Method[]>(draft.usd.length ? draft.usd : ['Zelle'])
  const [ilsM, setIlsM] = useState<Method[]>(draft.ils.length ? draft.ils : ['Bit'])
  const [area, setArea] = useState(draft.area)
  const [note, setNote] = useState('')
  const [vis, setVis] = useState(draft.vis)
  const { busy, error, run, setError } = useAction()
  const toast = useToast()
  const a = Number(amount), r = Number(myRate)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!(a > 0)) { setError('Add an amount'); return }
    if (!usdM.length || !ilsM.length) { setError('Pick at least one way for the dollars and one for the shekels'); return }
    run(async () => {
      const { error } = await supabase.from('requests').insert({
        community_id: me.community_id, user_id: me.id, want, amount: a, rate: r, usd_methods: usdM, ils_methods: ilsM,
        area: area.trim() || null, note: note.trim() || null, visibility: vis,
      })
      if (error) throw error
      toast('Request posted'); onDone()
    })
  }
  return (
    <Dialog title="Post a request" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="row2">
          <div><label htmlFor="nw">I want</label>
            <select id="nw" value={want} onChange={e => setWant(e.target.value as Currency)}><option value="ILS">Shekels ₪</option><option value="USD">Dollars $</option></select></div>
          <div><label htmlFor="na">Amount</label>
            <input id="na" className={want.toLowerCase()} type="number" inputMode="decimal" min="1" step="any" value={amount} onChange={e => setAmount(e.target.value)} style={{ fontWeight: 600 }} /></div>
        </div>
        <label htmlFor="nr">Rate, shekels per dollar</label>
        <input id="nr" type="number" inputMode="decimal" step="0.01" min="1" max="10" value={myRate} onChange={e => setMyRate(e.target.value)} />
        <p className="mute" style={{ marginBlockStart: 6 }}>Today's mid-market rate is ₪{rate.toFixed(3)}.
          {a > 0 && r > 0 && <> You'd give <Money amount={conv(a, want, r)} cur={other(want)} />.</>}</p>
        <Picks label={`Dollars ${want === 'USD' ? 'to you' : 'from you'} by`} all={USD_METHODS} value={usdM} set={setUsdM} />
        <Picks label={`Shekels ${want === 'ILS' ? 'to you' : 'from you'} by`} all={ILS_METHODS} value={ilsM} set={setIlsM} />
        <div className="row2">
          <div><label htmlFor="narea">Area</label><input id="narea" value={area} onChange={e => setArea(e.target.value)} maxLength={60} /></div>
          <div><label htmlFor="nv">Who sees it</label>
            <select id="nv" value={vis} onChange={e => setVis(e.target.value as 'all' | 'circle')}><option value="all">Everyone</option><option value="circle">My circle</option></select></div>
        </div>
        <label htmlFor="nn">Note (optional)</label>
        <input id="nn" value={note} onChange={e => setNote(e.target.value)} maxLength={280} placeholder="e.g. need it by Thursday" />
        <ErrorNote error={error} />
        <div className="acts end"><button type="button" className="btn2" onClick={onClose}>Cancel</button><button className="btn" disabled={busy}>Post request</button></div>
      </form>
    </Dialog>
  )
}

function OfferDialog({ row, all, onClose, onStarted, onOffered }:
  { row: BoardRow; all: boolean; onClose: () => void; onStarted: () => void; onOffered: () => void }) {
  const step = row.want === 'USD' ? 10 : 50
  const [amount, setAmount] = useState(all ? row.remaining : Math.max(step, Math.round(row.remaining / 2 / step) * step))
  const [usdM, setUsdM] = useState<Method>(row.usd_methods[0])
  const [ilsM, setIlsM] = useState<Method>(row.ils_methods[0])
  const [msg, setMsg] = useState('')
  const { busy, error, run } = useAction()
  const toast = useToast()
  const usd = row.want === 'USD' ? amount : conv(amount, row.want, row.rate)
  const allCash = usdM === 'Cash' && ilsM === 'Cash'
  const rounds = row.tier === 'fof' ? 2 : 3

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (all) { await rpc('take_request', { p_request: row.id, p_usd: usdM, p_ils: ilsM }); toast('Swap started'); onStarted() }
      else { await rpc('make_offer', { p_request: row.id, p_amount: amount, p_usd: usdM, p_ils: ilsM, p_message: msg }); toast(`Offer sent to ${row.display_name}`); onOffered() }
    })
  }
  return (
    <Dialog title={all ? `Swap with ${row.display_name}` : `Offer ${row.display_name} part`} onClose={onClose}>
      <form onSubmit={submit}>
        {!all && <>
          <label htmlFor="oa">How much of their <Money amount={row.remaining} cur={row.want} /> you'll send</label>
          <input type="range" id="oa" min={step} max={row.remaining} step={step} value={amount} onChange={e => setAmount(Number(e.target.value))} style={{ accentColor: `var(--${row.want.toLowerCase()})`, border: 0, background: 'none', padding: 0 }} />
        </>}
        <div className="flow" style={{ fontSize: 17, marginBlock: 14 }}>
          <span>You send</span><Money amount={amount} cur={row.want} className="big" /><Arrow />
          <span>you get</span><Money amount={conv(amount, row.want, row.rate)} cur={other(row.want)} className="big" />
        </div>
        <div className="row2">
          <div><label htmlFor="ou">Dollars go by</label>
            <select id="ou" value={usdM} onChange={e => setUsdM(e.target.value as Method)}>{row.usd_methods.map(m => <option key={m}>{m}</option>)}</select></div>
          <div><label htmlFor="oi">Shekels go by</label>
            <select id="oi" value={ilsM} onChange={e => setIlsM(e.target.value as Method)}>{row.ils_methods.map(m => <option key={m}>{m}</option>)}</select></div>
        </div>
        {!all && <><label htmlFor="omsg">Note (optional)</label><input id="omsg" value={msg} onChange={e => setMsg(e.target.value)} maxLength={280} placeholder="e.g. can send tonight" /></>}
        {row.tier !== 'circle' && !allCash && <div className="tip">
          You don't know each other yet, so this swap runs in <b>{rounds} small rounds</b> of about <Money amount={amount / rounds} cur={row.want} /> each.
          Whoever is newer sends first, and each payment is confirmed before the next. You'll never have more than one round's worth out.</div>}
        {row.tier !== 'circle' && allCash && <div className="tip">All cash: meet somewhere public and count it together.</div>}
        {row.tier === 'new' && usd > 250 && <div className="tip">Swaps with someone new are capped at $250 until you've both finished 3 swaps. If either of you is new, offer a smaller part.</div>}
        <ErrorNote error={error} />
        <div className="acts end"><button type="button" className="btn2" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || amount <= 0}>{all ? 'Start swap' : 'Send offer'}</button></div>
      </form>
    </Dialog>
  )
}
