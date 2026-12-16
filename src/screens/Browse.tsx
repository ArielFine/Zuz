import { useEffect, useState } from 'react'
import { Membership } from '../lib'
import { ErrorNote, rpc, useAction } from '../ui'

interface Listed { id: string; name: string; description: string | null; members: number; my_role: string | null }

/** Listed communities. Joining one from here puts you in as unverified, seeing nothing until approved. */
export default function Browse({ members, onJoined, needName = false, suggestedName = '' }:
  { members: Membership[]; onJoined: (id: string) => Promise<void>; needName?: boolean; suggestedName?: string }) {
  const [list, setList] = useState<Listed[] | null>(null)
  const [name, setName] = useState(suggestedName)
  const [area, setArea] = useState('')
  const { busy, error, run } = useAction()
  useEffect(() => { run(async () => setList(await rpc<Listed[]>('browse_communities'))) }, [run])
  const join = (c: Listed) => run(async () => {
    await rpc('join_listed', { p_community: c.id, p_display_name: needName ? name : null, p_area: needName ? area : null })
    await onJoined(c.id)
  })
  const mine = new Set(members.map(m => m.community_id))
  return (<>
    <h1 style={{ fontSize: 30, marginBlock: '24px 8px' }}>Browse communities</h1>
    <p className="mute">Communities whose admins chose to be listed. When you ask to join, an admin approves you first.
      Until then you won't see the board or who's in it, and they only see your name.</p>
    {needName && <>
      <label htmlFor="bname">Your name, as neighbours know you</label>
      <input id="bname" value={name} onChange={e => setName(e.target.value)} autoComplete="name" minLength={2} maxLength={40} />
      <label htmlFor="barea">Neighbourhood (optional)</label>
      <input id="barea" value={area} onChange={e => setArea(e.target.value)} maxLength={60} />
    </>}
    <ErrorNote error={error} />
    {!list && !error && <p className="empty">Loading…</p>}
    {list && !list.length && <p className="empty">No communities are listed yet. Ask someone you know for an invite link.</p>}
    <ul className="rows communities">{list?.map(c => {
      const role = c.my_role || (mine.has(c.id) ? 'member' : null)
      const via = members.find(m => m.community_id === c.id)?.via
      return <li key={c.id}>
        <div>
          <b>{c.name}</b>
          {c.description && <p style={{ margin: '2px 0 0' }}>{c.description}</p>}
          <div className="small">{c.members} member{c.members === 1 ? '' : 's'}</div>
        </div>
        {role === 'pending' ? <span className="tag">{via === 'browse' ? 'asked to join' : "you're in · unverified"}</span>
          : role === 'banned' ? <span className="tag">no access</span>
          : role ? <span className="tag">you're in</span>
          : <button className="btn" disabled={busy || (needName && name.trim().length < 2)} onClick={() => join(c)}>Ask to join</button>}
      </li>
    })}</ul>
  </>)
}
