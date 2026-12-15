// Three-person browser test against a local Supabase (npx supabase start; npm run dev).
// Needs Playwright with Chromium. Run on a fresh database: npx supabase db reset && node scripts/e2e.cjs
const { chromium } = require('playwright')
const fs = require('fs')
const os = require('os')
const path = require('path')

const URL = process.env.APP_URL || 'http://localhost:5173/'
const OUT = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'zuz-e2e-'))
const RECEIPT = path.join(OUT, 'receipt.png')
fs.writeFileSync(RECEIPT, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))

const log = (...a) => console.log('•', ...a)
const errors = []

async function person(browser, phone) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const p = await ctx.newPage()
  p.on('pageerror', e => errors.push(`${phone}: ${e.message}`))
  p.on('console', m => { if (m.type() === 'error' && !/fonts|frankfurter|Failed to load resource/.test(m.text())) errors.push(`${phone}: ${m.text()}`) })
  await p.goto(URL)
  // Google is the main sign-in; the test numbers sit behind the phone link (VITE_AUTH_METHODS=google,phone).
  const more = p.locator('text=Use your phone number instead')
  if (await more.count()) await more.click()
  await p.fill('#phone', phone)
  await p.click('text=Send code')
  await p.fill('#code', '123456')
  await p.click('button:has-text("Sign in")')
  await p.waitForSelector('#code', { state: 'detached' })
  return p
}
const tab = (p, name) => p.click(`nav >> text=${name}`)

