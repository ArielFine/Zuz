// Three-person browser test against a local Supabase.
//   npx supabase start && npx supabase db reset
//   VITE_SITE_URL=https://zuz.example.test npm run dev         (app on :5173)
//   node scripts/mock-resend.cjs 8787                           (stand-in for Resend)
//   npx supabase functions serve --env-file <file>              (the send-emails function; see README)
//   node scripts/e2e.cjs
// Needs Playwright with Chromium. Set E2E_EMAILS=0 to skip the email checks.
const { chromium } = require('playwright')
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const SITE = process.env.E2E_SITE_URL || 'https://zuz.example.test'   // what VITE_SITE_URL is set to for the dev server
const MOCK = process.env.MOCK_RESEND || 'http://127.0.0.1:8787'
const FN = 'http://127.0.0.1:54321/functions/v1/send-emails'
const EMAILS = process.env.E2E_EMAILS !== '0'
/** Runs SQL on the local database as the postgres user. */
const sql = q => {
  const r = spawnSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-tAc', q], { env: { ...process.env, PGPASSWORD: 'postgres' }, encoding: 'utf8' })
  if (r.status) throw new Error(r.stderr)
  return r.stdout.trim()
}
const getJSON = async (u, init) => (await fetch(u, init)).json()

const URL = process.env.APP_URL || 'http://localhost:5173/'
const OUT = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'zuz-e2e-'))
fs.mkdirSync(OUT, { recursive: true })
const RECEIPT = path.join(OUT, 'receipt.png')
fs.writeFileSync(RECEIPT, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))

const log = (...a) => console.log('•', ...a)
const errors = []

async function person(browser, phone, email) {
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
  // Google sign-in gives everyone an email address; phone test users get one here.
  if (email) sql(`update auth.users set email = '${email}' where phone like '%${phone.replace(/\D/g, '').slice(1)}'`)
  return p
}
const tab = (p, name) => p.click(`nav >> text=${name}`)

