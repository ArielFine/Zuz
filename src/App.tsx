import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { configured, errText, Profile as P, supabase, takeAuthParams } from './lib'
import type { Swap } from './lib'
import { useRate } from './rate'
import Login from './screens/Login'
import { Join, Waiting } from './screens/Join'
import Board from './screens/Board'
import Swaps, { canAct } from './screens/Swaps'
import Profile from './screens/Profile'
import Admin from './screens/Admin'
import Unsubscribe from './screens/Unsubscribe'
import { ApprovalGate, ErrorNote, onLive, rpc, useLive, Wordmark } from './ui'

const VIEWS = ['board', 'swaps', 'me', 'admin'] as const
type View = typeof VIEWS[number]
const fromHash = (): View => (VIEWS as readonly string[]).includes(location.hash.slice(1)) ? location.hash.slice(1) as View : 'board'

const ICONS: Record<View, string> = {
  board: 'M4 6h16M4 12h16M4 18h10',
  swaps: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  me: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
  admin: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [profile, setProfile] = useState<P | null | undefined>(undefined)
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
    const { data, error } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle()
    // A failed read is not "no profile yet". Treating it as one sent people who had just
    // created a community back to the Join screen, where a second try says they already belong.
    if (error) { setProfileError(errText(error)); return }
    setProfileError(null)
    setProfile((data as P) ?? null)
  }, [session])
  useEffect(() => { loadProfile() }, [loadProfile])

  if (!configured) return <div className="narrow"><Wordmark large /><p style={{ marginBlockStart: 20 }}>Copy <code>.env.example</code> to <code>.env.local</code> and add your Supabase project's URL and anon key. See README.md.</p></div>
  // Unsubscribe links from emails work without signing in.
  if (new URLSearchParams(location.search).has('unsubscribe')) return <Unsubscribe />
  if (session && profileError) return <ProfileError error={profileError} onRetry={loadProfile} />
  if (session === undefined || (session && profile === undefined)) return <div className="narrow empty">Loading…</div>
  if (!session) return <Login authError={authError} />
  if (!profile) return <Join onDone={loadProfile} suggestedName={session.user.user_metadata?.full_name || session.user.user_metadata?.name || ''} />
  if (profile.role === 'banned') return <Waiting profile={profile} onCheck={loadProfile} />
  // Unverified members get straight in; the database stops them swapping until an admin approves them.
  return <ApprovalGate me={profile}><Main me={profile} email={session.user.email || null} reloadMe={loadProfile} /></ApprovalGate>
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

function Main({ me, email, reloadMe }: { me: P; email: string | null; reloadMe: () => void }) {
  const [view, setView] = useState<View>(fromHash)
  const { rate, date } = useRate()
  useEffect(() => {
    const f = () => { setView(fromHash()); window.scrollTo(0, 0) }
    addEventListener('hashchange', f)
    return () => removeEventListener('hashchange', f)
  }, [])
  const go = (v: string) => { location.hash = v }

  // Pick up approval (or any change to my profile) the moment it happens.
  useEffect(() => {
    const ch = supabase.channel(`me:${me.id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${me.id}` }, () => reloadMe())
    onLive(ch, reloadMe)
    ch.subscribe()
    const back = () => { if (document.visibilityState === 'visible') reloadMe() }
    document.addEventListener('visibilitychange', back)
    return () => { supabase.removeChannel(ch); document.removeEventListener('visibilitychange', back) }
  }, [me.id, reloadMe])

  // Admins: people waiting for approval, live.
  const isAdmin = me.role === 'admin'
  const { data: waiting } = useLive(async () => {
    if (!isAdmin) return [] as { id: string; display_name: string }[]
    const { data, error } = await supabase.from('profiles').select('id, display_name').eq('role', 'pending').order('created_at', { ascending: false })
    if (error) throw error
    return data as { id: string; display_name: string }[]
  }, ['profiles', 'nudges'], [isAdmin])

  // Things waiting on me: new offers plus swap steps that are my turn.
  const { data: todo } = useLive(async () => {
    const [offers, swaps] = await Promise.all([
      rpc<unknown[]>('list_incoming_offers'),
      supabase.from('swaps').select('*, swap_steps(*)').eq('status', 'active'),
    ])
    return offers.length + ((swaps.data || []) as Swap[]).filter(s => s.swap_steps.some(st => canAct(s, st, me.id))).length
  }, ['offers', 'swaps', 'swap_steps'], [me.id])

  const tabs: [View, string][] = [['board', 'Board'], ['swaps', 'Swaps'], ['me', 'Me']]
  if (me.role === 'admin') tabs.push(['admin', 'Admin'])

  return (<>
    <header>
      <div className="bar">
        <a href="#board" style={{ textDecoration: 'none' }} aria-label="Zuz, back to the board"><Wordmark /></a>
        <nav aria-label="Main">{tabs.map(([v, l]) => (
          <a key={v} href={`#${v}`} aria-current={view === v ? 'page' : undefined}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ICONS[v]} /></svg>
            {l}{v === 'swaps' && !!todo && <span className="count" aria-label={`${todo} waiting on you`}>{todo}</span>}
            {v === 'admin' && !!waiting?.length && <span className="count" aria-label={`${waiting.length} waiting for approval`}>{waiting.length}</span>}
          </a>))}</nav>
        <div className="rate"><b><span className="usd">$1</span> = <span className="ils">₪{rate.toFixed(2)}</span></b><span className="date"><br />{date ? `mid-market, ${date}` : 'mid-market'}</span></div>
      </div>
    </header>
    <main>
      {view === 'board' && isAdmin && !!waiting?.length && <div className="notice" role="status">
        <p><b>{waiting[0].display_name}</b>{waiting.length > 1 ? ` and ${waiting.length - 1} other${waiting.length > 2 ? 's' : ''}` : ''} joined and {waiting.length > 1 ? 'are' : 'is'} waiting for approval.</p>
        <button className="btn" onClick={() => go('admin')}>Review</button></div>}
      {view === 'board' && <Board me={me} rate={rate} go={go} />}
      {view === 'swaps' && <Swaps me={me} />}
      {view === 'me' && <Profile me={me} email={email} onChanged={reloadMe} />}
      {view === 'admin' && me.role === 'admin' && <Admin me={me} />}
    </main>
  </>)
}
