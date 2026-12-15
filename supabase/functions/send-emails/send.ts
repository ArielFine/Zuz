// One run of the sender: claim queued emails from the database, render them, hand
// them to the email provider one by one, and record what happened. No Deno or Node
// imports, so tests can run it with a fake database and a fake provider.

import { render, type Ctx, type Outgoing } from './emails.ts'

export interface Claimed extends Outgoing { id: string; to_email: string; attempts: number }
export interface Finish { ok: boolean; providerId?: string; error?: string; retry?: boolean; count?: boolean }
export interface Db {
  claim(limit: number): Promise<Claimed[]>
  finish(id: string, f: Finish): Promise<void>
}
export interface Mail {
  to: string; from: string; subject: string; html: string; text: string
  headers: Record<string, string>; idempotencyKey: string; tags: { name: string; value: string }[]
}
/** retry: worth trying again later. quota: the provider's daily or monthly limit is reached, stop for now. */
export type SendResult = { ok: true; id: string } | { ok: false; error: string; retry: boolean; quota?: boolean; slowDown?: boolean }

export interface RunOptions {
  db: Db
  send: (m: Mail) => Promise<SendResult>
  ctx: Ctx
  from: string
  limit?: number
  gapMs?: number                         // Resend allows a few requests a second
  sleep?: (ms: number) => Promise<void>
}

export async function runOnce({ db, send, ctx, from, limit = 25, gapMs = 600, sleep = ms => new Promise(r => setTimeout(r, ms)) }: RunOptions) {
  const batch = await db.claim(limit)
  const out = { claimed: batch.length, sent: 0, failed: 0, held: 0 }
  let stop: string | null = null
  for (const [i, e] of batch.entries()) {
    if (stop) {
      // Not tried at all: back in the queue without using up one of its tries.
      await db.finish(e.id, { ok: false, error: stop, retry: true, count: false }); out.held++; continue
    }
    let res: SendResult
    try {
      const r = render(e, ctx)
      res = await send({
        to: e.to_email, from, subject: r.subject, html: r.html, text: r.text, headers: r.headers,
        // Same key on a retry, so the provider never delivers the same email twice.
        idempotencyKey: `zuz-email/${e.id}`,
        tags: [{ name: 'kind', value: e.kind }],
      })
    } catch (err) {
      res = { ok: false, error: String((err as Error)?.message || err), retry: true }
    }
    if (res.ok) { await db.finish(e.id, { ok: true, providerId: res.id }); out.sent++ }
    else {
      const notCounted = Boolean(res.quota || res.slowDown)
      await db.finish(e.id, { ok: false, error: res.error, retry: res.retry, count: !notCounted })
      if (notCounted) out.held++; else out.failed++
      if (res.quota) stop = `not tried: ${res.error}`
      if (res.slowDown) await sleep(gapMs * 3)
    }
    if (i < batch.length - 1) await sleep(gapMs)
  }
  return out
}

/** Sends through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export function resendSender(apiKey: string, base = 'https://api.resend.com', fetchFn: typeof fetch = fetch) {
  return async (m: Mail): Promise<SendResult> => {
    const r = await fetchFn(`${base.replace(/\/+$/, '')}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': m.idempotencyKey },
      body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, html: m.html, text: m.text, headers: m.headers, tags: m.tags }),
    })
    const body = await r.json().catch(() => ({})) as { id?: string; name?: string; message?: string }
    if (r.ok && body.id) return { ok: true, id: body.id }
    const error = `${r.status} ${body.name || ''} ${body.message || ''}`.trim()
    if (r.status === 429) {
      const quota = /quota/i.test(`${body.name} ${body.message}`)
      return { ok: false, error, retry: true, quota, slowDown: !quota }
    }
    // Bad requests (a wrong address, an unverified sending domain) won't fix themselves.
    return { ok: false, error, retry: r.status >= 500 || r.status === 409 }
  }
}