;(async () => {
  const b = await chromium.launch()
  if (EMAILS) {
    // Tell the database where the function is (the live site does this once in Vault), and start clean.
    sql(`delete from vault.secrets where name = 'zuz_functions_url'; select vault.create_secret('http://supabase_kong_zuz:8000/functions/v1', 'zuz_functions_url')`)
    await fetch(MOCK + '/emails', { method: 'DELETE' })
  }

  // 1. Avi starts the community.
  const avi = await person(b, '050-555-0101', 'avi@example.test')
  if (process.env.DEBUG_RT) avi.on('websocket', ws => ws.on('framereceived', f => {
    const t = String(f.payload); if (/profiles|nudges|"system"|phx_close|phx_error/.test(t)) console.log('  [rt]', t.slice(0, 220))
  }))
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

  // 1c. Anyone can share Zuz; the link uses the public address (VITE_SITE_URL), not the one the app is open on.
  await tab(avi, 'Board')
  let shared = null
  await avi.context().route('https://wa.me/**', r => { shared = r.request().url(); r.abort() })
  await avi.click('.listhead button:has-text("Share Zuz")')
  for (let i = 0; i < 50 && !shared; i++) await avi.waitForTimeout(100)
  const sharedText = decodeURIComponent(new globalThis.URL(shared).searchParams.get('text'))
  if (!sharedText.includes(`${SITE}/?invite=${code}`)) throw new Error('share link was: ' + sharedText)
  log('Share Zuz opens WhatsApp with:', sharedText)

  // 2. Dina joins through the invite link and is in straight away, unverified.
  const dina = await person(b, '050-555-0102', 'dina@example.test')
  await dina.goto(URL + '?invite=' + code)
  await dina.fill('#name', 'Dina')
  await dina.fill('#area', 'Katamon')
  await dina.click('button:has-text("Join")')
  await dina.waitForSelector('nav >> text=Board')
  await tab(dina, 'Me')
  await dina.waitForSelector('.badge:has-text("Waiting for admin approval")')
  log('Dina is in straight away, marked "Waiting for admin approval"')

  // 2b. She can't post yet: the popup offers a nudge, once a day.
  await tab(dina, 'Board')
  await dina.click('button:has-text("Post this as a request")')
  log('popup:', (await dina.textContent('.dialog p')).trim())
  await dina.click('.dialog button:has-text("Nudge the admin")')
  await dina.waitForSelector('.dialog >> text=The admins got a note from you')
  await dina.click('.dialog button:has-text("OK")')
  await dina.click('button:has-text("Post this as a request")')
  await dina.click('.dialog button:has-text("Nudge the admin")')
  log('second nudge:', (await dina.textContent('.dialog .err')).trim())
  await dina.click('.dialog button:has-text("Not now")')

  // 3. Avi is told right away (count on the Admin tab, a note on the board), and approves her in one tap.
  await avi.waitForSelector('nav a[href="#admin"] .count:has-text("1")', { timeout: 15000 })
    .catch(async e => { console.log('Avi nav:', await avi.textContent('nav')); await avi.screenshot({ path: path.join(OUT, 'fail.png') }); throw e })
  await avi.waitForSelector('.notice:has-text("Dina joined and is waiting for approval")')
  log('Avi sees:', (await avi.textContent('.notice p')).trim())
  await tab(avi, 'Admin')
  await avi.waitForSelector('.waiting:has-text("Nudged you")')
  await avi.click('.waiting button:has-text("Approve")')
  await avi.waitForSelector('text=Dina approved')
  await tab(dina, 'Me')
  await dina.waitForSelector('.badge', { state: 'detached', timeout: 15000 })
  log('Dina approved and her screen updated by itself')

  // 4. Dina adds payment details and her Israeli bank account, then uses the swap box: has dollars, wants ₪600.
  await dina.fill('#pm-Zelle', 'dina@example.com')
  await dina.fill('#pm-Bit', '050-555-0102')
  await dina.fill('#il-holder', 'Dina Levi'); await dina.fill('#il-bank', '12 Hapoalim')
  await dina.fill('#il-branch', '600'); await dina.fill('#il-account', '123456')
  await dina.fill('#us-routing', '123')
  await dina.click('button:has-text("Save")')
  log('half-filled US account:', (await dina.textContent('form .err')).trim())
  await dina.fill('#us-routing', '')
  await dina.click('button:has-text("Save")')
  await dina.waitForSelector('text=Saved')
  if (sql(`select bank || ' ' || branch from bank_details where currency = 'ILS'`) !== '12 Hapoalim 600') throw new Error('bank details not saved')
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

  // 8. Eli joins and can look around, but every swap action stops at the approval popup.
  const eli = await person(b, '050-555-0103', 'eli@example.test')
  await eli.goto(URL + '?invite=' + code)
  await eli.fill('#name', 'Eli'); await eli.fill('#area', 'Talpiot'); await eli.click('button:has-text("Join")')
  await eli.waitForSelector('nav >> text=Board')
  await eli.click('button:has-text("Post this as a request")')
  await eli.waitForSelector('.dialog >> text=still needs admin approval')
  await eli.click('.dialog button:has-text("Nudge the admin")')
  await eli.waitForSelector('.dialog >> text=The admins got a note from you')
  await eli.click('.dialog button:has-text("OK")')
  await tab(avi, 'People')
  await avi.waitForSelector('.rows li:has-text("Eli") .tag:has-text("unverified")')
  log('Eli is in, unverified and blocked from swapping (the database tests cover the rules); others see the label')

  // 9. More activity for the emails: Dina posts two requests, Avi takes one.
  const dinaId = sql(`select id from profiles where display_name = 'Dina'`)
  const comm = sql(`select id from communities where name = 'Jerusalem swaps'`)
  sql(`insert into requests (user_id, community_id, want, amount, rate, usd_methods, ils_methods, area) values
       ('${dinaId}', '${comm}', 'USD', 50, 3.6, '{Zelle}', '{Bit}', 'Katamon'),
       ('${dinaId}', '${comm}', 'ILS', 720, 3.6, '{Zelle}', '{Bit,Cash}', 'Katamon')`)
  await tab(avi, 'Board'); await avi.reload()
  await avi.click('.req:has-text("$50")')
  await avi.click('.dialog button:has-text("Take all")')
  await avi.click('.dialog button:has-text("Start swap")')
  await avi.waitForSelector('.swap')
  log('Avi took Dina\'s $50 request')

  if (EMAILS) await checkEmails({ b, code })
  await moreCommunities({ b, avi, dina, eli })

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors')
  await b.close()
  if (errors.length) process.exit(1)
})().catch(e => { console.error('FAILED:', e.message); console.log(errors.join('\n')); process.exit(1) })

