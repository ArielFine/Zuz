import { useEffect, useState } from 'react'

const KEY = 'chalifin-rate'
const FALLBACK = { rate: 3.6, date: '' }

/** Daily mid-market USD→ILS rate (European Central Bank, via frankfurter.app). */
export function useRate() {
  const [r, setR] = useState<{ rate: number; date: string }>(() => {
    try { return JSON.parse(localStorage.getItem(KEY) || '') } catch { return FALLBACK }
  })
  useEffect(() => {
    fetch('https://api.frankfurter.app/latest?from=USD&to=ILS')
      .then(res => res.json())
      .then(j => {
        if (typeof j?.rates?.ILS !== 'number') return
        const next = { rate: j.rates.ILS, date: j.date }
        setR(next)
        try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* private mode */ }
      })
      .catch(() => {})
  }, [])
  return r
}
