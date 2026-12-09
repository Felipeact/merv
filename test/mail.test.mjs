// Gmail with an app password (bridge/mail.mjs): the tools, the SEND gate, the
// sealed password, and /os/connectors' mail actions. Google itself is not
// reached: the tools run on a fake account, and IMAP and SMTP on loopback.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeConnectors } from '../bridge/connectors.mjs'
import { CATALOG } from '../bridge/connector-catalog.mjs'
import { makeOs } from '../bridge/os.mjs'
import { decideTool } from '../bridge/policy.mjs'
import { ADDRESS, cleanPassword, gmailClient, mailServer } from '../bridge/mail.mjs'

const PASSWORD = 'abcd efgh ijkl mnop'

function fakeAccount() {
  const st = { sent: [], drafts: [] }
  return {
    st,
    client: {
      test: async () => ({ ok: true }),
      search: async (q) => [{ thread: '77', from: 'Ana <ana@example.com>', subject: `about ${q}`, date: '2026-12-01T10:00:00.000Z', unread: true }],
      thread: async (t) => [{ from: 'ana@example.com', to: 'me@example.com', cc: '', subject: 'Hi', date: null, text: `thread ${t}` }],
      draft: async (m) => void st.drafts.push(m),
      send: async (m) => void st.sent.push(m),
    },
  }
}

const tools = (srv) => srv.instance._registeredTools
const run = (t, args) => (t.handler ?? t.callback)(args, {})
const said = (r) => r.content[0].text

test('mail: passwords and addresses are checked before anything is kept', () => {
  assert.equal(cleanPassword(PASSWORD), 'abcdefghijklmnop')
  assert.equal(cleanPassword('ABCDEFGHIJKLMNOP'), 'abcdefghijklmnop')
  assert.equal(cleanPassword('short'), null)
  assert.equal(cleanPassword('abcd efgh ijkl mno1'), null)
  assert.ok(ADDRESS.test('someone@gmail.com'))
  assert.ok(!ADDRESS.test('not an address'))
  assert.ok(!ADDRESS.test('a@b'))
})

test('mail: search, read and draft; mail_send only with actions on and a screen', async () => {
  const { client, st } = fakeAccount()
  const none = mailServer({ client: () => client })
  assert.deepEqual(Object.keys(tools(none)).sort(), ['mail_draft', 'mail_read_thread', 'mail_search'])
  assert.ok(!tools(mailServer({ client: () => client, allowWrites: true })).mail_send, 'no screen to press SEND on')
  assert.ok(!tools(mailServer({ client: () => client, confirm: async () => true })).mail_send, 'actions off')

  const found = JSON.parse(said(await run(tools(none).mail_search, { query: 'is:unread' })))
  assert.equal(found[0].thread, '77')
  assert.match(said(await run(tools(none).mail_read_thread, { thread: '77' })), /thread 77/)
  assert.match(said(await run(tools(none).mail_draft, { to: 'ana@example.com, Bob <bob@example.com>', subject: 'Lunch', body: 'Friday?' })), /Drafts/)
  assert.deepEqual(st.drafts[0].to, ['ana@example.com', 'Bob <bob@example.com>'])
  const bad = await run(tools(none).mail_draft, { to: 'nobody', subject: 'x', body: 'y' })
  assert.equal(bad.isError, true)
  assert.equal(st.drafts.length, 1)

  // Not set up: says where to set it up, and nothing breaks.
  const off = mailServer({ client: () => null })
  assert.match(said(await run(tools(off).mail_search, { query: 'x' })), /Settings → Connectors → Gmail/)

  // The policy agrees: reading is free, sending waits for actions.
  assert.equal(decideTool('mcp__merv_mail__mail_search', false), true)
  assert.equal(decideTool('mcp__merv_mail__mail_draft', false), true)
  assert.equal(decideTool('mcp__merv_mail__mail_send', false), false)
  assert.equal(decideTool('mcp__merv_mail__mail_send', true), true)
})

