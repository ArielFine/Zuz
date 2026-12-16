import { useState } from 'react'
import { fmt } from '../lib'
import { ErrorNote, rpc, useLive } from '../ui'

export interface Week {
  week_start: string; new_members: number; approved: number; requests: number; requests_with_offer: number
  swaps_started: number; swaps_finished: number; swaps_cancelled: number; swaps_reported: number
  median_hours: number | null; usd_volume: number; ils_volume: number; repeat_swappers: number
  feedback: number; thumbs_up: number; thumbs_down: number
}

const day = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–')
const hours = (h: number | null) => h == null ? '–' : h < 1 ? 'under 1 h' : h < 48 ? `${Number(h).toFixed(h < 10 ? 1 : 0)} h` : `${(h / 24).toFixed(1)} days`
const sum = (w: Week[], k: keyof Week) => w.reduce((a, x) => a + Number(x[k] || 0), 0)

interface Chart { key: keyof Week; title: string; color?: string; total: string; value: (w: Week) => number
  label: (w: Week) => string; detail?: (w: Week) => string }

/** Weekly totals for the last 8 weeks: one small bar chart per measure, plus a table view. */
export default function Stats({ community, isOwner }: { community: string | null; isOwner: boolean }) {
  const [scope, setScope] = useState<'here' | 'all'>(community ? 'here' : 'all')
  const [table, setTable] = useState(false)
  const target = scope === 'here' ? community : null
  const { data, error } = useLive(() => rpc<Week[]>('community_stats', { p_community: target, p_weeks: 8 }),
    ['swaps', 'requests', 'community_members'], [target])

  const charts: Chart[] = !data ? [] : [
    { key: 'new_members', title: 'New members', total: `8 weeks: ${sum(data, 'new_members')} joined · ${sum(data, 'approved')} approved`,
      value: w => w.new_members, label: w => String(w.new_members), detail: w => `${w.approved} approved` },
    { key: 'requests', title: 'Requests posted', total: `8 weeks: ${sum(data, 'requests')} · ${pct(sum(data, 'requests_with_offer'), sum(data, 'requests'))} got an offer`,
      value: w => w.requests, label: w => String(w.requests), detail: w => `${pct(w.requests_with_offer, w.requests)} got an offer` },
    { key: 'swaps_finished', title: 'Swaps finished', total: `8 weeks: ${sum(data, 'swaps_finished')} finished · ${sum(data, 'swaps_started')} started`,
      value: w => w.swaps_finished, label: w => String(w.swaps_finished),
      detail: w => `${w.swaps_started} started · ${w.swaps_cancelled} cancelled · ${w.swaps_reported} reported` },
    { key: 'usd_volume', title: 'Dollars swapped', color: 'var(--usd)', total: `8 weeks: ${fmt(sum(data, 'usd_volume'), 'USD')}`,
      value: w => Number(w.usd_volume), label: w => fmt(Number(w.usd_volume), 'USD') },
    { key: 'ils_volume', title: 'Shekels swapped', color: 'var(--ils)', total: `8 weeks: ${fmt(sum(data, 'ils_volume'), 'ILS')}`,
      value: w => Number(w.ils_volume), label: w => fmt(Number(w.ils_volume), 'ILS') },
    { key: 'median_hours', title: 'Median time to finish a swap', total: `latest week: ${hours(data[data.length - 1]?.median_hours ?? null)}`,
      value: w => Number(w.median_hours || 0), label: w => hours(w.median_hours) },
    { key: 'repeat_swappers', title: 'People with 2+ finished swaps', total: `so far: ${data[data.length - 1]?.repeat_swappers ?? 0}`,
      value: w => w.repeat_swappers, label: w => String(w.repeat_swappers) },
    { key: 'feedback', title: 'Feedback', total: `8 weeks: ${sum(data, 'feedback')} · 👍 ${sum(data, 'thumbs_up')} / 👎 ${sum(data, 'thumbs_down')}`,
      value: w => w.feedback, label: w => String(w.feedback), detail: w => `👍 ${w.thumbs_up} · 👎 ${w.thumbs_down}` },
  ]

  return (
    <section className="stats">
      <div className="listhead">
        <h2>Stats</h2>
        <button className="link quiet" onClick={() => setTable(!table)}>{table ? 'Show charts' : 'Show as table'}</button>
      </div>
      <p className="mute">Weekly totals for the last 8 weeks, Sunday to Saturday. Totals only: nothing here tracks a person.</p>
      {isOwner && community && <div className="seg" role="group" aria-label="Which communities" style={{ marginBlockEnd: 12 }}>
        <button aria-pressed={scope === 'here'} onClick={() => setScope('here')}>This community</button>
        <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All communities</button>
      </div>}
      <ErrorNote error={error} />
      {!data && !error && <p className="empty">Loading…</p>}
      {data && (table ? <StatsTable weeks={data} /> :
        <div className="charts">{charts.map(c => <Bars key={c.key} c={c} weeks={data} />)}</div>)}
    </section>
  )
}

