import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { configured, Profile as P, supabase } from './lib'
import { useRate } from './rate'
import Login from './screens/Login'
import { Join, Waiting } from './screens/Join'
import Board from './screens/Board'
import Swaps, { canAct } from './screens/Swaps'
import Profile from './screens/Profile'
import Admin from './screens/Admin'
import { rpc, useLive } from './ui'
import type { Swap } from './lib'

const VIEWS = ['board', 'swaps', 'profile', 'admin'] as const
type View = typeof VIEWS[number]
const fromHash = (): View => (VIEWS as readonly string[]).includes(location.hash.slice(1)) ? location.hash.slice(1) as View : 'board'

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [profile, setProfile] = useState<P | null | undefined>(undefined)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  const loadProfile = useCallback(async () => {
    if (!session) { setProfile(undefined); return }
    const { data } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle()
    setProfile((data as P) ?? null)
  }, [session])
  useEffect(() => { loadProfile() }, [loadProfile])

  if (!configured) return <div className="narrow card"><h2>Almost ready</h2><p>Copy <code>.env.example</code> to <code>.env.local</code> and add your Supabase project's URL and anon key. See README.md.</p></div>
  if (session === undefined || (session && profile === undefined)) return <div className="narrow empty">Loading…</div>
  if (!session) return <Login />
  if (!profile) return <Join onDone={loadProfile} />
  if (profile.role === 'pending' || profile.role === 'banned') return <Waiting profile={profile} onCheck={loadProfile} />
  return <Main me={profile} reloadMe={loadProfile} />
}

function Main({ me, reloadMe }: { me: P; reloadMe: () => void }) {
  const [view, setView] = useState<View>(fromHash)
  const { rate, date } = useRate()
  useEffect(() => {
    const f = () => setView(fromHash())
    addEventListener('hashchange', f)
    return () => removeEventListener('hashchange', f)
  }, [])
  const go = (v: string) => { location.hash = v; window.scrollTo(0, 0) }

  // Number of things waiting on me: new offers + swap steps that are my turn.
  const { data: todo } = useLive(async () => {
    const [offers, swaps] = await Promise.all([
      rpc<unknown[]>('list_incoming_offers'),
      supabase.from('swaps').select('*, swap_steps(*)').eq('status', 'active'),
    ])
    const mine = ((swaps.data || []) as Swap[]).filter(s => s.swap_steps.some(st => canAct(s, st, me.id))).length
    return offers.length + mine
  }, ['offers', 'swaps', 'swap_steps'], [me.id])

  const tabs: [View, string][] = [['board', 'Board'], ['swaps', 'My swaps'], ['profile', 'Profile']]
  if (me.role === 'admin') tabs.push(['admin', 'Admin'])

  return (<>
    <header>
      <div className="top">
        <h1>Chalifin</h1>
        <div className="rate"><b>₪{rate.toFixed(3)}</b> per $1<span>{date ? `Mid-market, ${date}` : 'Mid-market rate'}</span></div>
      </div>
      <nav>{tabs.map(([v, l]) => (
        <a key={v} href={`#${v}`} aria-current={view === v ? 'page' : undefined}>
          {l}{v === 'swaps' && !!todo && <i aria-label={`${todo} waiting`}>{todo}</i>}</a>))}</nav>
    </header>
    <main>
      {view === 'board' && <Board me={me} rate={rate} go={go} />}
      {view === 'swaps' && <Swaps me={me} />}
      {view === 'profile' && <Profile me={me} onChanged={reloadMe} />}
      {view === 'admin' && me.role === 'admin' && <Admin me={me} />}
    </main>
  </>)
}
