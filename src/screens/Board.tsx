import { FormEvent, useMemo, useState } from 'react'
import { ago, BoardRow, conv, Currency, fmt, ILS_METHODS, Method, other, Profile, supabase, USD_METHODS } from '../lib'
import { describe, match, parse } from '../search'
import { Avatar, Dialog, ErrorNote, rpc, TrustBadge, useAction, useLive, useToast } from '../ui'

type Scope = 'circle' | 'fof' | 'all'

export default function Board({ me, rate, go }: { me: Profile; rate: number; go: (v: string) => void }) {
  const { data, error, reload } = useLive(() => rpc<BoardRow[]>('list_requests'), ['requests', 'vouches'])
  const [scope, setScope] = useState<Scope>('all')
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [dlg, setDlg] = useState<{ kind: 'take' | 'offer'; row: BoardRow } | { kind: 'post' } | { kind: 'know'; row: BoardRow } | null>(null)
  const query = useMemo(() => parse(q), [q])

  const rows = useMemo(() => {
    let rs = (data || []).filter(r => r.user_id !== me.id && r.remaining > 0)
    if (scope === 'circle') rs = rs.filter(r => r.tier === 'circle')
    if (scope === 'fof') rs = rs.filter(r => r.tier !== 'new')
    if (!query) return rs.map(r => ({ r, why: [] as string[] }))
    return rs.map(r => ({ r, m: match(r, query) }))
      .filter(x => x.m).sort((a, b) => b.m!.score - a.m!.score).map(x => ({ r: x.r, why: x.m!.why }))
  }, [data, scope, query, me.id])

  const search = (e: FormEvent) => { e.preventDefault(); setQ(text) }

  return (
    <div className="grid">
      <section>
        <form className="srch" onSubmit={search} role="search">
          <input aria-label="Search requests" value={text} onChange={e => setText(e.target.value)}
            placeholder="e.g. send me $300 for Bit or cash in Jerusalem" />
          <button className="p">Search</button>
        </form>
        {query && <p className="mute" style={{ margin: '8px 0 0' }}>
          Reading that as: {describe(query) || 'anything'}.{' '}
          <button className="g" onClick={() => { setQ(''); setText('') }}>Clear</button></p>}
        <div className="chips">
          {([['circle', 'My circle'], ['fof', 'Circle + friends of friends'], ['all', 'Whole community']] as const).map(([k, l]) =>
            <button key={k} className="chip" aria-pressed={scope === k} onClick={() => setScope(k)}>{l}</button>)}
          <button className="chip" style={{ marginLeft: 'auto', background: 'var(--red)', color: '#fff', borderColor: 'var(--red)' }}
            onClick={() => setDlg({ kind: 'post' })}>+ Post a request</button>
        </div>
        <ErrorNote error={error} />
        <div className="list">
          {!data && !error && <div className="card empty">Loading…</div>}
          {data && rows.map(({ r, why }) => (
            <article className="card post" key={r.id}>
              <Avatar id={r.user_id} name={r.display_name} />
              <div>
                <div className="who">
                  <b>{r.display_name}</b>
                  <TrustBadge tier={r.tier} mutuals={r.mutuals} completed={r.completed} />
                  <span className="mute">{r.area ? `${r.area} · ` : ''}{ago(r.created_at)}</span>
                </div>
                <div className="amt">Wants <em>{fmt(r.remaining, r.want)}</em></div>
                <div className="mute">
                  Gives {fmt(conv(r.remaining, r.want, r.rate), other(r.want))} at ₪{r.rate}
                  {r.remaining < r.amount && ` · ${fmt(r.amount - r.remaining, r.want)} of ${fmt(r.amount, r.want)} already filled`}
                </div>
                {r.remaining < r.amount && <div className="bar"><i style={{ width: `${(1 - r.remaining / r.amount) * 100}%` }} /></div>}
                {r.note && <p style={{ margin: '8px 0 0' }}>{r.note}</p>}
                <div className="tags">
                  <span className="tag">$ by {r.usd_methods.join(' or ')}</span>
                  <span className="tag">₪ by {r.ils_methods.join(' or ')}</span>
                  {r.visibility === 'circle' && <span className="tag">Circle only</span>}
                </div>
                {why.length > 0 && <div className="why">Matches: {why.join(' · ')}</div>}
              </div>
              <div className="acts">
                <button className="p" onClick={() => setDlg({ kind: 'take', row: r })}>Take all {fmt(r.remaining, r.want)}</button>
                <button className="s" onClick={() => setDlg({ kind: 'offer', row: r })}>Offer part</button>
                {r.tier !== 'circle' && <button className="g" onClick={() => setDlg({ kind: 'know', row: r })}>I know them</button>}
              </div>
            </article>
          ))}
          {data && !rows.length && (
            <div className="card empty">
              {data.filter(r => r.user_id !== me.id).length ? 'Nothing matches here.' : 'No open requests yet. Be the first to post one.'}
              {scope !== 'all' && <> <button className="g" onClick={() => setScope('all')}>Search the whole community</button></>}
            </div>
          )}
        </div>
      </section>
      <aside><SafetyCard /></aside>

      {dlg?.kind === 'post' && <PostDialog me={me} rate={rate} onClose={() => setDlg(null)} onDone={() => { setDlg(null); go('swaps') }} />}
      {(dlg?.kind === 'take' || dlg?.kind === 'offer') &&
        <OfferDialog row={dlg.row} all={dlg.kind === 'take'} onClose={() => setDlg(null)}
          onStarted={() => { setDlg(null); go('swaps') }} onOffered={() => { setDlg(null); reload() }} />}
      {dlg?.kind === 'know' && <KnowDialog me={me} row={dlg.row} onClose={() => setDlg(null)} />}
    </div>
  )
}

