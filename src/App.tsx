import { useCallback, useEffect, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { canSee, configured, errText, Membership, Profile as P, supabase, takeAuthParams } from './lib'
import { useRate } from './rate'
import Login from './screens/Login'
import { Join, Waiting } from './screens/Join'
import Board from './screens/Board'
import Swaps from './screens/Swaps'
import Profile from './screens/Profile'
import Admin from './screens/Admin'
import People from './screens/People'
import Browse from './screens/Browse'
import Feedback from './screens/Feedback'
import Survey from './screens/Survey'
import Unsubscribe from './screens/Unsubscribe'
import { ApprovalGate, ErrorNote, HereProvider, onLive, rpc, useGate, useLive, Wordmark } from './ui'

const VIEWS = ['board', 'swaps', 'people', 'me', 'admin', 'browse', 'feedback', 'survey'] as const
type View = typeof VIEWS[number]
const fromHash = (): View => (VIEWS as readonly string[]).includes(location.hash.slice(1)) ? location.hash.slice(1) as View : 'board'

const ICONS: Record<string, string> = {
  board: 'M4 6h16M4 12h16M4 18h10',
  swaps: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c1-3.5 3.6-5.5 6.5-5.5s5.5 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.8c1.7.7 2.9 2.4 3.5 5.2',
  me: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
  admin: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
}
const PICK = 'zuz.community'

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [profile, setProfile] = useState<P | null | undefined>(undefined)
  const [members, setMembers] = useState<Membership[]>([])
  const [isOwner, setIsOwner] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [profileError, setProfileError] = useState<string | null>(null)

  useEffect(() => {
    // getSession waits for supabase-js to swap Google's ?code for a session; then the
    // sign-in parameters come off the address and ?invite=CODE stays for the Join screen.
    supabase.auth.getSession().then(({ data }) => { setAuthError(takeAuthParams()); setSession(data.session) })
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  const loadProfile = useCallback(async () => {
    if (!session) { setProfile(undefined); return }
    const [p, m, o] = await Promise.all([
      supabase.from('profiles').select('id, display_name, area').eq('id', session.user.id).maybeSingle(),
      supabase.from('community_members').select('community_id, role, via, joined_at, communities(name, description, listed)')
        .eq('user_id', session.user.id).order('joined_at'),
      supabase.from('app_owners').select('user_id').eq('user_id', session.user.id).maybeSingle(),
    ])
    // A failed read is not "no profile yet". Treating it as one sent people who had just
    // created a community back to the Join screen, where a second try says they already belong.
    const error = p.error || m.error
    if (error) { setProfileError(errText(error)); return }
    setProfileError(null)
    setMembers((m.data || []) as unknown as Membership[])
    setIsOwner(!!o.data)
    setProfile((p.data as P) ?? null)
  }, [session])
  useEffect(() => { loadProfile() }, [loadProfile])

  const params = new URLSearchParams(location.search)
  if (!configured) return <div className="narrow"><Wordmark large /><p style={{ marginBlockStart: 20 }}>Copy <code>.env.example</code> to <code>.env.local</code> and add your Supabase project's URL and anon key. See README.md.</p></div>
  // Links from emails that work without signing in.
  if (params.has('unsubscribe')) return <Unsubscribe />
  if (params.has('survey')) return <div className="narrow"><Survey token={params.get('survey')} /></div>
  if (session && profileError) return <ProfileError error={profileError} onRetry={loadProfile} />
  if (session === undefined || (session && profile === undefined)) return <div className="narrow empty">Loading…</div>
  if (!session) return <Login authError={authError} />
  const suggested = session.user.user_metadata?.full_name || session.user.user_metadata?.name || ''
  // New here, or opening an invite link / "join or start another" while already in a community.
  if (!profile || !members.length || params.has('invite') || params.has('join'))
    return <Join onDone={loadProfile} suggestedName={profile?.display_name || suggested} hasProfile={!!profile}
                 onCancel={members.length ? () => { history.replaceState(null, '', location.pathname); loadProfile() } : undefined} />
  const open = members.filter(m => m.role !== 'banned')
  if (!open.length) return <Waiting profile={profile} onCheck={loadProfile} />
  return <Main profile={profile} members={open} isOwner={isOwner} email={session.user.email || null} reloadMe={loadProfile} />
}

function ProfileError({ error, onRetry }: { error: string; onRetry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="narrow">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 8px' }}>We couldn't load your profile</h1>
      <p className="mute">You're signed in, but Zuz couldn't read your account. Nothing was lost. Try again in a moment.</p>
      <ErrorNote error={error} />
      <button className="btn wide" disabled={busy} style={{ marginBlockStart: 16 }}
        onClick={async () => { setBusy(true); await onRetry(); setBusy(false) }}>{busy ? 'Trying…' : 'Try again'}</button>
      <p style={{ marginBlockStart: 24 }}><button className="link quiet" onClick={() => supabase.auth.signOut()}>Sign out</button></p>
    </div>
  )
}

function Main({ profile, members, isOwner, email, reloadMe }:
  { profile: P; members: Membership[]; isOwner: boolean; email: string | null; reloadMe: () => Promise<void> }) {
  const [view, setView] = useState<View>(fromHash)
  const [pick, setPick] = useState<string | null>(() => localStorage.getItem(PICK))
  const { rate, date } = useRate()
  useEffect(() => {
    const f = () => { setView(fromHash()); window.scrollTo(0, 0) }
    addEventListener('hashchange', f)
    return () => removeEventListener('hashchange', f)
  }, [])
  const go = (v: string) => { location.hash = v }
  const switchTo = useCallback((id: string) => { localStorage.setItem(PICK, id); setPick(id) }, [])

  const cur = members.find(m => m.community_id === pick) || members[0]
  const me: P = { ...profile, community_id: cur.community_id, role: cur.role, via: cur.via }
  const here = { id: cur.community_id, name: cur.communities?.name || '', role: cur.role, via: cur.via, isOwner }

  // Pick up approval (or any change to my memberships) the moment it happens.
  useEffect(() => {
    const ch = supabase.channel(`me:${profile.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'community_members', filter: `user_id=eq.${profile.id}` }, () => reloadMe())
    onLive(ch, reloadMe)
    ch.subscribe()
    const back = () => { if (document.visibilityState === 'visible') reloadMe() }
    document.addEventListener('visibilitychange', back)
    return () => { supabase.removeChannel(ch); document.removeEventListener('visibilitychange', back) }
  }, [profile.id, reloadMe])

  // Admins: people waiting for approval in this community, live.
  const isAdmin = cur.role === 'admin'
  const { data: waiting } = useLive(async () => {
    if (!isAdmin) return [] as { user_id: string; profiles: { display_name: string } | null }[]
    const { data, error } = await supabase.from('community_members').select('user_id, profiles(display_name)')
      .eq('community_id', cur.community_id).eq('role', 'pending').order('joined_at', { ascending: false })
    if (error) throw error
    return data as unknown as { user_id: string; profiles: { display_name: string } | null }[]
  }, ['community_members', 'nudges'], [isAdmin, cur.community_id])

  // Things waiting on me, per community: new offers plus swap steps that are my turn.
  const { data: todo } = useLive(async () => {
    const rows = await rpc<{ community_id: string; n: number }[]>('todo_counts')
    return Object.fromEntries(rows.map(r => [r.community_id, r.n])) as Record<string, number>
  }, ['offers', 'swaps', 'swap_steps'], [profile.id])
  const here_todo = todo?.[cur.community_id] || 0
  const elsewhere = Object.entries(todo || {}).filter(([c]) => c !== cur.community_id).reduce((a, [, n]) => a + n, 0)

  const tabs: [View, string][] = [['board', 'Board'], ['swaps', 'Swaps'], ['people', 'People'], ['me', 'Me']]
  if (isAdmin || isOwner) tabs.push(['admin', 'Admin'])
  const seeing = canSee(cur)

  return (
    <HereProvider value={here}>
      <ApprovalGate me={me}>
        <header>
          <div className="bar">
            <a href="#board" style={{ textDecoration: 'none' }} aria-label="Zuz, back to the board"><Wordmark /></a>
            <nav aria-label="Main">{tabs.map(([v, l]) => (
              <a key={v} href={`#${v}`} aria-current={view === v ? 'page' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ICONS[v]} /></svg>
                {l}{v === 'swaps' && !!here_todo && <span className="count" aria-label={`${here_todo} waiting on you`}>{here_todo}</span>}
                {v === 'admin' && !!waiting?.length && <span className="count" aria-label={`${waiting.length} waiting for approval`}>{waiting.length}</span>}
              </a>))}</nav>
            <div className="rate"><b><span className="usd">$1</span> = <span className="ils">₪{rate.toFixed(2)}</span></b><span className="date"><br />{date ? `mid-market, ${date}` : 'mid-market'}</span></div>
          </div>
        </header>
        <main>
          {!['browse', 'feedback', 'survey'].includes(view) &&
            <Switcher members={members} cur={cur} todo={todo || {}} elsewhere={elsewhere} onPick={id => { switchTo(id); go('board') }} />}
          {view === 'board' && isAdmin && !!waiting?.length && <div className="notice" role="status">
            <p><b>{waiting[0].profiles?.display_name}</b>{waiting.length > 1 ? ` and ${waiting.length - 1} other${waiting.length > 2 ? 's' : ''}` : ''} joined and {waiting.length > 1 ? 'are' : 'is'} waiting for approval.</p>
            <button className="btn" onClick={() => go('admin')}>Review</button></div>}
          {view === 'board' && (seeing ? <Board key={cur.community_id} me={me} rate={rate} go={go} /> : <AskedToJoin name={here.name} />)}
          {view === 'swaps' && <Swaps key={cur.community_id} me={me} />}
          {view === 'people' && <People key={cur.community_id} me={me} />}
          {view === 'me' && <Profile me={me} email={email} isAdminSomewhere={members.some(m => m.role === 'admin')} onChanged={reloadMe} />}
          {view === 'admin' && (isAdmin || isOwner) && <Admin key={cur.community_id} me={me} />}
          {view === 'browse' && <Browse members={members} onJoined={async id => { await reloadMe(); switchTo(id); go('board') }} />}
          {view === 'feedback' && <Feedback />}
          {view === 'survey' && <Survey token={null} />}
          <footer className="foot"><a href="#feedback">Send feedback</a> · <a href="#browse">Browse communities</a></footer>
        </main>
      </ApprovalGate>
    </HereProvider>
  )
}

/** The community name at the top of each page; tap to change community, browse or start one. */
function Switcher({ members, cur, todo, elsewhere, onPick }:
  { members: Membership[]; cur: Membership; todo: Record<string, number>; elsewhere: number; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    addEventListener('mousedown', close); addEventListener('keydown', esc)
    return () => { removeEventListener('mousedown', close); removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="switcher" ref={ref}>
      <button className="here" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}>
        <span className="small">Community</span>
        <b>{cur.communities?.name}</b>
        {cur.role === 'pending' && <span className="tag">unverified</span>}
        {!!elsewhere && <span className="count" aria-label={`${elsewhere} waiting in your other communities`}>{elsewhere}</span>}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && <div className="menu" role="menu">
        {members.map(m => (
          <button key={m.community_id} role="menuitemradio" aria-checked={m.community_id === cur.community_id}
            onClick={() => { setOpen(false); onPick(m.community_id) }}>
            <span>{m.communities?.name}</span>
            <span className="small">{m.role === 'admin' ? 'Admin' : m.role === 'pending' ? (m.via === 'browse' ? 'Asked to join' : 'Unverified') : 'Member'}</span>
            {!!todo[m.community_id] && <span className="count">{todo[m.community_id]}</span>}
          </button>))}
        <a role="menuitem" href="#browse" onClick={() => setOpen(false)}>Browse communities</a>
        <a role="menuitem" href="?join=1" onClick={e => { e.preventDefault(); setOpen(false); location.href = `${location.pathname}?join=1` }}>Join with a code or start a community</a>
      </div>}
    </div>
  )
}

/** Asked to join from Browse: nothing of the community shows until an admin approves. */
function AskedToJoin({ name }: { name: string }) {
  const { ask } = useGate()
  return (
    <div className="waitcard">
      <h2>You asked to join {name}</h2>
      <p>An admin of {name} will look at your request. Until they approve you, its board and members stay hidden. That keeps each community's people private.</p>
      <p className="mute">Know someone there? Ask them for the invite link: it lets you look around while you wait.</p>
      <button className="btn2" onClick={ask}>Nudge the admin</button>
    </div>
  )
}
