import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
export const configured = Boolean(url && key)
// PKCE: Google sends people back with a one-time ?code that supabase-js swaps for a session.
export const supabase = createClient(url || 'http://localhost', key || 'missing', { auth: { flowType: 'pkce' } })
export const OTP_CHANNEL = (import.meta.env.VITE_OTP_CHANNEL === 'whatsapp' ? 'whatsapp' : 'sms') as 'sms' | 'whatsapp'

export type AuthMethod = 'google' | 'phone'
/** VITE_AUTH_METHODS: "google", "phone" or "google,phone". Anything else falls back to Google. */
export function parseAuthMethods(v?: string): AuthMethod[] {
  const m = (v || '').split(',').map(s => s.trim().toLowerCase())
    .filter((s): s is AuthMethod => s === 'google' || s === 'phone')
  return m.length ? [...new Set(m)] : ['google']
}
export const AUTH_METHODS = parseAuthMethods(import.meta.env.VITE_AUTH_METHODS)

// Parameters the sign-in round trip adds to the address, which the app removes once it's back.
const AUTH_PARAMS = ['code', 'error', 'error_code', 'error_description']

/** Where Google sends people back: this same page with its query string, so ?invite=CODE survives. */
export function returnUrl(href: string): string {
  const u = new URL(href)
  u.hash = ''
  for (const k of AUTH_PARAMS) u.searchParams.delete(k)
  return u.toString()
}

/** Takes the sign-in parameters off the address bar, keeping everything else. Returns any error message. */
export function takeAuthParams(): string | null {
  const u = new URL(location.href)
  const err = u.searchParams.get('error_description') || u.searchParams.get('error')
  if (!AUTH_PARAMS.some(k => u.searchParams.has(k))) return null
  history.replaceState(history.state, '', returnUrl(u.toString()))
  return err
}

/** Public address of the app (VITE_SITE_URL). Invite links are built from it, so they never
 *  carry a private preview address. Falls back to wherever the app is open. */
export const SITE_URL = ((import.meta.env.VITE_SITE_URL as string | undefined) || '').trim().replace(/\/+$/, '')
export function inviteUrl(code: string, site = SITE_URL, fallback = typeof location === 'undefined' ? '' : location.origin): string {
  return `${(site || fallback).replace(/\/+$/, '')}/?invite=${encodeURIComponent(code)}`
}
export const shareMessage = (community: string, link: string) =>
  `Join me on Zuz! ${community} uses it to swap dollars and shekels with people we know. No fees, and it never holds your money. ${link}`
export const whatsappLink = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`

export type Currency = 'USD' | 'ILS'
export type Method = 'Zelle' | 'Bit' | 'Cash' | 'Bank transfer' | 'PayBox'
export type Tier = 'circle' | 'fof' | 'new'
export const METHODS: Method[] = ['Zelle', 'Bit', 'Cash', 'Bank transfer', 'PayBox']
/** How each currency can move. Every swap uses one of each. */
export const USD_METHODS: Method[] = ['Zelle', 'Bank transfer', 'Cash']
export const ILS_METHODS: Method[] = ['Bit', 'PayBox', 'Bank transfer', 'Cash']
export const methodFor = (c: Currency, s: { usd_method: Method; ils_method: Method }) => c === 'USD' ? s.usd_method : s.ils_method

export interface Profile {
  id: string; community_id: string; display_name: string; area: string | null
  role: 'pending' | 'member' | 'admin' | 'banned'
  /** For the current community: how they joined. 'browse' + pending sees nothing until approved. */
  via?: 'invite' | 'browse' | 'created'
}
/** One row per community a person is in, with their role there. */
export interface Membership {
  community_id: string; role: Profile['role']; via: 'invite' | 'browse' | 'created'; joined_at: string
  communities: { name: string; description: string | null; listed: boolean } | null
}
/** Unverified people who asked from Browse can't see the community until an admin approves them. */
export const canSee = (m: Pick<Membership, 'role' | 'via'>) =>
  m.role === 'member' || m.role === 'admin' || (m.role === 'pending' && m.via === 'invite')
/** A US account (routing number) for dollars, or an Israeli one (branch) for shekels. */
export interface BankDetails {
  user_id?: string; currency: Currency; holder: string; bank: string
  branch: string | null; routing: string | null; account: string
}
export const bankLine = (b: BankDetails) =>
  [b.holder, b.bank, b.currency === 'USD' ? `routing ${b.routing}` : `branch ${b.branch}`, `account ${b.account}`].join(' · ')
export const APPROVAL_MSG = 'Your account still needs admin approval before you can swap.'

export interface BoardRow {
  id: string; user_id: string; display_name: string; want: Currency; amount: number
  remaining: number; rate: number; usd_methods: Method[]; ils_methods: Method[]; area: string | null; note: string | null
  visibility: 'circle' | 'all'; created_at: string; tier: Tier; mutuals: string[]; completed: number
}
export interface IncomingOffer {
  id: string; request_id: string; from_user: string; display_name: string; amount: number
  usd_method: Method; ils_method: Method; message: string | null; created_at: string; want: Currency; rate: number
  remaining: number; tier: Tier; mutuals: string[]; completed: number
}
export interface Step {
  swap_id: string; round: number; seq: number; kind: 'send' | 'confirm'; actor: string
  amount: number; currency: Currency; receipt_path: string | null; done_at: string | null
}
export interface Swap {
  id: string; request_id: string; requester: string; taker: string; want: Currency
  requester_gets: number; taker_gets: number; rate: number; usd_method: Method; ils_method: Method; tier: Tier
  rounds: number; first_sender: string; status: 'active' | 'done' | 'disputed' | 'cancelled'
  created_at: string; swap_steps: Step[]; community_id: string
  requester_p: { display_name: string } | null; taker_p: { display_name: string } | null
}

export const other = (c: Currency): Currency => (c === 'USD' ? 'ILS' : 'USD')
export const conv = (amount: number, from: Currency, rate: number) =>
  from === 'USD' ? amount * rate : amount / rate
export const fmt = (amount: number, c: Currency) =>
  (c === 'USD' ? '$' : '₪') + Number(amount).toLocaleString('en-US', { maximumFractionDigits: amount % 1 ? 2 : 0 })

/** Turns what people type into +972… or +1… form. Returns null if it can't tell. */
export function toE164(input: string): string | null {
  const plus = input.trim().startsWith('+')
  const d = input.replace(/\D/g, '')
  if (plus) return d.length >= 8 && d.length <= 15 ? '+' + d : null
  if (/^05\d{8}$/.test(d)) return '+972' + d.slice(1)        // Israeli mobile 05x-xxx-xxxx
  if (/^9725\d{8}$/.test(d)) return '+' + d
  if (/^1\d{10}$/.test(d)) return '+' + d
  if (/^[2-9]\d{9}$/.test(d)) return '+1' + d                // US 10-digit
  return null
}

/** Supabase errors carry the database's own message, which we write for people. */
export function errText(e: unknown): string {
  const m = (e as { message?: string })?.message || String(e)
  return m.replace(/^.*?ERROR:\s*/, '')
}

export function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export const FEEDBACK_KINDS = { broke: 'Something broke', idea: 'Idea', looks: 'How it looks' } as const
export type FeedbackKind = keyof typeof FEEDBACK_KINDS
export const REPORT_REASONS = {
  no_show: "Didn't honour a swap", fake: 'Posting fake requests', scam: 'Looks like a scammer',
  not_member: "Doesn't belong in this community", admin: 'A problem with an admin', other: 'Something else',
} as const
export type ReportReason = keyof typeof REPORT_REASONS
