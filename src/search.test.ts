import { describe, expect, it } from 'vitest'
import { match, parse } from './search'
import { inviteUrl, parseAuthMethods, returnUrl, shareMessage, toE164, whatsappLink, type BoardRow } from './lib'

const row = (o: Partial<BoardRow>): BoardRow => ({
  id: 'r', user_id: 'u', display_name: 'X', want: 'ILS', amount: 1100, remaining: 1100, rate: 3.6,
  usd_methods: ['Zelle'], ils_methods: ['Bit'], area: 'Katamon', note: null, visibility: 'all', created_at: '',
  tier: 'new', mutuals: [], completed: 0, ...o,
})

describe('parse', () => {
  it('reads the example from the WhatsApp group', () => {
    const q = parse('looking for someone to send me $300 in exchange for Bit or Cash in Jerusalem')!
    expect(q).toMatchObject({ amount: 300, cur: 'USD', want: 'USD', methods: ['Bit', 'Cash'], area: 'jerusalem' })
  })
  it('handles shekels and selling', () => {
    expect(parse('I have 1,500 shekels, want zelle')).toMatchObject({ amount: 1500, cur: 'ILS', want: 'USD' })
    expect(parse('selling $2k')).toMatchObject({ amount: 2000, cur: 'USD', want: 'ILS' })
  })
  it('uses the verb next to the amount, not any verb in the sentence', () => {
    expect(parse('I have 600 shekels, send me zelle')!.want).toBe('USD')
    expect(parse('need ₪2000, can pay you zelle')!.want).toBe('ILS')
    expect(parse('can someone send me zelle for 500 nis')!.want).toBe('USD')
    expect(parse('looking for bit, will send $200')!.want).toBe('ILS')
  })
  it('reads direction from the payment app', () => {
    expect(parse('send me bit, 1000')!.want).toBe('ILS')
    expect(parse('$400 for bit')!.want).toBe('USD')
  })
  it('guesses direction from the method alone', () => {
    expect(parse('bit')!.want).toBe('USD')
    expect(parse('zelle')!.want).toBe('ILS')
  })
})

describe('match', () => {
  const q = parse('send me $300 for bit')!
  it('keeps requests from people who give dollars', () => {
    expect(match(row({ want: 'ILS' }), q)?.why).toContain('amount fits')
    expect(match(row({ want: 'USD' }), q)).toBeNull()
  })
  it('ranks method matches higher', () => {
    expect(match(row({ ils_methods: ['Bit'] }), q)!.score).toBeGreaterThan(match(row({ ils_methods: ['PayBox'] }), q)!.score)
  })
})

describe('toE164', () => {
  it('normalises Israeli and US numbers', () => {
    expect(toE164('050-555-0142')).toBe('+972505550142')
    expect(toE164('(212) 555-0142')).toBe('+12125550142')
    expect(toE164('+44 20 7946 0958')).toBe('+442079460958')
    expect(toE164('123')).toBeNull()
  })
})

describe('sign-in settings', () => {
  it('reads VITE_AUTH_METHODS and defaults to Google', () => {
    expect(parseAuthMethods(undefined)).toEqual(['google'])
    expect(parseAuthMethods('')).toEqual(['google'])
    expect(parseAuthMethods('phone')).toEqual(['phone'])
    expect(parseAuthMethods(' Google , phone ')).toEqual(['google', 'phone'])
    expect(parseAuthMethods('twitter')).toEqual(['google'])
  })
  it('sends people back to the same address, invite code included', () => {
    expect(returnUrl('https://zuz.app/?invite=AB12CD34')).toBe('https://zuz.app/?invite=AB12CD34')
    expect(returnUrl('https://zuz.app/?invite=AB12CD34#swaps')).toBe('https://zuz.app/?invite=AB12CD34')
    expect(returnUrl('https://zuz.app/?invite=AB12CD34&code=xyz')).toBe('https://zuz.app/?invite=AB12CD34')
    expect(returnUrl('http://localhost:5173/')).toBe('http://localhost:5173/')
  })
})

describe('invite links', () => {
  it('use the public site address when set', () => {
    expect(inviteUrl('AB12CD34', 'https://zuz-tawny.vercel.app/', 'https://zuz-arielfine613-abc.vercel.app'))
      .toBe('https://zuz-tawny.vercel.app/?invite=AB12CD34')
  })
  it('fall back to where the app is open', () => {
    expect(inviteUrl('AB12CD34', '', 'http://localhost:5173')).toBe('http://localhost:5173/?invite=AB12CD34')
  })
  it('share on WhatsApp with the message and link', () => {
    const t = shareMessage('Jerusalem swaps', 'https://zuz-tawny.vercel.app/?invite=AB12CD34')
    expect(whatsappLink(t)).toBe('https://wa.me/?text=' + encodeURIComponent(t))
    expect(t).toContain('https://zuz-tawny.vercel.app/?invite=AB12CD34')
  })
})
