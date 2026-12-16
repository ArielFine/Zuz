// Zuz email templates. Plain TypeScript with no Deno or Node imports, so the Edge
// Function, the unit tests and the preview script all use the same code.
//
// Only fields listed in the payload types below are ever read: names, amounts,
// methods, areas and links. Never payment handles, bank details or receipts.

export type Kind = 'new_member' | 'nudge' | 'money_sent' | 'your_turn' | 'daily' | 'survey' | 'weekly' | 'person_report'
export type List = 'daily' | 'swaps' | 'admin' | 'surveys' | 'weekly'
type Cur = 'USD' | 'ILS'

export interface Ctx {
  site: string           // the app, e.g. https://zuz-tawny.vercel.app
  functionsUrl?: string  // https://<ref>.supabase.co/functions/v1, for one-click unsubscribe headers
}
export interface Outgoing {
  kind: Kind; list: List; to_name: string; token: string; payload: Record<string, unknown>
}
export interface Rendered {
  subject: string; html: string; text: string; headers: Record<string, string>
}

interface Req { name: string; want: Cur; amount: number; gives: number; usd_methods: string[]; ils_methods: string[]; area: string | null; near: boolean }
interface Mem { name: string; area: string | null; unverified: boolean }

/* ---------- helpers ---------- */

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const num = (v: unknown) => Number(v) || 0
const other = (c: Cur): Cur => (c === 'USD' ? 'ILS' : 'USD')
export const money = (amount: unknown, c: Cur) => {
  const n = num(amount)
  return (c === 'USD' ? '$' : '₪') + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })
}
const app = (m: unknown) => (m === 'Bank transfer' ? 'bank' : str(m))
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

const LIGHT = { bg: '#f7f3ea', surface: '#fffdf8', ink: '#1b1915', mute: '#6d675d', line: '#e5ddcd', soft: '#efe8da', acc: '#c4891d', usd: '#17744a', ils: '#1f4fc4' }
const DARK = { bg: '#15130f', surface: '#1f1c17', ink: '#f1ebe0', mute: '#a39b8e', line: '#2f2a22', soft: '#27231d', acc: '#e2ac4a', usd: '#63d29c', ils: '#86a8ff' }
const HEAD = "'Frank Ruhl Libre', Georgia, 'Times New Roman', serif"
const BODY = "Rubik, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"

const amt = (a: unknown, c: Cur) => `<span class="${c.toLowerCase()}" style="color:${LIGHT[c === 'USD' ? 'usd' : 'ils']};font-weight:600;white-space:nowrap">${esc(money(a, c))}</span>`
const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 6px"><tr><td class="btn" style="background:${LIGHT.acc};border-radius:999px">
  <a href="${esc(href)}" style="display:inline-block;padding:13px 26px;font:500 16px ${BODY};color:#1b1915;text-decoration:none;border-radius:999px">${esc(label)}</a></td></tr></table>`

const LISTS: Record<List, { why: string; off: string }> = {
  daily: { why: 'the daily update is on', off: 'Stop daily updates' },
  swaps: { why: 'swap emails are on', off: 'Stop swap emails' },
  admin: { why: "you're an admin and admin alerts are on", off: 'Stop admin alerts' },
  surveys: { why: 'survey emails are on', off: 'Stop survey emails' },
  weekly: { why: "you're an admin and the weekly report is on", off: 'Stop the weekly report' },
}

export const unsubscribeUrl = (ctx: Ctx, token: string, list: List) =>
  `${ctx.site.replace(/\/+$/, '')}/?unsubscribe=${encodeURIComponent(token)}&list=${list}`

function layout(ctx: Ctx, list: List, token: string, preheader: string, body: string) {
  const site = ctx.site.replace(/\/+$/, '')
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>Zuz</title>
<link href="https://fonts.googleapis.com/css2?family=Frank+Ruhl+Libre:wght@700&family=Rubik:wght@400;500;600&display=swap" rel="stylesheet">
<style>
  body{margin:0;padding:0;background:${LIGHT.bg}}
  a{color:inherit}
  @media (prefers-color-scheme: dark){
    body,.bg{background:${DARK.bg}!important}
    .card{background:${DARK.surface}!important;border-color:${DARK.line}!important}
    .ink,h1,h2,b{color:${DARK.ink}!important}
    .mute{color:${DARK.mute}!important}
    .row{border-color:${DARK.line}!important}
    .tag{background:${DARK.soft}!important;color:${DARK.mute}!important}
    .near{background:${DARK.soft}!important;color:${DARK.acc}!important}
    .usd{color:${DARK.usd}!important} .ils{color:${DARK.ils}!important}
    .btn{background:${DARK.acc}!important}
    .coin{background:${DARK.acc}!important}
  }
</style></head>
<body class="bg" style="margin:0;padding:0;background:${LIGHT.bg};color:${LIGHT.ink}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="bg" style="background:${LIGHT.bg}"><tr><td align="center" style="padding:24px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
<tr><td style="padding:0 6px 16px">
  <a href="${esc(site)}" style="text-decoration:none"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td class="coin" style="width:30px;height:30px;border-radius:50%;background:${LIGHT.acc};text-align:center;vertical-align:middle;font:700 17px/30px ${HEAD};color:#1b1915">ז</td>
    <td class="ink" style="padding-left:9px;font:700 26px/30px ${HEAD};color:${LIGHT.ink}">Zuz</td></tr></table></a>
</td></tr>
<tr><td class="card" style="background:${LIGHT.surface};border:1px solid ${LIGHT.line};border-radius:18px;padding:26px 24px;font:16px/1.5 ${BODY};color:${LIGHT.ink}">
${body}
</td></tr>
<tr><td class="mute" style="padding:18px 8px;font:13px/1.5 ${BODY};color:${LIGHT.mute}">
  You're getting this because ${LISTS[list].why}.
  <a href="${esc(unsubscribeUrl(ctx, token, list))}" style="color:inherit">${LISTS[list].off}</a> ·
  <a href="${esc(site)}/#me" style="color:inherit">Email settings</a> ·
  <a href="${esc(site)}/#feedback" style="color:inherit">Send feedback</a><br>
  Zuz never holds money and never asks for passwords or payment details by email.
</td></tr>
</table></td></tr></table></body></html>`
}

