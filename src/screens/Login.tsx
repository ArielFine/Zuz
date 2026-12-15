import { FormEvent, useState } from 'react'
import { AUTH_METHODS, OTP_CHANNEL, returnUrl, supabase, toE164 } from '../lib'
import { ErrorNote, useAction, Wordmark } from '../ui'

// Google's own "G" mark, unaltered, as their branding guidelines ask.
const GoogleG = () => (
  <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden>
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
)

export default function Login({ authError }: { authError?: string | null }) {
  const google = AUTH_METHODS.includes('google')
  const phoneOn = AUTH_METHODS.includes('phone')
  const [showPhone, setShowPhone] = useState(!google)
  const invited = new URLSearchParams(location.search).has('invite')
  const g = useAction()

  const continueWithGoogle = () => g.run(async () => {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: returnUrl(location.href), queryParams: { prompt: 'select_account' } },
    })
    if (error) throw error
  })

  return (
    <div className="narrow">
      <Wordmark large />
      <h1 style={{ fontSize: 30, marginBlock: '28px 8px' }}>
        <span className="usd">Dollars</span> and <span className="ils">shekels</span>, swapped between people you know.
      </h1>
      <p className="mute" style={{ fontSize: 16, marginBlockEnd: 28 }}>
        {invited ? "You've been invited. Sign in and your invite code will be filled in for you." : 'Invite-only. No fees. Zuz never holds your money.'}
      </p>
      <ErrorNote error={authError ? `Sign-in didn't finish: ${authError}` : null} />
      {google && <>
        <button className="btn wide gbtn" onClick={continueWithGoogle} disabled={g.busy}>
          <span className="gmark"><GoogleG /></span>{g.busy ? 'Opening Google…' : 'Continue with Google'}
        </button>
        <ErrorNote error={g.error} />
        <p className="mute" style={{ marginBlockStart: 10 }}>We only use your name and email to set up your account. Your neighbours see the name you choose.</p>
      </>}
      {phoneOn && google && !showPhone &&
        <p style={{ marginBlockStart: 20 }}><button className="link quiet" onClick={() => setShowPhone(true)}>Use your phone number instead</button></p>}
      {phoneOn && showPhone && <>
        {google && <div className="or"><span>or</span></div>}
        <PhoneSignIn />
      </>}
    </div>
  )
}

function PhoneSignIn() {
  const [phone, setPhone] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const { busy, error, run, setError } = useAction()

  const send = (e?: FormEvent) => {
    e?.preventDefault()
    const p = toE164(phone)
    if (!p) { setError('Enter a phone number like 050-555-0142 or +1 212 555 0142'); return }
    run(async () => {
      const { error } = await supabase.auth.signInWithOtp({ phone: p, options: { channel: OTP_CHANNEL } })
      if (error) throw error
      setSentTo(p)
    })
  }
  const verify = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      const { error } = await supabase.auth.verifyOtp({ phone: sentTo!, token: code.trim(), type: 'sms' })
      if (error) throw error
    })
  }

  return !sentTo ? (
    <form onSubmit={send}>
      <label htmlFor="phone">Your phone number</label>
      <input id="phone" type="tel" autoComplete="tel" inputMode="tel" value={phone}
        onChange={e => setPhone(e.target.value)} placeholder="050-555-0142" />
      <p className="mute" style={{ marginBlockStart: 8 }}>We'll {OTP_CHANNEL === 'whatsapp' ? 'WhatsApp' : 'text'} you a 6-digit code. Israeli and US numbers both work.</p>
      <ErrorNote error={error} />
      <button className="btn2 wide" disabled={busy} style={{ marginBlockStart: 12 }}>{busy ? 'Sending…' : 'Send code'}</button>
    </form>
  ) : (
    <form onSubmit={verify}>
      <label htmlFor="code">Code sent to {sentTo}</label>
      <input id="code" className="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
        value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
      <ErrorNote error={error} />
      <button className="btn wide" disabled={busy || code.length < 6} style={{ marginBlockStart: 12 }}>{busy ? 'Checking…' : 'Sign in'}</button>
      <div className="acts split">
        <button type="button" className="link quiet" onClick={() => { setSentTo(null); setCode('') }}>Change number</button>
        <button type="button" className="link quiet" disabled={busy} onClick={() => send()}>Send again</button>
      </div>
    </form>
  )
}
