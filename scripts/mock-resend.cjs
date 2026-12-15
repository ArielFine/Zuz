// A stand-in for Resend's API, for local testing: records each email instead of sending it.
//   node scripts/mock-resend.cjs [port] [folder]
//   POST /emails  -> saves the email as JSON (and its HTML), answers like Resend
//   GET  /emails  -> everything received so far
//   DELETE /emails -> forget them
const http = require('http'), fs = require('fs'), path = require('path')
const port = Number(process.argv[2] || 8787)
const dir = process.argv[3] || path.join(require('os').tmpdir(), 'zuz-mock-resend')
fs.mkdirSync(dir, { recursive: true })
let got = [], seen = new Map()
http.createServer((req, res) => {
  const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.url !== '/emails') return reply(404, { name: 'not_found' })
  if (req.method === 'GET') return reply(200, got)
  if (req.method === 'DELETE') { got = []; seen = new Map(); return reply(200, {}) }
  let raw = ''
  req.on('data', c => raw += c)
  req.on('end', () => {
    const key = req.headers['idempotency-key']
    if (key && seen.has(key)) return reply(200, { id: seen.get(key) })   // like Resend: same key, same email
    const mail = JSON.parse(raw), id = `mock-${got.length + 1}`
    if (!req.headers.authorization) return reply(401, { name: 'missing_api_key' })
    got.push({ id, key, ...mail })
    if (key) seen.set(key, id)
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(mail, null, 2))
    reply(200, { id })
  })
}).listen(port, '0.0.0.0', () => console.log(`mock Resend on :${port}, saving to ${dir}`))
