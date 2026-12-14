import { FormEvent, useState } from 'react'
import { OTP_CHANNEL, supabase, toE164 } from '../lib'
import { ErrorNote, useAction } from '../ui'

export default function Login() {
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

  return (
    <div className="narrow">
      <h1 style={{ color: 'var(--blue)' }}>Chalifin</h1>
      <p className="mute" style={{ fontSize: 17 }}>Swap dollars and shekels with people in your community.</p>
      <div className="card">
        {!sentTo ? (
          <form onSubmit={send}>
            <label htmlFor="phone">Your phone number</label>
            <input id="phone" type="tel" autoComplete="tel" inputMode="tel" value={phone}
              onChange={e => setPhone(e.target.value)} placeholder="050-555-0142" autoFocus />
            <p className="mute">We'll {OTP_CHANNEL === 'whatsapp' ? 'WhatsApp' : 'text'} you a 6-digit code. Israeli and US numbers both work.</p>
            <ErrorNote error={error} />
            <button className="p wide" disabled={busy} style={{ marginTop: 12 }}>{busy ? 'Sending…' : 'Send code'}</button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <label htmlFor="code">Code sent to {sentTo}</label>
            <input id="code" className="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
            <ErrorNote error={error} />
            <button className="p wide" disabled={busy || code.length < 6} style={{ marginTop: 12 }}>{busy ? 'Checking…' : 'Sign in'}</button>
            <div className="dlgacts split">
              <button type="button" className="g" onClick={() => { setSentTo(null); setCode('') }}>Change number</button>
              <button type="button" className="g" disabled={busy} onClick={() => send()}>Send again</button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