export function SafetyCard() {
  return (<>
    <div className="card">
      <h2>How a swap stays safe</h2>
      <div className="tier"><span className="badge b-circle">Circle</span><div>People you marked "I know them". One round: each side ticks Sent and Received.</div></div>
      <div className="tier"><span className="badge b-fof">Friend of friend</span><div>Someone in your circle knows them. <b>2 rounds</b>, with the mutual friends named.</div></div>
      <div className="tier"><span className="badge b-new">Not connected</span><div><b>3 small rounds</b>, and the less-trusted side sends first. Capped at $250 until both of you have 3 finished swaps.</div></div>
      <p className="mute" style={{ margin: '10px 0 0' }}>Outside your circle, every "Sent" needs a receipt. "Received" means you checked your own bank or Bit app, never their screenshot. Cash is always one face-to-face round.</p>
    </div>
    <div className="card">
      <h3>The app never holds your money</h3>
      <p className="mute" style={{ margin: 0 }}>Payments go straight between you by Zelle, Bit, bank or cash. Splitting into rounds means you never have more than one round's worth out at a time.</p>
    </div>
  </>)
}

function PostDialog({ me, rate, onClose, onDone }: { me: Profile; rate: number; onClose: () => void; onDone: () => void }) {
  const [want, setWant] = useState<Currency>('ILS')
  const [amount, setAmount] = useState('1000')
  const [myRate, setMyRate] = useState(rate.toFixed(2))
  const [usdM, setUsdM] = useState<Method[]>(['Zelle'])
  const [ilsM, setIlsM] = useState<Method[]>(['Bit'])
  const [area, setArea] = useState(me.area || '')
  const [note, setNote] = useState('')
  const [vis, setVis] = useState<'all' | 'circle'>('all')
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
      toast('Request posted')
      onDone()
    })
  }
  return (
    <Dialog title="Post a request" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="row">
          <div><label htmlFor="nw">I want</label>
            <select id="nw" value={want} onChange={e => setWant(e.target.value as Currency)}>
              <option value="ILS">Shekels</option><option value="USD">Dollars</option></select></div>
          <div><label htmlFor="na">Amount</label>
            <input id="na" type="number" inputMode="decimal" min="1" step="any" value={amount} onChange={e => setAmount(e.target.value)} /></div>
        </div>
        <label htmlFor="nr">Rate (shekels per dollar)</label>
        <input id="nr" type="number" inputMode="decimal" step="0.01" min="1" max="10" value={myRate} onChange={e => setMyRate(e.target.value)} />
        <p className="mute" style={{ margin: '6px 0 0' }}>Today's mid-market rate is ₪{rate.toFixed(3)}. You'd give {a > 0 && r > 0 ? fmt(conv(a, want, r), other(want)) : '…'}.</p>
        <MethodPicks label={want === 'USD' ? 'You can receive dollars by' : 'You can send dollars by'} all={USD_METHODS} value={usdM} set={setUsdM} />
        <MethodPicks label={want === 'ILS' ? 'You can receive shekels by' : 'You can send shekels by'} all={ILS_METHODS} value={ilsM} set={setIlsM} />
        <div className="row">
          <div><label htmlFor="narea">Area</label><input id="narea" value={area} onChange={e => setArea(e.target.value)} maxLength={60} /></div>
          <div><label htmlFor="nv">Who sees it</label>
            <select id="nv" value={vis} onChange={e => setVis(e.target.value as 'all' | 'circle')}>
              <option value="all">Whole community</option><option value="circle">My circle only</option></select></div>
        </div>
        <label htmlFor="nn">Note (optional)</label>
        <input id="nn" value={note} onChange={e => setNote(e.target.value)} maxLength={280} placeholder="e.g. need it by Thursday" />
        <ErrorNote error={error} />
        <div className="dlgacts"><button type="button" className="s" onClick={onClose}>Cancel</button><button className="p" disabled={busy}>Post</button></div>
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
  const allCash = usdM === 'Cash' && ilsM === 'Cash'
  const [msg, setMsg] = useState('')
  const { busy, error, run } = useAction()
  const toast = useToast()
  const usd = row.want === 'USD' ? amount : conv(amount, row.want, row.rate)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (all) { await rpc('take_request', { p_request: row.id, p_usd: usdM, p_ils: ilsM }); toast('Swap started'); onStarted() }
      else { await rpc('make_offer', { p_request: row.id, p_amount: amount, p_usd: usdM, p_ils: ilsM, p_message: msg }); toast(`Offer sent to ${row.display_name}`); onOffered() }
    })
  }
  return (
    <Dialog title={all ? `Take ${row.display_name}'s request` : `Offer part of ${row.display_name}'s request`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="mute" style={{ marginTop: 0 }}>They want {fmt(row.remaining, row.want)} and give {row.want === 'USD' ? 'shekels' : 'dollars'} at ₪{row.rate}.</p>
        {!all && <>
          <label htmlFor="oa">You send them</label>
          <input type="range" id="oa" min={step} max={row.remaining} step={step} value={amount} onChange={e => setAmount(Number(e.target.value))} />
          <input aria-label="Amount" type="number" inputMode="decimal" min={1} max={row.remaining} step="any" value={amount}
            onChange={e => setAmount(Math.min(row.remaining, Number(e.target.value)))} style={{ marginTop: 8 }} />
        </>}
        <div className="amt">{fmt(amount, row.want)} → you get {fmt(conv(amount, row.want, row.rate), other(row.want))}</div>
        <div className="row">
          <div><label htmlFor="ou">Dollars go by</label>
            <select id="ou" value={usdM} onChange={e => setUsdM(e.target.value as Method)}>{row.usd_methods.map(m => <option key={m}>{m}</option>)}</select></div>
          <div><label htmlFor="oi">Shekels go by</label>
            <select id="oi" value={ilsM} onChange={e => setIlsM(e.target.value as Method)}>{row.ils_methods.map(m => <option key={m}>{m}</option>)}</select></div>
        </div>
        {!all && <><label htmlFor="omsg">Note (optional)</label><input id="omsg" value={msg} onChange={e => setMsg(e.target.value)} maxLength={280} placeholder="e.g. can send tonight" /></>}
        {row.tier === 'new' && usd > 250 && <div className="note">Swaps with someone outside your circle are capped at $250 until you've both finished 3 swaps. If either of you is new, offer a smaller part.</div>}
        {row.tier !== 'circle' && !allCash && <div className="note">This swap will run in {row.tier === 'fof' ? 2 : 3} rounds so neither of you has much out at once.</div>}
        <ErrorNote error={error} />
        <div className="dlgacts"><button type="button" className="s" onClick={onClose}>Cancel</button>
          <button className="p" disabled={busy || amount <= 0}>{all ? 'Start swap' : 'Send offer'}</button></div>
      </form>
    </Dialog>
  )
}

function MethodPicks({ label, all, value, set }: { label: string; all: Method[]; value: Method[]; set: (m: Method[]) => void }) {
  return (<>
    <label>{label}</label>
    <div className="checks">{all.map(m => (
      <label key={m}><input type="checkbox" checked={value.includes(m)}
        onChange={e => set(e.target.checked ? [...value, m] : value.filter(x => x !== m))} />{m}</label>))}</div>
  </>)
}

function KnowDialog({ me, row, onClose }: { me: Profile; row: BoardRow; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const toast = useToast()
  const add = () => run(async () => {
    const { error } = await supabase.from('vouches').insert({ voucher: me.id, vouchee: row.user_id })
    if (error) throw error
    toast(`${row.display_name} added to your circle`); onClose()
  })
  return (
    <Dialog title={`Do you know ${row.display_name}?`} onClose={onClose}>
      <p style={{ marginTop: 0 }}>Only add people you actually know and would hand cash to. Your swaps with them skip the safety rounds, and people who trust you will see them as a friend of a friend.</p>
      <ErrorNote error={error} />
      <div className="dlgacts"><button className="s" onClick={onClose}>Cancel</button><button className="p" disabled={busy} onClick={add}>Yes, I know them</button></div>
    </Dialog>
  )
}