/** A small bar chart: 8 weeks, one measure, one colour. Hover or focus a bar for its numbers. */
function Bars({ c, weeks }: { c: Chart; weeks: Week[] }) {
  const [hot, setHot] = useState<number | null>(null)
  const W = 160, H = 72, gap = 2
  const max = Math.max(1, ...weeks.map(c.value))
  const bw = (W - gap * (weeks.length - 1)) / weeks.length
  const shown = hot ?? weeks.length - 1
  const w = weeks[shown]
  return (
    <figure className="chart">
      <figcaption><b>{c.title}</b><span className="small">{c.total}</span></figcaption>
      <div className="readout" aria-live="polite">
        <span className="small">{hot == null ? 'This week' : `Week of ${day(w.week_start)}`}</span>
        <b>{c.label(w)}</b>{c.detail && <span className="small">{c.detail(w)}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`${c.title}, weekly`} onMouseLeave={() => setHot(null)}>
        <line x1="0" x2={W} y1={H + .5} y2={H + .5} stroke="var(--line)" />
        {weeks.map((x, i) => {
          const v = c.value(x), h = v ? Math.max(3, (v / max) * (H - 4)) : 0
          const left = i * (bw + gap), r = Math.min(4, bw / 2, h)
          return <g key={x.week_start} tabIndex={0} onMouseEnter={() => setHot(i)} onFocus={() => setHot(i)} onBlur={() => setHot(null)}
            aria-label={`Week of ${day(x.week_start)}: ${c.label(x)}${c.detail ? `, ${c.detail(x)}` : ''}`}>
            <rect x={left} y={0} width={bw} height={H} fill="transparent" />
            {h > 0 && <path d={`M${left},${H} V${H - h + r} Q${left},${H - h} ${left + r},${H - h} H${left + bw - r} Q${left + bw},${H - h} ${left + bw},${H - h + r} V${H} Z`}
              fill={c.color || 'var(--acc)'} opacity={hot == null || hot === i ? 1 : .45} />}
          </g>
        })}
        <text x="0" y={H + 15} fill="var(--mute)" fontSize="10">{day(weeks[0].week_start)}</text>
        <text x={W} y={H + 15} fill="var(--mute)" fontSize="10" textAnchor="end">this week</text>
      </svg>
    </figure>
  )
}

function StatsTable({ weeks }: { weeks: Week[] }) {
  const rows: [string, (w: Week) => string][] = [
    ['New members', w => String(w.new_members)], ['Approved', w => String(w.approved)],
    ['Requests', w => String(w.requests)], ['Got an offer', w => pct(w.requests_with_offer, w.requests)],
    ['Swaps started', w => String(w.swaps_started)], ['Finished', w => String(w.swaps_finished)],
    ['Cancelled', w => String(w.swaps_cancelled)], ['Reported', w => String(w.swaps_reported)],
    ['Median time to finish', w => hours(w.median_hours)],
    ['$ finished', w => fmt(Number(w.usd_volume), 'USD')], ['₪ finished', w => fmt(Number(w.ils_volume), 'ILS')],
    ['2+ finished swaps', w => String(w.repeat_swappers)], ['Feedback', w => String(w.feedback)],
    ['👍 / 👎', w => `${w.thumbs_up} / ${w.thumbs_down}`],
  ]
  return (
    <div className="tablewrap">
      <table>
        <thead><tr><th scope="col">Week of</th>{weeks.map(w => <th key={w.week_start} scope="col">{day(w.week_start)}</th>)}</tr></thead>
        <tbody>{rows.map(([l, f]) => <tr key={l}><th scope="row">{l}</th>{weeks.map(w => <td key={w.week_start}>{f(w)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}
