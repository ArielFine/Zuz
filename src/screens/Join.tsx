import { FormEvent, useEffect, useState } from 'react'
import { Profile, supabase } from '../lib'
import { ErrorNote, rpc, useAction } from '../ui'

export function Join({ onDone }: { onDone: () => void }) {
  const invite = new URLSearchParams(location.search).get('invite') || ''
  const [mode, setMode] = useState<'join' | 'create'>('join')
  const [code, setCode] = useState(invite)
  const [community, setCommunity] = useState('')
  const [name, setName] = useState('')
  const [area, setArea] = useState('')
  const { busy, error, run } = useAction()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      if (mode === 'join') await rpc('join_community', { p_code: code, p_display_name: name, p_area: area })
      else await rpc('create_community', { p_name: community, p_display_name: name, p_area: area })
      history.replaceState(null, '', location.pathname)
      onDone()
    })
  }

  return (
    <div className="narrow">
      <h1 style={{ color: 'var(--blue)' }}>Welcome</h1>
      <p className="mute">Chalifin is invite-only. Ask someone in your community for the invite link or code.</p>
      <form className="card" onSubmit={submit}>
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
        <button className="p wide" disabled={busy} style={{ marginTop: 16 }}>{mode === 'join' ? 'Ask to join' : 'Create community'}</button>
      </form>
      <p className="mute" style={{ textAlign: 'center' }}>
        {mode === 'join'
          ? <>Setting this up for your group? <button className="g" onClick={() => setMode('create')}>Start a new community</button></>
          : <button className="g" onClick={() => setMode('join')}>I have an invite code</button>}
      </p>
      <p style={{ textAlign: 'center' }}><button className="g" onClick={() => supabase.auth.signOut()}>Sign out</button></p>
    </div>
  )
}

export function Waiting({ profile, onCheck }: { profile: Profile; onCheck: () => void }) {
  useEffect(() => { const t = setInterval(onCheck, 20000); return () => clearInterval(t) }, [onCheck])
  const banned = profile.role === 'banned'
  return (
    <div className="narrow">
      <h1 style={{ color: 'var(--blue)' }}>{banned ? 'Access removed' : 'Almost in'}</h1>
      <div className="card">
        <p style={{ marginTop: 0 }}>
          {banned
            ? 'An admin of this community has removed your access. If you think this is a mistake, contact them directly.'
            : `Thanks, ${profile.display_name}. An admin will approve you shortly. This page updates on its own.`}
        </p>
        {!banned && <button className="s wide" onClick={onCheck}>Check now</button>}
      </div>
      <p style={{ textAlign: 'center' }}><button className="g" onClick={() => supabase.auth.signOut()}>Sign out</button></p>
    </div>
  )
}