const h1 = (s: string) => `<h1 style="margin:0 0 10px;font:700 26px/1.15 ${HEAD};color:${LIGHT.ink}">${s}</h1>`
const p = (s: string, mute = false) => `<p class="${mute ? 'mute' : 'ink'}" style="margin:0 0 10px;color:${mute ? LIGHT.mute : LIGHT.ink}">${s}</p>`
const tip = (s: string) => `<p class="tag" style="margin:14px 0 0;padding:12px 14px;border-radius:12px;background:${LIGHT.soft};color:${LIGHT.mute};font-size:14px">${s}</p>`

/* ---------- each email ---------- */

function moneySent(x: Record<string, unknown>, site: string) {
  const c = str(x.currency) as Cur, from = str(x.from_name), m = str(x.method)
  const rounds = num(x.rounds), round = num(x.round)
  const subject = `${from} sent you ${money(x.amount, c)}. Did it arrive?`
  const where = m === 'Cash' ? 'in cash' : `by ${m}`
  const body = h1(`${esc(from)} sent you ${amt(x.amount, c)}`)
    + p(`${esc(where)}${rounds > 1 ? ` · round ${round} of ${rounds}` : ''}`, true)
    + p(m === 'Cash' ? 'Count the cash, then confirm in Zuz so the swap can go on.'
        : `Open your own ${esc(app(m))} app and check it's there, then confirm in Zuz so the swap can go on.`)
    + button(`${site}/#swaps`, 'Check and confirm')
    + (m === 'Cash' ? '' : tip("Don't go by a screenshot. Screenshots are easy to fake: only your own app shows what really arrived."))
  const text = `${from} sent you ${money(x.amount, c)} ${where}${rounds > 1 ? ` (round ${round} of ${rounds})` : ''}.\n\n`
    + (m === 'Cash' ? 'Count the cash, then confirm in Zuz.' : `Open your own ${app(m)} app and check it's there, then confirm in Zuz. Don't go by a screenshot.`)
    + `\n\nCheck and confirm: ${site}/#swaps`
  return { subject, preheader: `Check your ${app(m)} and confirm in Zuz.`, body, text }
}

