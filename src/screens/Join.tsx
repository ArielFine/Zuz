import { FormEvent, useEffect, useState } from 'react'
import { Profile, supabase } from '../lib'
import { ErrorNote, rpc, useAction, Wordmark } from '../ui'

export function Join({ onDone, suggestedName = '' }: { onDone: () => Promise<void>; suggestedName?: string }) {
  const invite = new URLSearchParams(location.search).get('invite') || ''
  const [mode, setMode] = useState<'join' | 'create'>('join')
  const [code, setCode] = useState(invite)
  const [community, setCommunity] = useState('')
  const [name, setName] = useState(suggestedName)
  const [area, setArea] = useState('')
  const { busy, error, run } = useAction()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (mode === 'join') await rpc('join_community', { p_code: code, p_display_name: name, p_area: area })
      else await rpc('create_community', { p_name: community, p_display_name: name, p_area: area })
      history.replaceState(null, '', location.pathname)
      await onDone() // keeps the button busy until the new profile has loaded
    })
  }

  return (
    <div className="narrow">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 8px' }}>{mode === 'join' ? 'Join your community' : 'Start a community'}</h1>
      <p className="mute">{mode === 'join'
        ? 'Zuz is invite-only. Use the link or code someone in your group shared.'
        : "You'll be its admin: you approve who joins and handle any reported swaps."}</p>
      <form onSubmit={submit}>
        {mode === 'join' ? (<>
          <label htmlFor="code">Invite code</label>
          <input id="code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="8 letters and numbers" required />
        </>) : (<>
          <label htmlFor="cname">Community name</label>
          <input id="cname" value={community} onChange={e => setCommunity(e.target.value)} placeholder="e.g. Baka & Katamon swaps" required />
        </>)}
        <label htmlFor="name">Your name, as neighbours know you</label>
        <input id="name" value={name} onChange={e => setName(e.target.value)} autoComplete="name" required minLength={2} maxLength={40} />
        <label htmlFor="area">Neighbourhood (optional)</label>
        <input id="area" value={area} onChange={e => setArea(e.target.value)} placeholder="e.g. Rechavia" maxLength={60} />
        <ErrorNote error={error} />
        <button className="btn wide" disabled={busy} style={{ marginBlockStart: 20 }}>{mode === 'join' ? 'Ask to join' : 'Create community'}</button>
      </form>
      <div className="acts split" style={{ marginBlockStart: 24 }}>
        {mode === 'join'
          ? <button className="link quiet" onClick={() => setMode('create')}>Start a new community</button>
          : <button className="link quiet" onClick={() => setMode('join')}>I have an invite code</button>}
        <button className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </div>
    </div>
  )
}

export function Waiting({ profile, onCheck }: { profile: Profile; onCheck: () => Promise<void> }) {
  useEffect(() => { const t = setInterval(onCheck, 20000); return () => clearInterval(t) }, [onCheck])
  const banned = profile.role === 'banned'
  return (
    <div className="narrow">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 8px' }}>{banned ? 'Access removed' : 'Almost in'}</h1>
      <p>{banned
        ? 'An admin of this community removed your access. If you think this is a mistake, contact them directly.'
        : `Thanks, ${profile.display_name}. An admin will approve you soon. This page updates on its own.`}</p>
      {!banned && <button className="btn2 wide" onClick={onCheck} style={{ marginBlockStart: 12 }}>Check now</button>}
      <p style={{ marginBlockStart: 24 }}><button className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button></p>
    </div>
  )
}
