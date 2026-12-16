import { useEffect, useState } from 'react'
import { errText, SITE_URL } from '../lib'
import { ErrorNote, rpc, Wordmark } from '../ui'

const WHAT: Record<string, string> = {
  daily: 'the daily update', swaps: 'swap emails', admin: 'admin alerts', surveys: 'survey emails', weekly: 'the weekly report', all: 'any emails from Zuz',
}

/** Opened from the link at the bottom of every email. No sign-in needed: the link's token is enough. */
export default function Unsubscribe() {
  const q = new URLSearchParams(location.search)
  const token = q.get('unsubscribe') || ''
  const list = WHAT[q.get('list') || ''] ? q.get('list')! : 'all'
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = async (want: boolean) => {
    setBusy(true); setError(null)
    try { await rpc('unsubscribe', { p_token: token, p_list: list, p_on: want }); setOn(want) }
    catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  useEffect(() => { set(false) }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="narrow unsub">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 10px' }}>
        {on === null ? (error ? "That didn't work" : 'One moment…') : on ? "You're back on" : "You're unsubscribed"}</h1>
      {on === false && <p>You won't get {WHAT[list]} anymore. You can change this any time on the Me tab.</p>}
      {on === true && <p>You'll get {WHAT[list]} again.</p>}
      <ErrorNote error={error} />
      <div className="acts" style={{ justifyContent: 'center' }}>
        {on === false && <button className="btn2" disabled={busy} onClick={() => set(true)}>Undo</button>}
        <a className="btn" href={(SITE_URL || location.origin) + '/'} style={{ display: 'inline-grid', placeItems: 'center', minBlockSize: 44, paddingInline: 20, borderRadius: 999, textDecoration: 'none', fontWeight: 500 }}>Open Zuz</a>
      </div>
    </div>
  )
}
