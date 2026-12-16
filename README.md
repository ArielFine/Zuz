# Zuz

A zuz is a silver coin from the Talmud, the everyday money of its time.

A closed community board for swapping dollars and shekels between neighbours.
People sign in with Google and join with an invite link, or find a listed community under
"Browse communities". One person can belong to several communities. They can look around and set up
their profile straight away; an admin approves them before their first swap. Members post
requests, make partial offers, and run each swap through a step-by-step checklist. A daily
email lists new requests, and swap emails say when money was sent to you or it's your turn.

**The app never holds money.** Payments go directly between the two people by Zelle, Bit,
PayBox, bank transfer or cash. Holding funds between people would be licensed money
transmission in both the US and Israel.

## How trust works

| How you know them | How the swap runs |
|---|---|
| **Circle**: you marked them "I know them" | 1 round. Each side ticks Sent and Received, in any order. |
| **Friend of friend**: someone in your circle marked them | 2 rounds, in order, with the mutual friends named. |
| **Not connected** | 3 rounds, in order. Capped at $250 until both people have 3 finished swaps. |

- "I know them" is one-way. Someone marking *you* doesn't put them in *your* circle, so a scammer can't vouch their way in.
- If the two people trust each other differently, the swap follows the weaker side.
- The side that is trusted less, or has fewer finished swaps, sends first.
- Outside your circle, every "Sent" needs a receipt screenshot (except a cash handover). Only the two people in the swap can see it.
- If both sides of the swap are cash, it's a single face-to-face round.
- Either person can cancel until money has been marked as sent. After that, "Report a problem" pauses the swap for the community admins.

### Unverified members

Approval is per community: being approved in one doesn't approve you in another.
Anyone with the invite link gets in right away, as an **unverified** member. Until an admin approves
them they can browse the board and the member list and fill in their profile, but they can't post,
offer, take a request, accept an offer, vouch, or take part in a swap. Trying shows a popup with a
"Nudge the admin" button (once per person per day), which notifies the admins in the app and by email.
Admins get a notice for every new member, with Approve and Remove buttons in the Admin tab.
Others see an "unverified" label next to their name.

All of these rules are enforced in the database (`supabase/migrations/0001_init.sql` and
`0004_open_joining.sql`), not only in the app, so a modified app can't skip them.

Someone who asks to join from **Browse communities** (without an invite) sees nothing inside that
community, not the board and not who's in it, until an admin approves them. If a member later sends
them the invite link, opening it lets them look around while they wait.

### Several communities

- A person can be in any number of communities, with a role in each (unverified, member, admin).
  A switcher at the top picks the community; the board, requests and swaps belong to one community.
- Admins choose **Listed** (shown in Browse with its name, short description and member count) or
  **Unlisted** (invite link only, the default) in the Admin tab.
- Member lists show names only, never contact or payment details, and only to people in that community.
- **"I know them" travels with the person.** You can only mark someone you're approved alongside in a
  community. Once given, it counts in every community you both belong to, as long as you're both still
  approved together in at least one. If one of you is removed from your only shared community, it stops
  counting until you share one again. Swaps with no shared community never use it.
- **People you know** (People tab) lists people you share a community with and people who marked
  "I know them" for each other with you. There is no search, and no contact upload: nobody can find
  you who doesn't already share a community with you.

### Feedback and reports

- **Send feedback** (Me tab, the footer link on every screen, and the bottom of every email): something broke,
  an idea, or how it looks, with an optional screenshot. Only the app owners see it.
- **Report a person** (People tab, or after a swap that went badly): didn't honour a swap, fake requests,
  scam, doesn't belong, a problem with an admin, or something else. Reports go to that community's admins
  and the app owners, never to the person reported. A complaint about an admin goes to the app owners only.
  Admins get an email with the names and the reason, never what was written.
- **How did it go?** After a finished swap both people get a one-tap 👍 / 👎 card, shown once per swap.
- **Survey.** Three days after someone's first finished swap, one email with a link to a 5-question survey.
  It works without signing in, can be sent anonymously, and goes out once per person. Members can turn
  survey emails off.
