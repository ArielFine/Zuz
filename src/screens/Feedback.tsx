import { FormEvent, useState } from 'react'
import { FEEDBACK_KINDS, FeedbackKind, supabase } from '../lib'
import { ErrorNote, rpc, useAction, useHere, useToast } from '../ui'

/** Uploads a screenshot into the sender's own folder of the private feedback bucket. */
export async function uploadShot(file: File | null): Promise<string | null> {
  if (!file) return null
  const { data } = await supabase.auth.getUser()
  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '')
  const path = `${data.user!.id}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage.from('feedback').upload(path, file, { contentType: file.type })
  if (error) throw error
  return path
}

/** About the app itself: goes to the people who make Zuz, not to community admins. */
export default function Feedback() {
  const [kind, setKind] = useState<FeedbackKind | null>(null)
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [sent, setSent] = useState(false)
  const { busy, error, run, setError } = useAction()
  const here = useHere()
  const toast = useToast()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!kind) { setError('Choose what kind of feedback this is'); return }
    run(async () => {
      await rpc('send_feedback', { p_kind: kind, p_body: body, p_screenshot: await uploadShot(file), p_community: here.id || null })
      setSent(true); toast('Thanks! Your feedback was sent')
    })
  }
  if (sent) return (
    <section>
      <h1 style={{ fontSize: 30, marginBlock: '8px' }}>Thank you</h1>
      <p>Your feedback went to the people who make Zuz. We read every message.</p>
      <div className="acts"><a className="btn" href="#board">Back to the board</a>
        <button className="btn2" onClick={() => { setSent(false); setBody(''); setKind(null); setFile(null) }}>Send more</button></div>
    </section>
  )
  return (
    <section>
      <h1 style={{ fontSize: 30, marginBlock: '8px' }}>Send feedback</h1>
      <p className="mute">About Zuz itself: what broke, what you'd like, how it looks. It goes to the people who make Zuz.
        To report a person, open the People tab and tap Report next to their name.</p>
      <form onSubmit={submit}>
        <fieldset className="checks" style={{ border: 0, padding: 0, margin: '16px 0 0' }}>
          <legend className="small" style={{ marginBlockEnd: 8 }}>What is it about?</legend>
          {(Object.keys(FEEDBACK_KINDS) as FeedbackKind[]).map(k => (
            <label key={k}><input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />{FEEDBACK_KINDS[k]}</label>))}
        </fieldset>
        <label htmlFor="fb-body">Tell us more</label>
        <textarea id="fb-body" rows={5} maxLength={2000} value={body} onChange={e => setBody(e.target.value)}
          placeholder={kind === 'broke' ? 'What were you doing, and what happened?' : kind === 'looks' ? 'What looks off, and where?' : 'What would make Zuz better for you?'} required />
        <label htmlFor="fb-shot">Screenshot (optional)</label>
        <input id="fb-shot" type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0] || null)} />
        <ErrorNote error={error} />
        <button className="btn wide" disabled={busy} style={{ marginBlockStart: 20 }}>{busy ? 'Sending…' : 'Send feedback'}</button>
      </form>
    </section>
  )
}
