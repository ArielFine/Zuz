import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Currency, errText, fmt, supabase, Tier } from './lib'

/* ---------- data ---------- */

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

/** Loads data and reloads it whenever one of the given tables changes. */
export function useLive<T>(load: () => Promise<T>, tables: string[], deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef(load)
  loadRef.current = load
  const reload = useCallback(async () => {
    try { setData(await loadRef.current()); setError(null) } catch (e) { setError(errText(e)) }
  }, [])
  useEffect(() => {
    reload()
    const ch = supabase.channel(`live:${tables.join(',')}:${Math.random().toString(36).slice(2)}`)
    for (const table of tables) ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => reload())
    ch.subscribe()
    return () => { supabase.removeChannel(ch) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, tables.join(','), ...deps])
  return { data, error, reload }
}

/** Runs an async action, keeps its error, and reports busy while it runs. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn(); return true } catch (e) { setError(errText(e)); return false } finally { setBusy(false) }
  }, [])
  return { busy, error, run, setError }
}

/* ---------- toast ---------- */

const ToastCtx = createContext<(msg: string) => void>(() => {})
export const useToast = () => useContext(ToastCtx)
export function ToastHost({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null)
  const timer = useRef<number>()
  const show = useCallback((m: string) => {
    setMsg(m); clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(null), 3000)
  }, [])
  return <ToastCtx.Provider value={show}>{children}{msg && <div className="toast" role="status">{msg}</div>}</ToastCtx.Provider>
}

/* ---------- brand ---------- */

/** A small coin stamped with zayin (ז), the first letter of זוז. */
export function Coin({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <circle cx="16" cy="16" r="15" fill="var(--acc)" />
      <circle cx="16" cy="16" r="11.5" fill="none" stroke="var(--on-acc)" strokeOpacity=".35" strokeWidth="1.2" strokeDasharray="1.6 1.6" />
      {/* ז from Frank Ruhl Libre (SIL Open Font License), as an outline */}
      <path transform="translate(11.993 23.894) scale(0.02662 -0.02662)" fill="var(--on-acc)" d="M167 -4Q161 -4 154.5 -3.5Q148 -3 143 -2V6Q145 9 149.0 22.5Q153 36 144 75L119 187Q111 223 111.5 256.0Q112 289 121.0 319.5Q130 350 145 378L173 373Q169 357 166.5 324.0Q164 291 175 245L212 89Q223 42 210.0 19.0Q197 -4 167 -4ZM230 335Q229 340 225.5 345.0Q222 350 208 352L103 369Q58 377 44.0 391.0Q30 405 30 445Q30 476 37.5 505.5Q45 535 54.0 559.5Q63 584 69 597H88V584Q88 571 92.5 562.0Q97 553 119 550L204 538Q242 533 256.5 506.0Q271 479 271 441Q271 398 257.5 372.0Q244 346 239 335Z" />
    </svg>
  )
}
export const Wordmark = ({ large }: { large?: boolean }) =>
  <span className={`mark${large ? ' lg' : ''}`}><Coin size={large ? 52 : 28} />Zuz</span>

/* ---------- money & people ---------- */

export const Money = ({ amount, cur, className = '' }: { amount: number; cur: Currency; className?: string }) =>
  <span className={`money ${cur.toLowerCase()} ${className}`}>{fmt(amount, cur)}</span>

export const Arrow = () =>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 12h15M14 6l6 6-6 6" /></svg>

export function Initial({ name, small }: { name: string; small?: boolean }) {
  return <span className={`ini${small ? ' sm' : ''}`} aria-hidden>{name.trim()[0]?.toUpperCase()}</span>
}

const joinNames = (n: string[]) =>
  n.length <= 2 ? n.join(' and ') : `${n.slice(0, 2).join(', ')} and ${n.length - 2} other${n.length > 3 ? 's' : ''}`

/** How you're connected to someone, shown as people rather than a label. */
export function Trust({ tier, mutuals, completed }: { tier: Tier; mutuals: string[]; completed: number }) {
  if (tier === 'circle') return (
    <span className="trust known">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 8.5l3.2 3L13 4.5" /></svg>
      You know them
    </span>)
  if (tier === 'fof') return (
    <span className="trust">
      <span className="faces">{mutuals.slice(0, 3).map(m => <Initial key={m} name={m} small />)}</span>
      {joinNames(mutuals)} know{mutuals.length === 1 ? 's' : ''} them
    </span>)
  return <span className="trust">New · {completed} swap{completed === 1 ? '' : 's'}</span>
}

/* ---------- dialog ---------- */

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}

export const ErrorNote = ({ error }: { error: string | null }) => error ? <div className="err" role="alert">{error}</div> : null

export function HowTrust({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="How trust works" onClose={onClose}>
      <div className="trustlist">
        <div><Initial name="✓" /><div><b>People you know.</b> You marked them "I know them". One round: each side sends and ticks it off, in any order.</div></div>
        <div><Initial name="2" /><div><b>Friends of friends.</b> Someone you know vouched for them. Two rounds, in order, and you'll see who the mutual friends are.</div></div>
        <div><Initial name="3" /><div><b>Everyone else.</b> Three small rounds, and whoever is less trusted sends first, so you never have more than a third out at once. Capped at $250 until you've both finished 3 swaps.</div></div>
      </div>
      <p className="mute" style={{ marginBlockStart: 12 }}>Zuz never holds money. You pay each other directly by Zelle, Bit, bank or cash, and tick off each step here. Outside your circle every payment needs a receipt, and either of you can report a problem to pause the swap.</p>
      <div className="acts end"><button className="btn" onClick={onClose}>Got it</button></div>
    </Dialog>
  )
}