- **App owners** are the people who run Zuz itself, set in the database, not in the app:
  ```sql
  insert into app_owners (user_id) select id from auth.users where email = 'you@example.com';
  ```

### Stats

The Admin tab has weekly totals for the last 8 weeks (Sunday to Saturday, Israel time): new and approved
members, requests and the share that got an offer, swaps started, finished, cancelled and reported,
median time to finish, $ and ₪ finished, people with 2 or more finished swaps, and feedback with the
👍 / 👎 split. Totals only, nothing per person. Admins see their own community; app owners can see all.
Each Sunday morning admins get a "This week in Zuz" email with the same headline numbers (switch on the Me tab).

### Bank accounts

On the Me tab each member can add a US account (routing and account number) and an Israeli account
(bank, branch and account number). Only the person paying you sees the account that matches their
payment, and only while the swap is active and that payment is a bank transfer (`0005_bank_details.sql`).
They are never put in emails.

## What's here

```
src/                     React web app (installable to a phone's home screen)
  screens/               Login, Join, Browse, Board, Swaps, People, Profile (Me), Admin, Stats, Feedback, Survey
  styles.css             Look: shekel blue, dollar green, one brass accent; logical CSS properties for a later RTL version
  search.ts              Reads plain-language searches like "send me $300 for Bit"
supabase/migrations/     Database tables, security rules and swap logic
  0004_open_joining.sql  Unverified members, approval checks, nudges
  0005_bank_details.sql  US and Israeli bank accounts
  0006_emails.sql        Email settings, the outbox, who gets which email
  0007_email_schedule.sql  pg_cron jobs that send the emails
  0008_email_health.sql  Sender waits instead of failing until set up; admins see stuck emails
  0009_communities.sql   Several communities per person, roles per community, Browse, People you know
  0010_feedback.sql      Feedback, reports about people, post-swap rating, the survey, app owners
  0011_feedback_storage.sql  Private storage for feedback screenshots
  0012_stats.sql         Weekly totals and the weekly email to admins
supabase/functions/send-emails/  Edge Function that renders and sends queued emails via Resend
supabase/tests/          Scenario tests for the trust rules, approval and emails
scripts/test-db.sh       Runs those tests against any local Postgres
scripts/mock-resend.cjs  A local stand-in for Resend, used by the browser test
```

## Put it online

You need two free accounts besides your Google account: Supabase (database and login) and
Vercel or Netlify (hosts the web app). Below, `<project-ref>` is the ID in your Supabase project URL
(`https://<project-ref>.supabase.co`) and `https://<your-domain>` is where the app will live,
for example `https://zuz.vercel.app`.

1. **Supabase.** Create a project at supabase.com. In the SQL editor, run
   every file in `supabase/migrations/` in order: `0001_init.sql` through `0012_stats.sql`.
   Emails also need one line of SQL with your own project ID; see **Emails, step 4** below.
   Or with the CLI: `npx supabase link --project-ref <project-ref>` then `npx supabase db push`.