;(async () => {
  const b = await chromium.launch()

  // 1. Avi starts the community.
  const avi = await person(b, '050-555-0101')
  await avi.click('text=Start a new community')
  await avi.fill('#cname', 'Jerusalem swaps')
  await avi.fill('#name', 'Avi')
  await avi.fill('#area', 'Baka')
  await avi.click('text=Create community')
  await tab(avi, 'Admin')
  const code = (await avi.textContent('.code')).trim()
  log('community created, invite code', code)

  // 1b. "Continue with Google" from an invite link asks Supabase to send people back to that same link.
  {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } })
    const g = await ctx.newPage()
    const invite = URL + '?invite=' + code
    let asked = null
    await g.route('**/auth/v1/authorize**', r => { asked = new globalThis.URL(r.request().url()); r.abort() })
    await g.goto(invite)
    await g.waitForSelector('text=your invite code will be filled in')
    await g.click('text=Continue with Google')
    for (let i = 0; i < 50 && !asked; i++) await g.waitForTimeout(100)
    if (!asked) throw new Error('Google sign-in never reached Supabase')
    const q = asked.searchParams
    if (q.get('provider') !== 'google') throw new Error('provider was ' + q.get('provider'))
    if (q.get('redirect_to') !== invite) throw new Error('redirect_to was ' + q.get('redirect_to'))
    if (!q.get('code_challenge')) throw new Error('no PKCE code_challenge')
    log('Google sign-in from an invite link returns to', q.get('redirect_to'))
    await ctx.close()
  }

  // 2. Dina joins through the invite link and waits.
  const dina = await person(b, '050-555-0102')
  await dina.goto(URL + '?invite=' + code)
  await dina.fill('#name', 'Dina')
  await dina.fill('#area', 'Katamon')
  await dina.click('text=Ask to join')
  await dina.waitForSelector('text=Almost in')
  log('Dina is waiting for approval')

  // 3. Avi approves Dina.
  await avi.reload(); await tab(avi, 'Admin')
  await avi.click('button:has-text("Approve")')
  await avi.waitForSelector('text=Dina approved')
  await dina.click('text=Check now')
  await dina.waitForSelector('nav >> text=Board')
  log('Dina approved and in')

  // 4. Dina adds payment details, then uses the swap box: has dollars, wants ₪600.
  await tab(dina, 'Me')
  await dina.fill('#pm-Zelle', 'dina@example.com')
  await dina.fill('#pm-Bit', '050-555-0102')
  await dina.click('button:has-text("Save")')
  await dina.waitForSelector('text=Saved')
  await tab(dina, 'Board')
  await dina.click('button.flip')                       // I have $ → I want ₪
  await dina.fill('#want', '600')
  log('Dina\'s box: has $' + await dina.inputValue('#have') + ', wants ₪' + await dina.inputValue('#want'))
  await dina.click('button:has-text("Post this as a request")')
  if (await dina.inputValue('#na') !== '600' || await dina.inputValue('#nw') !== 'ILS') throw new Error('post form not prefilled from the box')
  await dina.fill('#nn', 'Need shekels for the shuk')
  await dina.click('.dialog button:has-text("Post request")')
  await dina.waitForSelector('text=Your request for')
  log('Dina posted from the prefilled form')

  // 5. Avi types a sentence into the box; it sets direction and amount and finds Dina.
  await tab(avi, 'Board')
  await avi.fill('#extra', 'I have 600 shekels, send me zelle')
  await avi.waitForSelector('.req')
  log('Avi\'s box reads it as: has ₪' + await avi.inputValue('#have') + ', wants $' + await avi.inputValue('#want'))
  log('match row:', (await avi.textContent('.req')).replace(/\s+/g, ' ').trim())

  // 6. Avi opens the row and takes it all. Not connected, so the rounds are explained.
  await avi.click('.req')
  await avi.click('.dialog button:has-text("Take all")')
  log('stranger tip:', (await avi.textContent('.dialog .tip')).replace(/\s+/g, ' ').trim().slice(0, 80) + '…')
  await avi.click('.dialog button:has-text("Start swap")')
  await avi.waitForSelector('.swap')
  log('tracker:', await avi.textContent('.dots'))

  // 7. Whoever's turn it is acts, until the swap is done. Sends need a receipt.
  for (const p of [avi, dina]) await tab(p, 'Swaps')
  let steps = 0
  for (let guard = 0; guard < 30 && steps < 12; guard++) {
    let acted = false
    for (const p of [avi, dina]) {
      await p.waitForTimeout(500)
      const btn = p.locator('.now button.btn').first()
      if (!(await btn.count())) continue
      const prompt = (await p.textContent('.now p')).trim()
      if (steps < 2) log('prompt:', prompt)
      const txt = await btn.textContent()
      await btn.click()
      if (txt.includes('sent')) {
        if (steps === 0) {
          await p.click('.dialog button:has-text("I sent it")')
          await p.waitForSelector('text=Add a screenshot')
        }
        await p.setInputFiles('#rc', RECEIPT)
        await p.click('.dialog button:has-text("I sent it")')
      } else {
        if (steps === 1) log('confirm tip:', (await p.textContent('.dialog .tip')).trim())
        await p.click('.dialog button:has-text("Yes, it arrived")')
      }
      await p.waitForSelector('.dialog', { state: 'detached' })
      steps++; acted = true
      if (steps === 1) log('Dina meanwhile sees:', (await dina.textContent('.now')).trim())
      if (steps === 2) {
        await dina.click('text=Show all steps')
        const [popup] = await Promise.all([dina.context().waitForEvent('page'), dina.locator('.steps button:has-text("Receipt")').first().click()])
        log('receipt opens through a signed link:', popup.url().includes('/storage/v1/object/sign/receipts/'))
        await popup.close()
      }
    }
    if (!acted) await avi.waitForTimeout(800)
  }
  await avi.waitForSelector('text=Finished')
  log('swap finished after', steps, 'steps')

  // 8. Someone who was never approved can't get in.
  const eli = await person(b, '050-555-0103')
  await eli.goto(URL + '?invite=' + code)
  await eli.fill('#name', 'Eli'); await eli.click('text=Ask to join')
  await eli.waitForSelector('text=Almost in')
  log('unapproved person is held at the door')

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors')
  await b.close()
  if (errors.length) process.exit(1)
})().catch(e => { console.error('FAILED:', e.message); console.log(errors.join('\n')); process.exit(1) })
