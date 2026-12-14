import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { errText, supabase, Tier } from './lib'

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

/* ---------- toast ---------- */

const ToastCtx = createContext<(msg: string) => void>(() => {})
export const useToast = () => useContext(ToastCtx)
export function ToastHost({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null)
  const timer = useRef<number>()
  const show = useCallback((m: string) => {
    setMsg(m); clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(null), 3200)
  }, [])
  return <ToastCtx.Provider value={show}>{children}{msg && <div className="toast" role="status">{msg}</div>}</ToastCtx.Provider>
}

/* ---------- bits ---------- */

const COLORS = ['#d9402a', '#16325c', '#1f7a4d', '#8a4fb3', '#c27a00', '#2a7ea8']
export function Avatar({ id, name }: { id: string; name: string }) {
  const n = [...id].reduce((a, c) => a + c.charCodeAt(0), 0)
  return <div className="av" style={{ background: COLORS[n % COLORS.length] }} aria-hidden>{name.trim()[0]?.toUpperCase()}</div>
}

export function TrustBadge({ tier, mutuals, completed }: { tier: Tier; mutuals: string[]; completed: number }) {
  if (tier === 'circle') return <span className="badge b-circle">In your circle</span>
  if (tier === 'fof') return <span className="badge b-fof">Known by {mutuals.join(', ')}</span>
  return <span className="badge b-new">Not connected · {completed} swaps</span>
}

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

/** Runs an async action, shows its error, and disables the button while busy. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn(); return true } catch (e) { setError(errText(e)); return false } finally { setBusy(false) }
  }, [])
  return { busy, error, run, setError }
}

export const ErrorNote = ({ error }: { error: string | null }) => error ? <div className="err" role="alert">{error}</div> : null