function yourTurn(x: Record<string, unknown>, site: string) {
  const c = str(x.currency) as Cur, who = str(x.other_name), m = str(x.method), send = x.action === 'send'
  const rounds = num(x.rounds), round = num(x.round)
  const subject = send ? `Your turn: send ${money(x.amount, c)} to ${who}` : `Did ${who}'s ${money(x.amount, c)} arrive?`
  const how = m === 'Cash' ? 'in cash' : `by ${m}`
  const body = h1(send ? `Your turn to send ${amt(x.amount, c)} to ${esc(who)}` : `Did ${esc(who)}'s ${amt(x.amount, c)} arrive?`)
    + p(`${esc(how)}${rounds > 1 ? ` · round ${round} of ${rounds}` : ''} · nothing has happened in this swap for ${plural(num(x.idle_hours) >= 48 ? Math.floor(num(x.idle_hours) / 24) : 1, 'day')}`, true)
    + p(send ? `${esc(who)} is waiting for you. Their details are in the swap in Zuz.`
             : `${esc(who)} marked it as sent. Check your own ${esc(app(m))} and confirm, or report a problem if it isn't there.`)
    + button(`${site}/#swaps`, 'Open the swap')
    + tip(`Can't finish it? Open the swap to cancel before anything is sent, or report a problem.`)
  const text = `${send ? `It's your turn to send ${money(x.amount, c)} to ${who} ${how}.` : `${who} marked ${money(x.amount, c)} as sent ${how}. Check your own ${app(m)} and confirm.`}\n\nOpen the swap: ${site}/#swaps`
  return { subject, preheader: send ? `${who} is waiting for you.` : 'Check it arrived and confirm.', body, text }
}

function newMember(x: Record<string, unknown>, site: string, nudge: boolean) {
  const n = str(x.member_name), area = str(x.member_area), comm = str(x.community), browse = x.via === 'browse'
  const subject = nudge ? `${n} is waiting for your approval` : browse ? `${n} asked to join ${comm}` : `${n} joined ${comm}`
  const body = h1(nudge ? `${esc(n)} is waiting for your approval` : browse ? `${esc(n)} asked to join ${esc(comm)}` : `${esc(n)} joined ${esc(comm)}`)
    + p(`${area ? esc(area) + ' · ' : ''}${browse ? 'found you in Browse communities · ' : ''}unverified`, true)
    + p(nudge ? `They tried to swap and asked you to approve them. Until you do, they can look around but can't post, offer or swap.`
        : browse ? `They found ${esc(comm)} in Browse and don't have an invite. They see nothing inside until an admin approves them. Approve only people someone in the group knows.`
        : `They can look around, but can't post, offer or swap until an admin approves them. Approve only people someone in the group knows.`)
    + button(`${site}/#admin`, nudge ? 'Approve or remove' : 'Review in Zuz')
  const text = `${subject}${area ? ` (${area})` : ''}.\n\nThey can look around but can't swap until an admin approves them.\n\nApprove or remove: ${site}/#admin`
  return { subject, preheader: 'Approve or remove them in one tap.', body, text }
}

interface Section { community: string; requests: Req[]; more_requests: number; members: Mem[]; more_members: number }

function sectionsOf(x: Record<string, unknown>): Section[] {
  const fix = (o: Record<string, unknown>): Section => ({
    community: str(o.community),
    requests: (Array.isArray(o.requests) ? o.requests : []) as Req[], more_requests: num(o.more_requests),
    members: (Array.isArray(o.members) ? o.members : []) as Mem[], more_members: num(o.more_members),
  })
  // New payloads have one section per community; older ones are a single flat community.
  return Array.isArray(x.sections) ? (x.sections as Record<string, unknown>[]).map(fix) : [fix(x)]
}