/* ---------- emails: database -> scheduled job -> send-emails function -> (mock) Resend ---------- */

async function flush() {
  const secret = sql(`select decrypted_secret from vault.decrypted_secrets where name = 'zuz_cron_secret'`)
  for (let i = 0; i < 10; i++) {
    const r = await getJSON(FN, { method: 'POST', headers: { 'x-zuz-cron': secret } })
    if (!r.claimed) return
  }
}

async function checkEmails({ b }) {
  // The scheduled job wakes the function every minute while emails wait. Give it the chance to.
  for (let i = 0; i < 80 && sql(`select count(*) from net._http_response where status_code = 200`) === '0'; i++) await new Promise(r => setTimeout(r, 1000))
  const byCron = Number(sql(`select count(*) from net._http_response where status_code = 200`))
  if (!byCron) throw new Error('the scheduled job never reached the send-emails function')
  log('the scheduled job called send-emails', byCron, 'time(s)')

  // A day later with nothing done: the "your turn" reminder. The next morning: the daily update.
  const next = sql(`select enqueue_reminders(now() + interval '25 hours')`)
  const morning = sql(`select (case when (now() at time zone 'Asia/Jerusalem')::time < '08:30'
       then date_trunc('day', now() at time zone 'Asia/Jerusalem') + interval '8 hours 30 minutes'
       else date_trunc('day', now() at time zone 'Asia/Jerusalem') + interval '1 day 8 hours 30 minutes' end) at time zone 'Asia/Jerusalem'`)
  const daily = sql(`select enqueue_daily('${morning}')`)
  log(`queued ${next} reminder(s) and ${daily} daily update(s)`)
  await flush()

  const mails = await getJSON(MOCK + '/emails')
  const to = who => mails.filter(m => [].concat(m.to).join(',').startsWith(who + '@'))
  const count = (who, re) => to(who).filter(m => re.test(m.subject)).length
  const table = ['avi', 'dina', 'eli'].map(w => `${w}: ${to(w).map(m => m.subject).join(' | ')}`)
  for (const t of table) log(t)
  const expect = (ok, what) => { if (!ok) throw new Error('email check failed: ' + what); log('ok:', what) }
  expect(count('avi', /^Dina joined/) === 1 && count('avi', /^Eli joined/) === 1, 'Avi (admin) told about each new member once')
  expect(count('avi', /Dina is waiting for your approval/) === 1 && count('avi', /Eli is waiting/) === 1, 'Avi told about each nudge (second nudge in a day was refused)')
  expect(count('dina', /joined|waiting for your approval/) === 0, 'only admins get member emails')
  expect(count('avi', /^Dina sent you/) === 3 && count('dina', /^Avi sent you/) === 3, 'each payment marked sent emails the person receiving it')
  expect(count('avi', /^Your turn: send \$16\.67 to Dina/) === 1, 'reminder to whoever the swap waits on')
  expect(to('avi').concat(to('dina'), to('eli')).filter(m => /in Jerusalem swaps$/.test(m.subject)).length === 3, 'daily update for all three')
  expect(count('eli', /sent you|Your turn/) === 0, 'unverified member gets no swap emails')
  const all = JSON.stringify(mails)
  expect(!/dina@example\.com|050-555-0102|Hapoalim|123456|receipt/i.test(all), 'no payment handles, bank details or receipts in any email')
  expect(mails.every(m => m.headers['List-Unsubscribe'] && /\?unsubscribe=[0-9a-f-]+&amp;list=/.test(m.html)), 'every email has an unsubscribe link')
  expect(new Set(mails.map(m => m.key)).size === mails.length, 'no duplicates (one idempotency key per email)')

  // The unsubscribe link works without signing in, and can be undone.
  const digest = to('avi').find(m => /in Jerusalem swaps$/.test(m.subject))
  const link = digest.text.match(/https?:\/\/\S+\?unsubscribe=\S+&list=daily/)[0]
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  await p.goto(link)
  await p.waitForSelector('h1:has-text("unsubscribed")')
  expect(sql(`select daily from email_prefs e join profiles p on p.id = e.user_id where p.display_name = 'Avi'`) === 'f', 'unsubscribe link (signed out) turns off the daily update')
  await p.click('button:has-text("Undo")')
  await p.waitForSelector('h1:has-text("back on")')
  // Mail apps' one-click button posts to the function.
  const token = new globalThis.URL(link).searchParams.get('unsubscribe')
  const r = await fetch(`${FN}?unsubscribe=${token}&list=swaps`, { method: 'POST' })
  expect(r.ok && sql(`select daily::text || swaps::text from email_prefs where token = '${token}'`) === 'truefalse', 'one-click unsubscribe from the mail app')
  fs.mkdirSync(path.join(OUT, 'mail'), { recursive: true })
  for (const m of mails) fs.writeFileSync(path.join(OUT, 'mail', `${m.id}.json`), JSON.stringify(m))
  log('emails saved to', path.join(OUT, 'mail'))
}

