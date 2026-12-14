import { BoardRow, Currency, METHODS, Method, conv, other } from './lib'

export interface Query {
  amount: number | null
  cur: Currency | null
  want: Currency | null      // what the searcher wants to receive
  methods: Method[]
  area: string | null
}

const AREAS = ['jerusalem', 'katamon', 'baka', 'rechavia', 'german colony', 'har nof', 'ramot',
  'talpiot', 'arnona', 'givat shaul', 'beit shemesh', 'efrat', 'modiin', 'tel aviv', 'raanana']

/** Reads a plain-language search like "send me $300 for Bit or cash in Jerusalem". */
export function parse(text: string): Query | null {
  const t = text.toLowerCase().trim()
  if (!t) return null
  const n = t.match(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/)
  const amount = n ? Number(n[1].replace(/,/g, '')) * (n[2] ? 1000 : 1) : null
  const usdWord = /\$|usd|dollar/.test(t)
  const ilsWord = /₪|nis\b|ils\b|shekel|שקל/.test(t)
  const cur: Currency | null =
    /\$\s*\d|\d[\d,.]*k?\s*(usd|dollar)/.test(t) ? 'USD'
    : /₪\s*\d|\d[\d,.]*k?\s*(nis|ils|shekel|₪|שקל)/.test(t) ? 'ILS'
    : usdWord && !ilsWord ? 'USD' : ilsWord && !usdWord ? 'ILS' : null
  const methods = METHODS.filter(m => t.includes(m.toLowerCase().split(' ')[0]))
  const methodCur = (m: string): Currency | null => m === 'zelle' ? 'USD' : m === 'bit' || m === 'paybox' ? 'ILS' : null
  const AMT = String.raw`(?:about |around |like )?[$₪]?\s*\d`
  const RECEIVE = '(?:send me|need|want|get|receive|looking for|buy)'
  const WORDS = String.raw`(?:(?!for\b)\w+\s+){0,2}?`  // a few words, but "for 500" is a price, not the amount wanted
  const GIVE = '(?:have|has|sell|selling|give|giving|offer|offering|got)'
  let want: Currency | null = null
  // 1. The verb right before the amount decides: "I have 600 shekels" vs "need $300".
  if (cur && new RegExp(`${GIVE}\\s+${WORDS}${AMT}`).test(t)) want = other(cur)
  else if (cur && new RegExp(`${RECEIVE}\\s+${WORDS}${AMT}`).test(t)) want = cur
  // 2. "send me zelle" means they want what Zelle carries; "for bit" means they pay by Bit.
  if (!want) {
    const recv = t.match(new RegExp(`${RECEIVE}\\s+(?:a |by |via |on )?(zelle|bit|paybox)`))
    const pay = t.match(/(?:for|exchange for|pay(?: you)?(?: by| with| via)?|by|via)\s+(zelle|bit|paybox)/)
    if (recv) want = methodCur(recv[1])
    else if (pay) want = other(methodCur(pay[1])!)
  }
  // 3. Looser verb anywhere in the sentence.
  if (!want && cur) {
    if (new RegExp(GIVE).test(t)) want = other(cur)
    else if (new RegExp(RECEIVE).test(t)) want = cur
  }
  // 4. Only a method named: Bit users want dollars, Zelle users want shekels.
  if (!want && methods.length) {
    if (methods.some(m => m === 'Bit' || m === 'PayBox')) want = 'USD'
    else if (methods.includes('Zelle')) want = 'ILS'
  }
  return { amount, cur, want, methods, area: AREAS.find(a => t.includes(a)) ?? null }
}

/** Scores a request against a search. null means it doesn't fit at all. */
export function match(r: BoardRow, q: Query): { score: number; why: string[] } | null {
  let score = 0
  const why: string[] = []
  if (q.want) {
    if (r.want !== other(q.want)) return null
    score += 3
    why.push(`they give ${q.want === 'USD' ? 'dollars' : 'shekels'}`)
  }
  if (q.amount && q.cur) {
    const theirs = r.want === q.cur ? r.remaining : conv(r.remaining, r.want, r.rate)
    const fit = Math.min(theirs, q.amount) / Math.max(theirs, q.amount)
    score += fit * 3
    if (fit > 0.6) why.push('amount fits')
    else if (theirs > q.amount) why.push('partial offer possible')
  }
  if (q.methods.length) {
    const both = q.methods.filter(m => r.usd_methods.includes(m) || r.ils_methods.includes(m))
    if (both.length) { score += 2; why.push(both.join(' / ')) } else score -= 2
  }
  if (q.area && q.area !== 'jerusalem' && r.area?.toLowerCase().includes(q.area)) {
    score += 1; why.push('same area')
  }
  score += r.tier === 'circle' ? 1 : r.tier === 'fof' ? 0.5 : 0
  return { score, why }
}

export function describe(q: Query): string {
  return [
    q.want && `you want ${q.want === 'USD' ? 'dollars' : 'shekels'}`,
    q.amount && `about ${q.cur === 'ILS' ? '₪' : '$'}${q.amount.toLocaleString()}`,
    q.methods.length && `via ${q.methods.join(' or ')}`,
    q.area && `near ${q.area}`,
  ].filter(Boolean).join(', ')
}