test('mail: only the SEND press sends, once, and the audit log holds no address or text', async () => {
  const { client, st } = fakeAccount()
  const asked = []
  let answer = false
  const audit = []
  const srv = mailServer({
    client: () => client,
    allowWrites: true,
    confirm: async (m) => (asked.push(m), answer),
    audit: { log: (e, f) => audit.push({ e, ...f }) },
    who: 'a MERV screen',
  })
  const send = tools(srv).mail_send
  const mail = { to: ['ana@example.com'], cc: 'bob@example.com', subject: 'Report', body: 'Attached is nothing.' }

  assert.match(said(await run(send, mail)), /did not press SEND/)
  assert.equal(st.sent.length, 0)
  assert.deepEqual(asked[0], { to: ['ana@example.com'], cc: ['bob@example.com'], subject: 'Report', body: 'Attached is nothing.' })

  answer = true
  assert.equal(said(await run(send, mail)), 'Sent.')
  assert.equal(st.sent.length, 1)
  assert.deepEqual(audit, [{ e: 'mail-sent', recipients: 2, who: 'a MERV screen' }])
  assert.ok(!JSON.stringify(audit).includes('ana@'), 'no address in the audit log')

  // A refusing screen (closed, timed out) is the same as CANCEL.
  const gone = mailServer({ client: () => client, allowWrites: true, confirm: async () => false })
  await run(tools(gone).mail_send, mail)
  assert.equal(st.sent.length, 1)
  const noSubject = await run(send, { ...mail, subject: '' })
  assert.equal(noSubject.isError, true)
})

test('mail: a refused app password comes back in plain words, without the password', async () => {
  // An IMAP server that greets, then refuses every login.
  const srv = createServer((sock) => {
    sock.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n')
    sock.on('data', (d) => {
      for (const line of String(d).split('\r\n').filter(Boolean)) {
        const [tag, cmd] = line.split(' ')
        if (/CAPABILITY/i.test(cmd)) sock.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`)
        else if (/LOGIN|AUTHENTICATE/i.test(cmd)) sock.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n`)
        else if (/LOGOUT/i.test(cmd)) sock.end(`* BYE\r\n${tag} OK bye\r\n`)
        else sock.write(`${tag} BAD what\r\n`)
      }
    })
    sock.on('error', () => {})
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const g = gmailClient({ address: 'me@example.com', password: 'abcdefghijklmnop' }, { imap: { host: '127.0.0.1', port: srv.address().port, secure: false, doSTARTTLS: false } })
    await assert.rejects(g.test(), (err) => /refused the address or app password/.test(err.message) && !err.message.includes('abcdefghijklmnop'))
  } finally {
    srv.close()
  }
})

function osFor({ writes = true, mayManage, mailTest = async () => ({ ok: true }) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'merv-mail-'))
  const connectors = makeConnectors({ file: join(dir, 'connectors.json'), keyPath: join(dir, 'secret.key') })
  const audit = []
  const tested = []
  let seen = null
  const handle = makeOs({
    home: dir, roots: [dir], devices: null, vault: { get: () => null }, connectors, writes,
    audit: { log: (e, f) => audit.push({ e, ...f }) },
    mailTest: async (c) => (tested.push(c), mailTest(c)),
    accountSeen: () => seen,
    originOk: () => true,
    ...(mayManage ? { mayManage } : {}),
  })
  const call = async (method, path, body) => {
    const chunks = body ? [Buffer.from(JSON.stringify(body))] : []
    const req = Object.assign((async function* () { yield* chunks })(), { method, url: path, headers: { origin: 'https://core.example.ts.net' } })
    let status = 0
    let out = ''
    const res = { writeHead: (s) => (status = s), end: (t) => (out = t ?? '') }
    await handle(req, res, {})
    return { status, body: JSON.parse(out) }
  }
  return { dir, call, connectors, audit, tested, see: (v) => (seen = v) }
}

