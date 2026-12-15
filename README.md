# Zuz

A zuz is a silver coin from the Talmud, the everyday money of its time.

A closed community board for swapping dollars and shekels between neighbours.
People sign in with Google, join with an invite code that an admin approves,
post requests, make partial offers, and run each swap through a step-by-step checklist.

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

All of these rules are enforced in the database (`supabase/migrations/0001_init.sql`),
not only in the app, so a modified app can't skip them.

## What's here

```
src/                     React web app (installable to a phone's home screen)
  screens/               Login, Join, Board, Swaps, Profile (Me), Admin
  styles.css             Look: shekel blue, dollar green, one brass accent; logical CSS properties for a later RTL version
  search.ts              Reads plain-language searches like "send me $300 for Bit"
supabase/migrations/     Database tables, security rules and swap logic
supabase/tests/          Scenario tests for the trust rules
scripts/test-db.sh       Runs those tests against any local Postgres
```

## Put it online

You need two free accounts besides your Google account: Supabase (database and login) and
Vercel or Netlify (hosts the web app). Below, `<project-ref>` is the ID in your Supabase project URL
(`https://<project-ref>.supabase.co`) and `https://<your-domain>` is where the app will live,
for example `https://zuz.vercel.app`.

1. **Supabase.** Create a project at supabase.com. In the SQL editor, run
   `supabase/migrations/0001_init.sql`, then `0002_receipts_storage.sql`, then `0003_table_grants.sql`.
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
   from Supabase > Project Settings > API. Leave `VITE_AUTH_METHODS=google`. On Vercel or Netlify,
   import the repo and add the same variables. Build command `npm run build`, output folder `dist`.
6. **Start your community.** Open the site, continue with Google, choose "Start a new community".
   You're the admin. The Admin tab has the invite link and a "Share on WhatsApp" button.
   Approve people as they join. Their Google name is filled in on the join form; they can change it.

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
npm test          # search, phone-number parsing and sign-in settings
npm run test:db   # trust rules, against a local Postgres (psql must be able to create databases)
npx supabase db reset && npm run test:e2e   # three people sign in, join, post, search and finish a swap in a browser;
                                            # also checks that Google sign-in from an invite link comes back to it
```

The browser test needs Playwright with Chromium installed (`npm i -D playwright && npx playwright install chromium`)
and the dev server running on port 5173.

Screenshots of the phone layout in light and dark mode are in `docs/screenshots/`.

## Not built yet

- Notifications outside the app (WhatsApp or text when it's your turn in a swap). Inside the app,
  updates appear live and the "My swaps" tab shows a count of what's waiting on you.
- Hebrew interface. The layout already uses logical CSS properties, so it mostly needs translated text and `dir="rtl"`.
- Admins viewing receipts when they handle a report.
- Ratings after a swap, beyond the finished-swap count.