function daily(x: Record<string, unknown>, site: string) {
  const secs = sectionsOf(x).filter(c => c.requests.length || c.members.length || c.more_requests || c.more_members)
  const nReq = secs.reduce((t, c) => t + c.requests.length + c.more_requests, 0)
  const nMem = secs.reduce((t, c) => t + c.members.length + c.more_members, 0)
  const where = secs.length === 1 ? secs[0].community : 'your communities'
  const bits = [nReq && plural(nReq, 'new request'), nMem && plural(nMem, 'new member')].filter(Boolean).join(' and ') || 'Nothing new'
  const subject = `${bits[0].toUpperCase()}${bits.slice(1)} in ${where}`
  const h2 = (t: string, big = false) => `<h2 style="margin:${big ? '22px 0 2px' : '16px 0 4px'};font:700 ${big ? 21 : 18}px ${HEAD};color:${LIGHT.ink}">${t}</h2>`
  const more = (n: number, what: string) => n > 0 ? p(`and ${plural(n, what)} more in the app`, true) : ''

  const block = (c: Section) => {
    const rows = c.requests.map(r => {
      const w = [r.area && esc(r.area), r.near ? `<span class="near" style="background:${LIGHT.soft};color:${LIGHT.acc};border-radius:99px;padding:1px 8px;font-size:12px;font-weight:600">near you</span>` : ''].filter(Boolean).join(' ')
      return `<tr><td class="row" style="padding:12px 0;border-top:1px solid ${LIGHT.line}">
      <b style="color:${LIGHT.ink}">${esc(r.name)}</b> <span class="mute" style="color:${LIGHT.mute};font-size:14px">${w}</span><br>
      wants ${amt(r.amount, r.want)} for ${amt(r.gives, other(r.want))}<br>
      <span class="mute" style="color:${LIGHT.mute};font-size:14px">$ ${esc((r.usd_methods || []).join('/'))} · ₪ ${esc((r.ils_methods || []).join('/'))}</span>
    </td></tr>`
    }).join('')
    const people = c.members.map(m => `<tr><td class="row" style="padding:10px 0;border-top:1px solid ${LIGHT.line}">
      <b style="color:${LIGHT.ink}">${esc(m.name)}</b>${m.area ? ` <span class="mute" style="color:${LIGHT.mute};font-size:14px">${esc(m.area)}</span>` : ''}
      ${m.unverified ? `<span class="tag" style="background:${LIGHT.soft};color:${LIGHT.mute};border-radius:99px;padding:1px 8px;font-size:12px;margin-left:4px">unverified</span>` : ''}
    </td></tr>`).join('')
    return (secs.length > 1 ? h2(esc(c.community), true) : '')
      + (c.requests.length ? h2('Open requests') + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>` : '')
      + more(c.more_requests, 'request')
      + (c.members.length ? h2('New members') + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${people}</table>` : '')
      + more(c.more_members, 'member')
  }

  const body = h1('Good morning')
    + p(`Here's what's new in ${esc(where)} since yesterday.`, true)
    + secs.map(block).join('')
    + button(site, 'Open Zuz')
  const textBlock = (c: Section) => (secs.length > 1 ? `== ${c.community} ==\n` : '')
    + (c.requests.length ? 'Open requests\n' + c.requests.map(r => `- ${r.name}${r.area ? ` (${r.area}${r.near ? ', near you' : ''})` : ''}: wants ${money(r.amount, r.want)} for ${money(r.gives, other(r.want))}, $ ${(r.usd_methods || []).join('/')}, ₪ ${(r.ils_methods || []).join('/')}`).join('\n') + '\n' : '')
    + (c.more_requests ? `and ${plural(c.more_requests, 'request')} more in the app\n` : '')
    + (c.members.length ? 'New members\n' + c.members.map(m => `- ${m.name}${m.area ? ` (${m.area})` : ''}${m.unverified ? ', unverified' : ''}`).join('\n') + '\n' : '')
    + (c.more_members ? `and ${plural(c.more_members, 'member')} more in the app\n` : '')
  const text = `Good morning. New in ${where} since yesterday:\n\n` + secs.map(textBlock).join('\n') + `\nOpen Zuz: ${site}`
  return { subject, preheader: bits, body, text }
}

function survey(token: string, site: string) {
  const link = `${site}/?survey=${encodeURIComponent(token)}`
  const subject = 'How is Zuz working for you? (1 minute)'
  const body = h1('How is Zuz working for you?')
    + p('You finished your first swap a few days ago. Five quick questions help us make Zuz better for everyone in the community.')
    + p('No sign-in needed. You can answer anonymously if you prefer.', true)
    + button(link, 'Answer 5 questions')
    + tip("We only ask once. Your answers go to the people who build Zuz, not to your community's admins.")
  const text = `You finished your first swap a few days ago. Five quick questions help us make Zuz better. No sign-in needed, and you can answer anonymously.\n\nAnswer 5 questions: ${link}`
  return { subject, preheader: 'Five quick questions, once.', body, text }
}

type Week = Record<string, unknown>
const DAY = (d: unknown) => { const t = new Date(str(d) + 'T12:00:00Z'); return isNaN(+t) ? str(d) : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }

function weekly(x: Record<string, unknown>, site: string) {
  const w = (x.week || {}) as Week, v = (x.prev || {}) as Week, comm = str(x.community)
  const pct = (a: unknown, b: unknown) => num(b) ? Math.round(100 * num(a) / num(b)) + '%' : '–'
  const hrs = (h: unknown) => h == null ? '–' : num(h) < 1 ? 'under 1 h' : num(h) < 48 ? `${Math.round(num(h) * 10) / 10} h` : `${Math.round(num(h) / 24 * 10) / 10} days`
  const delta = (k: string) => {
    const d = num(w[k]) - num(v[k])
    return d === 0 ? 'same as last week' : `${d > 0 ? '+' : '−'}${Math.abs(d)} vs last week`
  }
  const rows: [string, string, string][] = [
    ['New members', `${num(w.new_members)} · ${num(w.approved)} approved`, delta('new_members')],
    ['Requests posted', `${num(w.requests)} · ${pct(w.requests_with_offer, w.requests)} got an offer`, delta('requests')],
    ['Swaps finished', `${num(w.swaps_finished)} of ${num(w.swaps_started)} started`, delta('swaps_finished')],
    ['Cancelled · reported', `${num(w.swaps_cancelled)} · ${num(w.swaps_reported)}`, ''],
    ['Median time to finish', hrs(w.median_hours), ''],
    ['Volume finished', `${money(w.usd_volume, 'USD')} · ${money(w.ils_volume, 'ILS')}`, ''],
    ['People with 2+ swaps', String(num(w.repeat_swappers)), ''],
    ['Feedback', `${num(w.feedback)} · 👍 ${num(w.thumbs_up)} 👎 ${num(w.thumbs_down)}`, ''],
  ]
  const range = `${DAY(x.week_start)} – ${DAY(x.week_end)}`
  const subject = `This week in Zuz: ${comm}, ${plural(num(w.swaps_finished), 'swap')} finished`
  const table = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">` + rows.map(([k, val, d]) =>
    `<tr><td class="row" style="padding:10px 0;border-top:1px solid ${LIGHT.line}">
      <span class="mute" style="color:${LIGHT.mute};font-size:14px">${esc(k)}</span><br>
      <b style="color:${LIGHT.ink};font-size:17px">${esc(val)}</b>${d ? ` <span class="mute" style="color:${LIGHT.mute};font-size:13px">${esc(d)}</span>` : ''}
    </td></tr>`).join('') + '</table>'
  const body = h1('This week in Zuz')
    + p(`${esc(comm)} · ${esc(range)}`, true)
    + table
    + button(`${site}/#admin`, 'Open Stats')
    + tip('Totals only. Zuz does not track what any one person does.')
  const text = `This week in Zuz: ${comm}, ${range}\n\n` + rows.map(([k, val, d]) => `${k}: ${val}${d ? ` (${d})` : ''}`).join('\n') + `\n\nOpen Stats: ${site}/#admin`
  return { subject, preheader: `${num(w.swaps_finished)} finished, ${num(w.new_members)} new members.`, body, text }
}

export const REASONS: Record<string, string> = {
  no_show: "Didn't honour a swap", fake: 'Posting fake requests', scam: 'Scam or fraud',
  not_member: "Doesn't belong in the community", admin: 'Complaint about an admin', other: 'Something else',
}

function personReport(x: Record<string, unknown>, site: string) {
  const who = str(x.about_name), by = str(x.reporter_name), comm = str(x.community)
  const why = REASONS[str(x.reason)] || REASONS.other
  const subject = `${by} reported ${who} in ${comm}`
  const body = h1(`${esc(by)} reported ${esc(who)}`)
    + p(`${esc(comm)} · ${esc(why)}`, true)
    + p(`Read what they wrote in the Admin tab, then decide what to do. ${esc(who)} can't see reports about them.`)
    + button(`${site}/#admin`, 'Read the report')
  const text = `${by} reported ${who} in ${comm}: ${why}.\n\nRead the report in the Admin tab: ${site}/#admin`
  return { subject, preheader: why, body, text }
}

/* ---------- entry ---------- */

export function render(e: Outgoing, ctx: Ctx): Rendered {
  const site = ctx.site.replace(/\/+$/, '')
  const x = e.payload || {}
  const parts = e.kind === 'money_sent' ? moneySent(x, site)
    : e.kind === 'your_turn' ? yourTurn(x, site)
    : e.kind === 'new_member' ? newMember(x, site, false)
    : e.kind === 'nudge' ? newMember(x, site, true)
    : e.kind === 'survey' ? survey(e.token, site)
    : e.kind === 'weekly' ? weekly(x, site)
    : e.kind === 'person_report' ? personReport(x, site)
    : daily(x, site)
  const unsub = unsubscribeUrl(ctx, e.token, e.list)
  const headers: Record<string, string> = {}
  if (ctx.functionsUrl) {
    // One-click unsubscribe for mail apps (RFC 8058): they POST to this address.
    headers['List-Unsubscribe'] = `<${ctx.functionsUrl.replace(/\/+$/, '')}/send-emails?unsubscribe=${encodeURIComponent(e.token)}&list=${e.list}>, <${unsub}>`
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'
  }
  return {
    subject: parts.subject,
    html: layout(ctx, e.list, e.token, parts.preheader, parts.body),
    text: `${parts.text}\n\n--\nYou're getting this because ${LISTS[e.list].why}. ${LISTS[e.list].off}: ${unsub}\nZuz never holds money and never asks for passwords or payment details by email.`,
    headers,
  }
}
