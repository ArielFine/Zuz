import { describe, expect, it } from 'vitest'
import { render, type Outgoing } from './emails.ts'
import { resendSender, runOnce, type Claimed, type Finish, type Mail } from './send.ts'

const ctx = { site: 'https://zuz.example/', functionsUrl: 'https://ref.supabase.co/functions/v1' }
// Payloads carry extra fields a careless template might leak. None of them may show up.
const secrets = { handle: 'dina@zelle-handle.test', receipt_path: 'swap/receipt.png', bank_account: 'IL-12-600-123456', phone: '050-555-0102' }
const base = { list: 'swaps' as const, to_name: 'Dina', token: 'tok-123' }
const samples: Outgoing[] = [
  { ...base, kind: 'money_sent', payload: { ...secrets, from_name: 'Avi', amount: 200, currency: 'ILS', method: 'Bit', round: 1, rounds: 3 } },
  { ...base, kind: 'your_turn', payload: { ...secrets, other_name: 'Avi', action: 'send', amount: 55.56, currency: 'USD', method: 'Zelle', round: 2, rounds: 3, idle_hours: 26 } },
  { ...base, kind: 'your_turn', payload: { ...secrets, other_name: 'Avi', action: 'confirm', amount: 200, currency: 'ILS', method: 'Bank transfer', round: 1, rounds: 1, idle_hours: 30 } },
  { ...base, list: 'admin', kind: 'new_member', payload: { ...secrets, member_name: 'Eli', member_area: 'Talpiot', community: 'Jerusalem swaps' } },
  { ...base, list: 'admin', kind: 'nudge', payload: { ...secrets, member_name: 'Eli', member_area: null, community: 'Jerusalem swaps' } },
  { ...base, list: 'daily', kind: 'daily', payload: { ...secrets, community: 'Jerusalem swaps', area: 'Katamon',
    requests: [{ name: 'Shira', want: 'USD', amount: 300, gives: 1080, usd_methods: ['Zelle'], ils_methods: ['Bit', 'Cash'], area: 'Katamon', near: true, ...secrets }],
    more_requests: 2, members: [{ name: '<Eli>', area: 'Talpiot', unverified: true }], more_members: 0 } },
]

describe('email templates', () => {
  for (const e of samples) it(`${e.kind}${e.kind === 'your_turn' ? ' ' + e.payload.action : ''}`, () => {
    const r = render(e, ctx)
    for (const s of Object.values(secrets)) {
      expect(r.html).not.toContain(s); expect(r.text).not.toContain(s); expect(r.subject).not.toContain(s)
    }
    const unsub = `https://zuz.example/?unsubscribe=tok-123&amp;list=${e.list}`
    expect(r.html).toContain(unsub)
    expect(r.text).toContain(`https://zuz.example/?unsubscribe=tok-123&list=${e.list}`)
    expect(r.headers['List-Unsubscribe']).toContain('https://ref.supabase.co/functions/v1/send-emails?unsubscribe=tok-123')
    expect(r.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(r.html).toContain('prefers-color-scheme: dark')
    expect(r.html).not.toContain('//#')   // links built from the site without double slashes
  })

  it('says the right thing', () => {
    const [sent, send, confirm, joined, nudge, daily] = samples.map(e => render(e, ctx))
    expect(sent.subject).toBe('Avi sent you ₪200. Did it arrive?')
    expect(sent.html).toContain("Don't go by a screenshot")
    expect(send.subject).toBe('Your turn: send $55.56 to Avi')
    expect(confirm.subject).toBe("Did Avi's ₪200 arrive?")
    expect(confirm.text).toContain('your own bank')
    expect(joined.subject).toBe('Eli joined Jerusalem swaps')
    expect(nudge.subject).toBe('Eli is waiting for your approval')
    expect(nudge.html).toContain('https://zuz.example/#admin')
    expect(daily.subject).toBe('3 new requests and 1 new member in Jerusalem swaps')
    expect(daily.html).toContain('near you')
    expect(daily.html).toContain('&lt;Eli&gt;')       // names are escaped
    expect(daily.html).not.toContain('<Eli>')
    expect(daily.html).toContain('unverified')
  })
})

describe('sender', () => {
  const claimed = (n: number): Claimed[] => Array.from({ length: n }, (_, i) =>
    ({ ...samples[0], id: `e${i}`, to_email: `p${i}@example.test`, attempts: 1 }))
  const fakeDb = (rows: Claimed[]) => {
    const done: Record<string, Finish> = {}
    return { done, db: { claim: async () => rows, finish: async (id: string, f: Finish) => { done[id] = f } } }
  }
  const noSleep = async () => {}

  it('sends each email once, with an idempotency key, and records it', async () => {
    const { db, done } = fakeDb(claimed(2))
    const mails: Mail[] = []
    const out = await runOnce({ db, ctx, from: 'Zuz <z@example.test>', sleep: noSleep, send: async m => { mails.push(m); return { ok: true, id: 'r-' + mails.length } } })
    expect(out).toEqual({ claimed: 2, sent: 2, failed: 0, held: 0 })
    expect(mails.map(m => m.to)).toEqual(['p0@example.test', 'p1@example.test'])
    expect(mails[0].idempotencyKey).toBe('zuz-email/e0')
    expect(done.e1).toEqual({ ok: true, providerId: 'r-2' })
  })

  it('stops at the provider limit and puts the rest back without using up their tries', async () => {
    const { db, done } = fakeDb(claimed(3))
    const out = await runOnce({ db, ctx, from: 'z@example.test', sleep: noSleep,
      send: async () => ({ ok: false, error: '429 daily_quota_exceeded', retry: true, quota: true }) })
    expect(out.held).toBe(3)
    expect(Object.values(done).every(f => f.retry && f.count === false)).toBe(true)
  })

  it('reads Resend answers', async () => {
    const reply = (status: number, body: object) => async () => new Response(JSON.stringify(body), { status })
    expect(await resendSender('k', 'https://mock', reply(200, { id: 'abc' }))(mailOf())).toEqual({ ok: true, id: 'abc' })
    expect(await resendSender('k', 'https://mock', reply(429, { name: 'daily_quota_exceeded', message: 'quota' }))(mailOf())).toMatchObject({ ok: false, quota: true })
    expect(await resendSender('k', 'https://mock', reply(422, { name: 'validation_error', message: 'domain not verified' }))(mailOf())).toMatchObject({ ok: false, retry: false })
    expect(await resendSender('k', 'https://mock', reply(503, {}))(mailOf())).toMatchObject({ ok: false, retry: true })
    let sent: RequestInit | undefined
    await resendSender('key-1', 'https://mock', async (_u, init) => { sent = init; return new Response('{"id":"x"}') })(mailOf())
    expect((sent!.headers as Record<string, string>)['Idempotency-Key']).toBe('zuz-email/e0')
    expect((sent!.headers as Record<string, string>).Authorization).toBe('Bearer key-1')
  })
  const mailOf = (): Mail => ({ to: 'a@example.test', from: 'z@example.test', subject: 's', html: 'h', text: 't', headers: {}, idempotencyKey: 'zuz-email/e0', tags: [] })
})
