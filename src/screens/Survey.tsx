import { FormEvent, useEffect, useState } from 'react'
import { ErrorNote, rpc, useAction, Wordmark } from '../ui'

const SCALES = [
  ['ease', 'How easy is Zuz to use?', 'Hard', 'Easy'],
  ['trust', 'How safe do you feel swapping on Zuz?', 'Not at all', 'Very'],
  ['looks', 'How do you like the way it looks?', 'Not much', 'A lot'],
] as const

/** The one-time survey. From the email link it works without signing in (token); signed in, it uses the account. */
export default function Survey({ token }: { token: string | null }) {
  const [status, setStatus] = useState<{ valid: boolean; answered: boolean } | null>(null)
  const [a, setA] = useState<Record<string, number | string>>({})
  const [anon, setAnon] = useState(false)
  const [done, setDone] = useState(false)
  const { busy, error, run } = useAction()
  useEffect(() => { run(async () => setStatus(await rpc('survey_status', { p_token: token }))) }, [run, token])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => { await rpc('submit_survey', { p_answers: a, p_token: token, p_anonymous: anon }); setDone(true) })
  }
  const head = <><Wordmark large={!!token} /><h1 style={{ fontSize: 30, marginBlock: '24px 8px' }}>How is Zuz working for you?</h1></>
  if (done || status?.answered) return <section>{head}<p>Thank you! {done ? 'Your answers were sent.' : 'You already answered.'} They help us decide what to build next.</p>
    <a className="btn" href={token ? location.pathname : '#board'}>Open Zuz</a></section>
  if (status && !status.valid) return <section>{head}<p>This survey link isn't valid anymore. If you're a Zuz member, sign in and open the survey from the Me tab.</p>
    <a className="btn" href={location.pathname}>Open Zuz</a></section>
  return (
    <section>
      {head}
      <p className="mute">Five quick questions. Answer as many as you like.</p>
      <form onSubmit={submit} className="survey">
        {SCALES.map(([k, q, lo, hi]) => (
          <fieldset key={k}>
            <legend>{q}</legend>
            <div className="scale" role="radiogroup" aria-label={q}>
              {[1, 2, 3, 4, 5].map(n => <label key={n}><input type="radio" name={k} checked={a[k] === n} onChange={() => setA({ ...a, [k]: n })} /><span>{n}</span></label>)}
            </div>
            <div className="ends small"><span>{lo}</span><span>{hi}</span></div>
          </fieldset>))}
        <fieldset>
          <legend><label htmlFor="sv-missing" style={{ margin: 0 }}>What's missing?</label></legend>
          <textarea id="sv-missing" rows={3} maxLength={1000} value={(a.missing as string) || ''} onChange={e => setA({ ...a, missing: e.target.value })}
            placeholder="A feature, a fix, anything" />
        </fieldset>
        <fieldset>
          <legend>Would you recommend Zuz to a friend?</legend>
          <div className="checks">{(['yes', 'maybe', 'no'] as const).map(v => (
            <label key={v}><input type="radio" name="rec" checked={a.recommend === v} onChange={() => setA({ ...a, recommend: v })} />{v === 'yes' ? 'Yes' : v === 'maybe' ? 'Maybe' : 'No'}</label>))}</div>
        </fieldset>
        <label className="inline"><input type="checkbox" checked={anon} onChange={e => setAnon(e.target.checked)} /> Send anonymously (we won't see your name)</label>
        <ErrorNote error={error} />
        <button className="btn wide" disabled={busy || !status}>{busy ? 'Sending…' : 'Send answers'}</button>
      </form>
    </section>
  )
}