2. **Google sign-in.** In [Google Cloud Console](https://console.cloud.google.com), create a project, then:
   - **Google Auth Platform > Branding** (the "OAuth consent screen"): app name Zuz, your support email,
     and under Authorized domains add `supabase.co` and your app's domain. Audience: External.
     Scopes: the defaults (`openid`, `email`, `profile`) are all Zuz needs.
     Publish the app ("In production"). While it's in Testing, only the test users you list can sign in.
   - **Clients > Create client**, type **Web application**:
     - Authorized JavaScript origins: `https://<your-domain>`
     - Authorized redirect URIs: `https://<project-ref>.supabase.co/auth/v1/callback`
       (Supabase shows this exact URL on its Google provider page; copy it from there.)
   - Copy the Client ID and Client secret.
3. **Connect them.** In Supabase, go to **Authentication > Sign In / Providers > Google**, turn it on,
   and paste the Client ID and Client secret. Don't put the secret in this repo or in the app's
   environment variables; it lives only in Supabase.
4. **Tell Supabase where people may come back to.** **Authentication > URL Configuration**:
   - Site URL: `https://<your-domain>`
   - Redirect URLs: `https://<your-domain>/**` (and `http://localhost:5173/**` if you test sign-in
     locally against this project). The `/**` matters: invite links send people back to
     `https://<your-domain>/?invite=CODE`, and without the wildcard Supabase drops them on the
     Site URL and the invite code is lost.
5. **The app.** Copy `.env.example` to `.env.local` and fill in the project URL and anon key
   from Supabase > Project Settings > API. Leave `VITE_AUTH_METHODS=google`, and set
   `VITE_SITE_URL=https://<your-domain>` so invite links always use your public address.
   On Vercel or Netlify, import the repo and add the same variables. Build command `npm run build`,
   output folder `dist`.
6. **Start your community.** Open the site, continue with Google, choose "Start a new community".
   You're the admin. The Admin tab has the invite link; every member also has a "Share Zuz" button
   on the Board and the Me tab. People who join are in at once as unverified members; approve them
   in the Admin tab. Their Google name is filled in on the join form; they can change it.
7. **Emails** (below).

### Emails

Zuz emails each member's Google address: a daily update around 8am Israel time covering all their
communities (skipped when nothing is new), "money was sent to you", a reminder when a swap has waited
on you for 24 hours (at most once a day per swap), and the one-time survey. Admins also get new members,
nudges, reports about people, and the Sunday "This week in Zuz" report. Members turn each kind on or off
on the Me tab; every email has an unsubscribe link that works without
signing in. Banned members get nothing. Emails never contain payment handles, bank details or receipts.

How it works: the database queues each email in `email_outbox` (one row per email, with a unique key,
so nobody gets duplicates). A `pg_cron` job checks every minute and, if anything is queued, calls the
`send-emails` Edge Function, which sends through [Resend](https://resend.com) and records the result.
A second job runs hourly for the daily update and reminders.

1. **Resend.** Create an account and add your own domain under Domains (e.g. `mail.yourdomain.com`);
   add the DNS records it shows at your domain registrar and wait for "Verified". Then create an API key
   with "Sending access".
2. **Secrets.** In Supabase, **Edge Functions > Secrets** (or `npx supabase secrets set ...`), add:
   - `RESEND_API_KEY`: the key from Resend
   - `EMAIL_FROM`: e.g. `Zuz <updates@mail.yourdomain.com>` (must be on the verified domain)
   - `SITE_URL`: `https://<your-domain>`

   The key lives only there, never in this repo or in Vercel.
3. **Deploy the function.**
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase functions deploy send-emails --no-verify-jwt
   ```
4. > **⚠️ Required: no emails go out until you do this.** Tell the database where the function is.
   > Replace `YOUR-PROJECT-REF` with your project ID (the part before `.supabase.co` in your
   > Supabase URL). Don't copy it as it is. Then run it in the SQL editor:
   >
   > ```sql
   > select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co/functions/v1', 'zuz_functions_url');
   > ```
   >
   > If you already ran it with the wrong address, fix it with:
   >
   > ```sql
   > select vault.update_secret(id, 'https://YOUR-PROJECT-REF.supabase.co/functions/v1')
   > from vault.secrets where name = 'zuz_functions_url';
   > ```
   >
   > Until it is set, emails wait in the outbox and the Admin tab says "Emails aren't going out".
   > (`0007_email_schedule.sql` already made the other secret the job needs.)
5. **Check**, a minute or two later, in the SQL editor:
   ```sql
   -- the every-minute job: should say "succeeded"
   select d.status, d.return_message, d.start_time from cron.job_run_details d
     join cron.job j using (jobid) where j.jobname = 'zuz-send-emails' order by d.start_time desc limit 5;
   -- the calls to the function: should be 200
   select id, status_code, content, error_msg, created from net._http_response order by id desc limit 5;
   -- the emails: queued, then sent (or skipped/failed, with the reason in "error")
   select kind, status, error, created_at, sent_at from email_outbox order by created_at desc limit 20;
   ```
   If `status_code` isn't 200: 404 means the function isn't deployed (step 3) or the address in
   step 4 is wrong; 403 "Forbidden" means the function couldn't confirm the call came from your database
   (check that `0007` ran and `zuz_cron_secret` exists in **Vault**); 500 "Set RESEND_API_KEY, EMAIL_FROM
   and SITE_URL" means step 2 is incomplete. A `failed` email's
   `error` comes from Resend: "domain is not verified" or "not allowed to send" means `EMAIL_FROM`
   isn't on your verified domain; 401/403 means the API key is wrong or revoked.

### Optional: phone sign-in too

Phone codes are still built in, off by default. They need an SMS provider, which costs money per text.
Create a Twilio account and a Messaging Service that can send to Israeli and US numbers. In Supabase,
go to Authentication > Sign In / Providers > Phone, turn it on, choose Twilio, and paste the Account SID,
Messaging Service SID and Auth Token there. Don't put them in this repo. Then set
`VITE_AUTH_METHODS=google,phone` (or just `phone`). For codes over WhatsApp, set up a Twilio WhatsApp
sender and set `VITE_OTP_CHANNEL=whatsapp`.

### Rough running costs

Check current pricing before launch. At the time of writing:

- **Supabase:** free tier covers a community this size. Free projects pause after a week with no
  activity; the Pro plan (about $25/month) doesn't pause.
- **Google sign-in:** free.
- **Vercel / Netlify:** free for this.
- **Resend:** the free plan has a daily and monthly sending limit (100 a day at the time of writing).
  A daily update to every member counts against it, so a larger community needs the paid plan.
  You also need a domain of your own (about $10 a year).
- **Twilio:** only if you turn phone sign-in on. You pay per text, and texts to Israel cost
  noticeably more than texts to the US.

## Develop locally

```bash
npm install
npx supabase start        # local database, login and storage (needs Docker)
cp .env.example .env.local  # then use the API URL and anon key that `supabase start` prints
npm run dev
```

For local work, set `VITE_AUTH_METHODS=google,phone` in `.env.local`. Google isn't set up in the
local Supabase, so sign in with "Use your phone number instead" and a test number, code `123456`:
050-555-0101, 050-555-0102 or 050-555-0103 (set in `supabase/config.toml`). No texts are sent.

Tests:

```bash
npm test          # search, phone-number parsing, sign-in settings, share links, email rendering
npm run test:db   # trust rules, approval, nudges, bank details, who gets which email, several
                  # communities, Browse, feedback visibility, the survey and the weekly report,
                  # against a local Postgres (psql must be able to create databases)
npx supabase db reset && npm run test:e2e   # three people sign in, join, get approved, post and finish a swap
                                            # in a browser, check every email that went out, then a second
                                            # community, Browse, feedback, reports, the survey, Stats and the weekly email
```

The browser test needs Playwright with Chromium installed (`npm i -D playwright && npx playwright install chromium`),
and these running:

```bash
node scripts/mock-resend.cjs 8787 /tmp/zuz-mail        # stands in for Resend
npx supabase functions serve --env-file fn.env         # fn.env: RESEND_API_KEY=re_local_test,
    # EMAIL_FROM=Zuz <updates@zuz.example>, SITE_URL=http://localhost:5173,
    # RESEND_API_URL=http://host.docker.internal:8787  (keep fn.env out of git)
VITE_SITE_URL=https://zuz.example.test npm run dev     # the test checks share links use VITE_SITE_URL
```

Screenshots of the phone layout in light and dark mode are in `docs/screenshots/`, and of each email
in `docs/screenshots/emails/`.

## Not built yet

- WhatsApp or text notifications. Email covers swaps and the daily update.
- Hebrew interface. The layout already uses logical CSS properties, so it mostly needs translated text and `dir="rtl"`.
- Admins viewing receipts when they handle a report.
- Showing ratings to other members. The post-swap 👍 / 👎 goes only to the app owners.
