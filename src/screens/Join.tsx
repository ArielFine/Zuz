import { FormEvent, useState } from 'react'
import { Profile, supabase } from '../lib'
import { ErrorNote, rpc, useAction, Wordmark } from '../ui'
import Browse from './Browse'

/** Join with an invite code, start a community, or browse listed ones. */
export function Join({ onDone, suggestedName = '', hasProfile = false, onCancel }:
  { onDone: () => Promise<void>; suggestedName?: string; hasProfile?: boolean; onCancel?: () => void }) {
  const invite = new URLSearchParams(location.search).get('invite') || ''
  const [mode, setMode] = useState<'join' | 'create' | 'browse'>('join')
  const [code, setCode] = useState(invite)
  const [community, setCommunity] = useState('')
  const [name, setName] = useState(suggestedName)
  const [area, setArea] = useState('')
  const { busy, error, run } = useAction()

  const done = async (id: string) => {
    localStorage.setItem('zuz.community', id)   // open the community just joined
    history.replaceState(null, '', location.pathname)
    await onDone() // keeps the button busy until the new membership has loaded
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => done(mode === 'join'
      ? await rpc<string>('join_community', { p_code: code, p_display_name: name, p_area: area })
      : await rpc<string>('create_community', { p_name: community, p_display_name: name, p_area: area })))
  }

  if (mode === 'browse') return (
    <div className="narrow">
      <Wordmark large />
      <Browse members={[]} needName={!hasProfile} suggestedName={name} onJoined={done} />
      <p style={{ marginBlockStart: 24 }}><button className="link quiet" onClick={() => setMode('join')}>Back</button></p>
    </div>
  )

  return (
    <div className="narrow">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 8px' }}>{mode === 'join' ? 'Join a community' : 'Start a community'}</h1>
      <p className="mute">{mode === 'join'
        ? 'Use the invite link or code someone in your group shared. You can look around straight away; an admin approves you before your first swap.'
        : "You'll be its admin: you approve who joins and handle any reported swaps."}</p>
      <form onSubmit={submit}>
        {mode === 'join' ? (<>
          <label htmlFor="code">Invite code</label>
          <input id="code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="8 letters and numbers" required />
        </>) : (<>
          <label htmlFor="cname">Community name</label>
          <input id="cname" value={community} onChange={e => setCommunity(e.target.value)} placeholder="e.g. Baka & Katamon swaps" required />
        </>)}
        {!hasProfile && <>
          <label htmlFor="name">Your name, as neighbours know you</label>
          <input id="name" value={name} onChange={e => setName(e.target.value)} autoComplete="name" required minLength={2} maxLength={40} />
          <label htmlFor="area">Neighbourhood (optional)</label>
          <input id="area" value={area} onChange={e => setArea(e.target.value)} placeholder="e.g. Rechavia" maxLength={60} />
        </>}
        <ErrorNote error={error} />
        <button className="btn wide" disabled={busy} style={{ marginBlockStart: 20 }}>{mode === 'join' ? 'Join' : 'Create community'}</button>
      </form>
      <div className="acts split" style={{ marginBlockStart: 24, flexWrap: 'wrap' }}>
        {mode === 'join'
          ? <button className="link quiet" onClick={() => setMode('create')}>Start a new community</button>
          : <button className="link quiet" onClick={() => setMode('join')}>I have an invite code</button>}
        <button className="link quiet" onClick={() => setMode('browse')}>Browse communities</button>
        {onCancel
          ? <button className="link quiet" onClick={onCancel}>Back to Zuz</button>
          : <button className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button>}
      </div>
    </div>
  )
}

export function Waiting({ profile }: { profile: Profile; onCheck: () => Promise<void> }) {
  return (
    <div className="narrow">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 8px' }}>Access removed</h1>
      <p>An admin removed {profile.display_name}'s access. If you think this is a mistake, contact them directly.</p>
      <p style={{ marginBlockStart: 24 }}><button className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button></p>
    </div>
  )
}
