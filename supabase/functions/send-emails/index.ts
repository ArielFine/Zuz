// send-emails: Zuz's email sender, a Supabase Edge Function.
//
//   POST (from the database's scheduled job, with x-zuz-cron): send what's queued.
//   POST ?unsubscribe=TOKEN&list=daily: one-click unsubscribe from a mail app's button.
//
// Secrets (Supabase > Edge Functions > Secrets, or `npx supabase secrets set`):
//   RESEND_API_KEY  the Resend API key
//   EMAIL_FROM      e.g. "Zuz <updates@mail.your-domain.com>", on a domain verified in Resend
//   SITE_URL        the app, e.g. https://zuz-tawny.vercel.app
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
// Deploy with JWT checks off (supabase/config.toml says so): this function checks its own secret.

import { resendSender, runOnce, type Claimed } from './send.ts'

const env = (k: string) => Deno.env.get(k) ?? ''

/** Calls a database function through Supabase's REST API with the service key (no npm packages needed). */
async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<{ data: T | null; error: string | null }> {
  const key = env('SUPABASE_SERVICE_ROLE_KEY')
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  })
  const body = await r.json().catch(() => null)
  return r.ok ? { data: body as T, error: null } : { data: null, error: `${r.status} ${body?.message ?? ''}`.trim() }
}
const text = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })

Deno.serve(async req => {
  if (req.method !== 'POST') return text('Not here. Use the link in the email.', 405)
  const url = new URL(req.url)

  const token = url.searchParams.get('unsubscribe')
  if (token) {
    const { error } = await rpc('unsubscribe', { p_token: token, p_list: url.searchParams.get('list') || 'all' })
    return error ? text('That unsubscribe link is not valid anymore.', 400) : text('Unsubscribed.')
  }

  const { data: ok } = await rpc<boolean>('zuz_cron_ok', { p_secret: req.headers.get('x-zuz-cron') ?? '' })
  if (ok !== true) return text('Forbidden', 403)

  const key = env('RESEND_API_KEY'), from = env('EMAIL_FROM'), site = env('SITE_URL')
  if (!key || !from || !site) return text('Set RESEND_API_KEY, EMAIL_FROM and SITE_URL in the Edge Function secrets.', 500)

  const result = await runOnce({
    from,
    ctx: { site, functionsUrl: env('PUBLIC_FUNCTIONS_URL') || `${env('SUPABASE_URL')}/functions/v1` },
    send: resendSender(key, env('RESEND_API_URL') || undefined),
    db: {
      async claim(limit) {
        const { data, error } = await rpc<Claimed[]>('claim_emails', { p_limit: limit })
        if (error) throw new Error(error)
        return data ?? []
      },
      async finish(id, f) {
        const { error } = await rpc('finish_email', {
          p_id: id, p_ok: f.ok, p_provider_id: f.providerId ?? null, p_error: f.error ?? null,
          p_retry: f.retry ?? true, p_count: f.count ?? true,
        })
        if (error) throw new Error(error)
      },
    },
  })
  return Response.json(result)
})