test('/os/connectors: Gmail with an app password is checked, sealed, and never shown', async () => {
  const { dir, call, connectors, audit, tested } = osFor()
  let r = await call('POST', '/os/connectors', { action: 'mail-set', address: 'me@gmail.com', password: 'nope' })
  assert.match(r.body.error, /16 letters/)
  r = await call('POST', '/os/connectors', { action: 'mail-set', address: 'me@gmail.com', password: PASSWORD })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.mail, { address: 'me@gmail.com', enabled: true })
  assert.deepEqual(tested[0], { address: 'me@gmail.com', password: 'abcdefghijklmnop' }, 'Google is asked before it is kept')
  assert.ok(!JSON.stringify(r.body).includes('abcdefghijklmnop'), 'the page never sees it')
  assert.ok(!readFileSync(join(dir, 'connectors.json'), 'utf8').includes('abcdefghijklmnop'), 'sealed in the file')
  assert.deepEqual(connectors.mailGet(), { address: 'me@gmail.com', password: 'abcdefghijklmnop' })
  assert.ok(!JSON.stringify(audit).includes('me@gmail.com'), 'no address in the audit log')

  // Other connectors' changes keep it.
  r = await call('POST', '/os/connectors', { action: 'account', on: true })
  assert.equal(connectors.mailStatus().address, 'me@gmail.com')

  r = await call('POST', '/os/connectors', { action: 'mail-test' })
  assert.equal(r.body.tested, true)
  r = await call('POST', '/os/connectors', { action: 'mail-toggle', on: false })
  assert.equal(connectors.mailGet(), null, 'off: no tool gets it')
  r = await call('POST', '/os/connectors', { action: 'mail-test' })
  assert.match(r.body.error, /switched off/)
  r = await call('POST', '/os/connectors', { action: 'mail-remove' })
  assert.equal(r.body.mail, null)
})

test('/os/connectors: a wrong app password is not kept; setting one up needs actions on and a manager', async () => {
  let o = osFor({ mailTest: async () => { throw new Error('Google refused the address or app password.') } })
  let r = await o.call('POST', '/os/connectors', { action: 'mail-set', address: 'me@gmail.com', password: PASSWORD })
  assert.match(r.body.error, /refused/)
  assert.equal(o.connectors.mailStatus(), null)

  o = osFor({ writes: false })
  r = await o.call('POST', '/os/connectors', { action: 'mail-set', address: 'me@gmail.com', password: PASSWORD })
  assert.equal(r.status, 403)
  assert.equal(o.tested.length, 0)

  o = osFor({ mayManage: async () => ({ ok: false, error: 'Only a manager.' }) })
  r = await o.call('POST', '/os/connectors', { action: 'mail-set', address: 'me@gmail.com', password: PASSWORD })
  assert.equal(r.status, 403)
  assert.equal(o.tested.length, 0)
})

test('catalog: the Google ones come through Claude, Gmail with an app password too', async () => {
  const google = CATALOG.filter((c) => ['gmail', 'google-calendar', 'google-drive'].includes(c.id))
  assert.equal(google.length, 3)
  for (const c of google) assert.equal(c.viaClaude, true, c.id)
  assert.deepEqual(CATALOG.filter((c) => c.appPassword).map((c) => c.id), ['gmail'])

  const { call, see } = osFor()
  let r = await call('GET', '/os/connectors/catalog')
  assert.deepEqual(r.body.catalog.find((c) => c.id === 'gmail').viaClaude, { seen: false, status: null })
  assert.equal(r.body.catalog.find((c) => c.id === 'notion').viaClaude, undefined)
  see({ at: 1, servers: [{ name: 'claude.ai Gmail', status: 'connected' }, { name: 'claude.ai Google Drive', status: 'needs-auth' }] })
  r = await call('GET', '/os/connectors/catalog')
  assert.deepEqual(r.body.catalog.find((c) => c.id === 'gmail').viaClaude, { seen: true, status: 'connected' })
  assert.deepEqual(r.body.catalog.find((c) => c.id === 'google-drive').viaClaude, { seen: true, status: 'needs-auth' })
  assert.deepEqual(r.body.catalog.find((c) => c.id === 'google-calendar').viaClaude, { seen: false, status: null })
  r = await call('GET', '/os/connectors')
  assert.equal(r.body.accountSeen.servers.length, 2)
})