/* ---------- several communities, Browse, People you know, feedback, survey, Stats, weekly report ---------- */

async function moreCommunities({ b, avi, dina, eli }) {
  const expect = (ok, what) => { if (!ok) throw new Error('check failed: ' + what); log('ok:', what) }
  const role = (who, c) => sql(`select m.role from community_members m join profiles p on p.id = m.user_id join communities c on c.id = m.community_id
                                where p.display_name = '${who}' and c.name = '${c}'`)
  const switchTo = async (p, name) => {
    await p.click('.switcher .here')
    await p.click(`.menu button:has-text("${name}")`)
    await p.waitForSelector(`.switcher .here b:has-text("${name}")`)
  }

  // Avi describes Jerusalem swaps and lists it in Browse (communities start unlisted).
  await tab(avi, 'Admin')
  await avi.fill('#cs-desc', 'Dollars and shekels between neighbours in Jerusalem.')
  await avi.click('section:has(#cs-desc) button:has-text("Save")')
  await avi.click('#cs-listed')
  await avi.waitForSelector('#cs-listed[aria-checked="true"]')
  expect(sql(`select listed::text || ' ' || description from communities where name = 'Jerusalem swaps'`).startsWith('true Dollars'), 'admin lists the community with a description')

  // Avi starts a second community from the switcher, and lists it too.
  await avi.click('.switcher .here')
  await avi.click('.menu a:has-text("start a community")')
  await avi.click('text=Start a new community')
  if (await avi.locator('#name').count()) throw new Error('asked for a name again')
  await avi.fill('#cname', 'Old City')
  await avi.click('button:has-text("Create community")')
  await avi.waitForSelector('.switcher .here b:has-text("Old City")')
  await tab(avi, 'Admin')
  await avi.fill('#cs-desc', 'Swaps around the Old City and the Jewish Quarter.')
  await avi.click('section:has(#cs-desc) button:has-text("Save")')
  await avi.click('#cs-listed')
  await avi.waitForSelector('#cs-listed[aria-checked="true"]')
  log('Avi now runs two communities')

  // Eli (still unverified in Jerusalem swaps) browses and asks to join Old City.
  await eli.click('footer a:has-text("Browse communities")')
  await eli.waitForSelector('.communities li:has-text("Old City")')
  const listed = await eli.locator('.communities li').allTextContents()
  log('Eli sees in Browse:', listed.map(t => t.replace(/\s+/g, ' ').trim()).join(' | '))
  expect(listed.length === 2, 'Browse shows the two listed communities')
  if (!listed[0].includes("you're in · unverified")) throw new Error('Jerusalem swaps should say Eli is in, unverified')
  await eli.click('.communities li:has-text("Old City") button:has-text("Ask to join")')
  await eli.waitForSelector('.switcher .here b:has-text("Old City")')   // straight to the waiting card
  await eli.waitForSelector('.waitcard')
  expect(await eli.locator('nav').count() === 0 || !(await eli.locator('.req').count()), 'a Browse joiner sees nothing inside until approved')
  expect(role('Eli', 'Old City') === 'pending', 'Eli is pending in Old City')

  // Avi approves Eli in Old City. That does not approve Eli in Jerusalem swaps.
  await tab(avi, 'Admin')
  await avi.waitForSelector('.waiting:has-text("Eli")', { timeout: 15000 })
  await avi.click('.waiting:has-text("Eli") button:has-text("Approve")')
  await avi.waitForSelector('text=Eli approved')
  await eli.waitForSelector('.waitcard', { state: 'detached', timeout: 15000 })
  expect(role('Eli', 'Old City') === 'member' && role('Eli', 'Jerusalem swaps') === 'pending', 'approval in one community does not carry to another')

  // Dina marks Avi "I know them"; People you know lists Avi.
  await tab(dina, 'People')
  await dina.click('.rows li:has-text("Avi") button:has-text("I know them")')
  await dina.waitForSelector('.rows li:has-text("Avi") >> text=You know them')
  expect((await dina.textContent('section:has(h2:has-text("People you know"))')).includes('Avi'), 'People you know shows Avi')

  // Dina sends feedback with a screenshot, rates the finished swap, and reports Eli.
  await dina.click('footer a:has-text("Send feedback")')
  await dina.click('label:has-text("Idea")')
  await dina.fill('#fb-body', 'Show the rate history on the board')
  await dina.setInputFiles('#fb-shot', RECEIPT)
  await dina.click('button:has-text("Send feedback")')
  await dina.waitForSelector('h1:has-text("Thank you")')
  expect(sql(`select count(*) from feedback where kind = 'idea' and screenshot_path is not null`) === '1', 'feedback saved with its screenshot')

  await tab(dina, 'Swaps')
  await dina.waitForSelector('.rate-card')
  await dina.click('.rate-card button[aria-label="It went well"]')
  await dina.fill('.rate-card textarea', 'Quick and easy')
  await dina.click('.rate-card button:has-text("Send")')
  await dina.waitForSelector('.rate-card', { state: 'detached' })
  await tab(avi, 'Board'); await switchTo(avi, 'Jerusalem swaps')
  await tab(avi, 'Swaps')
  await avi.waitForSelector('.rate-card')
  await avi.click('.rate-card button[aria-label="Dismiss"]')
  await avi.waitForSelector('.rate-card', { state: 'detached' })
  expect(sql(`select string_agg(coalesce(rating, 'dismissed'), ',' order by rating) from feedback where kind = 'swap'`) === 'up,dismissed', 'post-swap card: one 👍, one dismissed, each shown once')

  await tab(dina, 'People')
  await dina.click('.rows li:has-text("Eli") button:has-text("Report")')
  await dina.click('.dialog label:has-text("Posting fake requests")')
  await dina.fill('#rp-body', 'Posted a request they never meant to swap')
  await dina.click('.dialog button:has-text("Send report")')
  await dina.waitForSelector('.dialog', { state: 'detached' })

  // Avi, as admin, sees the report about Eli but not Dina's idea. As app owner, sees everything.
  await tab(avi, 'Admin')
  await avi.waitForSelector('h2:has-text("Reports about people")')
  await avi.waitForSelector('.feedback li:has-text("Eli")', { timeout: 15000 })
  const adminView = await avi.textContent('section:has(h2:has-text("Reports about people"))')
  expect(adminView.includes('Eli') && !adminView.includes('rate history'), 'admins see reports about people, not app feedback')
  sql(`insert into app_owners (user_id) select id from profiles where display_name = 'Avi' on conflict do nothing`)
  await avi.reload(); await avi.waitForSelector('nav'); await tab(avi, 'Admin')
  await avi.waitForSelector('h2:has-text("Feedback")')
  await avi.waitForSelector('.feedback >> text=rate history')
  await avi.click('.chips button:has-text("Idea")')
  await avi.waitForSelector('.feedback li:has-text("never meant")', { state: 'detached' })
  expect(await avi.locator('.feedback li').count() === 1 && (await avi.textContent('.feedback')).includes('rate history'), 'owner sees all feedback and filters it by type')
  await avi.waitForSelector('h2:has-text("Stats")')
  expect(await avi.locator('.chart svg').count() >= 8, 'Stats shows 8 charts')

  if (!EMAILS) return
  // The survey, 3 days after a first finished swap: once per person, and it works signed out.
  await fetch(MOCK + '/emails', { method: 'DELETE' })
  const later = `now() + interval '4 days'`
  const s1 = sql(`select enqueue_surveys(${later})`), s2 = sql(`select enqueue_surveys(${later})`)
  expect(s1 === '2' && s2 === '0', `survey queued for Avi and Dina once (${s1}, then ${s2})`)
  // Sunday morning, Israel time: the weekly report, to admins only.
  const sunday = sql(`select ((date_trunc('week', now() at time zone 'Asia/Jerusalem') + interval '6 days 9 hours 30 minutes') at time zone 'Asia/Jerusalem')`)
  const w1 = sql(`select enqueue_weekly('${sunday}')`), w2 = sql(`select enqueue_weekly('${sunday}')`)
  expect(w1 === '2' && w2 === '0', `weekly report queued once per community Avi runs (${w1}, then ${w2})`)
  await flush()
  const mails = await getJSON(MOCK + '/emails')
  const to = who => mails.filter(m => [].concat(m.to).join(',').startsWith(who + '@'))
  for (const w of ['avi', 'dina', 'eli']) log(`${w}: ${to(w).map(m => m.subject).join(' | ')}`)
  expect(to('avi').filter(m => /^This week in Zuz/.test(m.subject)).length === 2 && !to('dina').concat(to('eli')).some(m => /This week/.test(m.subject)), 'weekly report only to admins')
  const report = to('avi').find(m => /reported Eli/.test(m.subject))
  expect(report && !/never meant/.test(report.html + report.text), 'admin told about the report, without what was written')
  expect(!to('eli').some(m => /reported/.test(m.subject)), 'the reported person is not told')
  expect(!/dina@example\.com|050-555-0102|Hapoalim|123456|receipt/i.test(JSON.stringify(mails)), 'no payment handles, bank details or receipts in any email')

  const survey = to('dina').find(m => /survey|How is Zuz/.test(m.subject))
  const link = survey.text.match(/https?:\/\/\S+\?survey=\S+/)[0]
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  await p.goto(link.replace(SITE + '/', URL))
  await p.waitForSelector('h1:has-text("How is Zuz working for you?")')
  await p.click('fieldset:has-text("easy") .scale label:has-text("5")')
  await p.click('label:has-text("Maybe")')
  await p.fill('#sv-missing', 'Rate alerts')
  await p.click('button:has-text("Send answers")')
  await p.waitForSelector('text=Your answers were sent')
  expect(sql(`select count(*) from survey_done`) === '1' && sql(`select count(*) from feedback where kind = 'survey' and user_id is not null`) === '1', 'survey answered signed out, from the email link, once')
  await p.goto(link.replace(SITE + '/', URL))
  await p.waitForSelector('text=You already answered')
  fs.mkdirSync(path.join(OUT, 'mail'), { recursive: true })
  for (const m of mails) fs.writeFileSync(path.join(OUT, 'mail', `${m.id}.json`), JSON.stringify(m))
}
