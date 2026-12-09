// Connectors that sign in (bridge/connector-oauth.mjs, connectors.mjs) and the
// catalog of known ones (bridge/connector-catalog.mjs), against a small local
// service that does MCP's OAuth: discovery, registration, PKCE, refresh.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeConnectors } from '../bridge/connectors.mjs'
import { makeConnectorOAuth } from '../bridge/connector-oauth.mjs'
import { CATALOG } from '../bridge/connector-catalog.mjs'
import { makeOs } from '../bridge/os.mjs'

/** A service with an MCP endpoint behind OAuth. */
async function fakeService({ dcr = true } = {}) {
  const st = { clients: new Map(), codes: new Map(), refresh: new Map(), revoked: [], registered: 0, refreshOk: true, seen: [] }
  const srv = createServer(async (req, res) => {
    const base = `http://127.0.0.1:${srv.address().port}`
    let body = ''
    for await (const c of req) body += c
    const send = (code, data, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(data))
    }
    const url = new URL(req.url, base)
    st.seen.push(url.pathname)
    if (url.pathname === '/mcp') {
      if (req.headers.authorization === 'Bearer access-1' || req.headers.authorization === 'Bearer access-2') return send(200, { ok: true })
      return send(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` })
    }
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') return send(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['read'] })
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return send(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        ...(dcr ? { registration_endpoint: `${base}/register` } : {}),
        revocation_endpoint: `${base}/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      })
    }
    if (url.pathname === '/register' && dcr) {
      const meta = JSON.parse(body)
      const id = `client-${++st.registered}`
      st.clients.set(id, meta)
      return send(201, { ...meta, client_id: id })
    }
    if (url.pathname === '/token') {
      const f = new URLSearchParams(body)
      if (f.get('grant_type') === 'authorization_code') {
        const c = st.codes.get(f.get('code'))
        st.codes.delete(f.get('code'))
        const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url')
        if (!c || c.challenge !== challenge || c.redirect !== f.get('redirect_uri')) return send(400, { error: 'invalid_grant' })
        st.refresh.set('refresh-1', true)
        return send(200, { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 })
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (!st.refreshOk || !st.refresh.has(f.get('refresh_token'))) return send(400, { error: 'invalid_grant' })
        return send(200, { access_token: 'access-2', token_type: 'Bearer', expires_in: 3600 })
      }
      return send(400, { error: 'unsupported_grant_type' })
    }
    if (url.pathname === '/revoke') {
      st.revoked.push(new URLSearchParams(body).get('token'))
      return send(200, {})
    }
    send(404, {})
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${srv.address().port}`
  /** The user says yes on the service's page: it hands back a code for this sign-in. */
  const approve = (authUrl) => {
    const u = new URL(authUrl)
    const code = `code-${randomBytes(4).toString('hex')}`
    st.codes.set(code, { challenge: u.searchParams.get('code_challenge'), redirect: u.searchParams.get('redirect_uri') })
    return { code, state: u.searchParams.get('state'), u }
  }
  return { st, base, approve, close: () => srv.close() }
}

function setup(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'merv-conn-'))
  let t = 1_000_000
  const clock = { now: () => t, add: (ms) => (t += ms) }
  const connectors = makeConnectors({ file: join(dir, 'connectors.json'), keyPath: join(dir, 'secret.key'), now: clock.now })
  const oauth = makeConnectorOAuth({ connectors, now: clock.now, ...opts })
  return { dir, connectors, oauth, clock }
}

const REDIRECT = 'https://core.example.ts.net/bridge/os/connectors/callback'

test('sign-in: registers MERV, sends the browser to the service, and keeps the tokens sealed', async () => {
  const svc = await fakeService()
  const { dir, connectors, oauth } = setup()
  try {
    connectors.add({ name: 'notes', type: 'http', url: `${svc.base}/mcp`, auth: 'oauth' })
    assert.deepEqual(connectors.servers(), {}, 'not used before it is signed in')
    assert.equal(connectors.list().servers[0].needsSignIn, true)

    const { url } = await oauth.start('notes', REDIRECT)
    const back = svc.approve(url)
    assert.equal(back.u.searchParams.get('redirect_uri'), REDIRECT)
    assert.equal(back.u.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(back.u.searchParams.get('resource'), `${svc.base}/mcp`)
    assert.equal(svc.st.registered, 1)
    assert.deepEqual(svc.st.clients.get('client-1').redirect_uris, [REDIRECT])

    assert.deepEqual(await oauth.callback({ state: back.state, code: back.code }), { name: 'notes' })
    assert.deepEqual(connectors.servers().notes, { type: 'http', url: `${svc.base}/mcp`, headers: { Authorization: 'Bearer access-1' } })
    const row = connectors.list().servers[0]
    assert.equal(row.connected, true)
    assert.equal(JSON.stringify(connectors.list()).includes('access-1'), false, 'the page never sees a token')

    const file = readFileSync(join(dir, 'connectors.json'), 'utf8')
    assert.equal(/access-1|refresh-1|client-1/.test(file), false, 'tokens and registration are sealed')
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'connectors.json')).mode & 0o777, 0o600)

    // The token works on the real endpoint.
    const r = await fetch(`${svc.base}/mcp`, { method: 'POST', headers: connectors.servers().notes.headers })
    assert.equal(r.status, 200)
  } finally {
    svc.close()
  }
})

test('sign-in: a state works once, for its own sign-in, and not after ten minutes', async () => {
  const svc = await fakeService()
  const { connectors, oauth, clock } = setup()
  try {
    connectors.add({ name: 'notes', type: 'http', url: `${svc.base}/mcp`, auth: 'oauth' })
    await assert.rejects(oauth.callback({ state: 'made-up', code: 'x' }), /unknown or has expired/)

    let back = svc.approve((await oauth.start('notes', REDIRECT)).url)
    await oauth.callback(back)
    await assert.rejects(oauth.callback(back), /unknown or has expired/, 'not twice')

    back = svc.approve((await oauth.start('notes', REDIRECT)).url)
    clock.add(11 * 60_000)
    await assert.rejects(oauth.callback(back), /unknown or has expired/)

    back = svc.approve((await oauth.start('notes', REDIRECT)).url)
    await assert.rejects(oauth.callback({ state: back.state, error: 'access_denied' }), /did not sign MERV in/)
    assert.deepEqual(connectors.servers(), {})
  } finally {
    svc.close()
  }
})

test('refresh: renewed before it runs out; one that cannot be renewed asks to sign in again', async () => {
  const svc = await fakeService()
  const { connectors, oauth, clock } = setup()
  try {
    connectors.add({ name: 'notes', type: 'http', url: `${svc.base}/mcp`, auth: 'oauth' })
    await oauth.callback(svc.approve((await oauth.start('notes', REDIRECT)).url))

    assert.deepEqual(await oauth.refreshDue(), [])
    assert.equal(connectors.servers().notes.headers.Authorization, 'Bearer access-1', 'not yet due')
    clock.add(3600_000 - 4 * 60_000)
    assert.deepEqual(await oauth.refreshDue(), [])
    assert.equal(connectors.servers().notes.headers.Authorization, 'Bearer access-2', 'renewed early')

    svc.st.refreshOk = false
    clock.add(3600_000 - 4 * 60_000)
    assert.deepEqual(await oauth.refreshDue(), ['notes'])
    assert.equal(connectors.servers().notes, undefined, 'never sent with a dead token')
    assert.equal(connectors.list().servers[0].needsSignIn, true)
  } finally {
    svc.close()
  }
})

test('a client made by hand (no registration): used as given, never replaced', async () => {
  const svc = await fakeService({ dcr: false })
  const { dir, connectors, oauth } = setup()
  try {
    connectors.add({ name: 'mail', type: 'http', url: `${svc.base}/mcp`, auth: 'oauth', client: { client_id: 'my-app.example', client_secret: 'shh-secret' } })
    assert.equal(readFileSync(join(dir, 'connectors.json'), 'utf8').includes('shh-secret'), false)
    const back = svc.approve((await oauth.start('mail', REDIRECT)).url)
    assert.equal(back.u.searchParams.get('client_id'), 'my-app.example')
    assert.equal(svc.st.registered, 0)
    await oauth.callback(back)
    assert.equal(connectors.servers().mail.headers.Authorization, 'Bearer access-1')
    assert.equal(connectors.list().servers[0].ownClient, true)
  } finally {
    svc.close()
  }
})

test('another address registers again; removing revokes the tokens', async () => {
  const svc = await fakeService()
  const { connectors, oauth } = setup()
  try {
    connectors.add({ name: 'notes', type: 'http', url: `${svc.base}/mcp`, auth: 'oauth' })
    await oauth.callback(svc.approve((await oauth.start('notes', REDIRECT)).url))
    await oauth.callback(svc.approve((await oauth.start('notes', 'http://localhost:8787/os/connectors/callback')).url))
    assert.equal(svc.st.registered, 2)
    const before = connectors.oauthGet('notes')
    connectors.remove('notes')
    assert.equal(await oauth.revoke(before), false, 'only over https')
    const https = { ...before, discovery: { authorizationServerMetadata: { revocation_endpoint: `${svc.base}/revoke` } } }
    const posted = []
    const fake = makeConnectorOAuth({ connectors, fetchFn: async (u, init) => (posted.push(String(init.body)), { ok: true }) })
    https.discovery.authorizationServerMetadata.revocation_endpoint = 'https://auth.example.com/revoke'
    assert.equal(await fake.revoke(https), true)
    assert.match(posted[0], /token=refresh-1&token_type_hint=refresh_token/)
    assert.match(posted[1], /token=access-1&token_type_hint=access_token/)
  } finally {
    svc.close()
  }
})

// --- the page's side: /os/connectors ---------------------------------------------------------

function osFor({ writes = true, mayManage } = {}) {
  const { dir, connectors, oauth } = setup()
  const audit = []
  const handle = makeOs({
    home: dir, roots: [dir], devices: null, vault: { get: () => null }, connectors, connectorAuth: oauth, writes,
    audit: { log: (e, f) => audit.push({ e, ...f }) },
    originOk: (req) => req.headers.origin === 'https://core.example.ts.net',
    ...(mayManage ? { mayManage } : {}),
  })
  const call = async (method, path, body, headers = { origin: 'https://core.example.ts.net' }) => {
    const chunks = body ? [Buffer.from(JSON.stringify(body))] : []
    const req = Object.assign((async function* () { yield* chunks })(), { method, url: path, headers })
    let status = 0
    let out = ''
    let type = ''
    const res = {
      writeHead: (s, h) => ((status = s), (type = h?.['content-type'] ?? '')),
      end: (t) => (out = t ?? ''),
    }
    await handle(req, res, {})
    return { status, body: type.includes('json') ? JSON.parse(out) : out }
  }
  return { call, connectors, audit }
}

test('/os/connectors: add from the catalog, sign in, come back', async () => {
  const svc = await fakeService()
  const { call, connectors, audit } = osFor()
  try {
    let r = await call('GET', '/os/connectors/catalog')
    assert.equal(r.body.catalog.length, CATALOG.length)
    r = await call('POST', '/os/connectors', { action: 'add-catalog', id: 'github' })
    assert.match(r.body.error, /needs a key/)
    r = await call('POST', '/os/connectors', { action: 'add-catalog', id: 'github', token: 'ghp_x' })
    assert.equal(r.status, 200)
    assert.deepEqual(connectors.servers().github.headers, { Authorization: 'Bearer ghp_x' })
    r = await call('POST', '/os/connectors', { action: 'add-catalog', id: 'gmail' })
    assert.match(r.body.error, /your own OAuth client/)
    r = await call('GET', '/os/connectors/catalog')
    assert.equal(r.body.catalog.find((c) => c.id === 'github').added, 'github')

    // A custom one that signs in, then the sign-in through the page.
    r = await call('POST', '/os/connectors', { action: 'add', name: 'notes', type: 'http', url: `${svc.base}/mcp`, auth: 'oauth' })
    assert.equal(r.status, 200)
    r = await call('POST', '/os/connectors', { action: 'signin', name: 'notes', callback: 'https://evil.example/os/connectors/callback' })
    assert.match(r.body.error, /only come back to this page/)
    r = await call('POST', '/os/connectors', { action: 'signin', name: 'notes', callback: 'https://core.example.ts.net/bridge/somewhere' })
    assert.match(r.body.error, /not MERV's sign-in address/)
    r = await call('POST', '/os/connectors', { action: 'signin', name: 'notes', callback: REDIRECT })
    const back = svc.approve(r.body.url)
    r = await call('GET', `/os/connectors/callback?state=${back.state}&code=${back.code}`, null, {})
    assert.equal(r.status, 200)
    assert.match(r.body, /notes is connected/)
    assert.equal(connectors.servers().notes.headers.Authorization, 'Bearer access-1')
    r = await call('GET', `/os/connectors/callback?state=${back.state}&code=${back.code}`, null, {})
    assert.equal(r.status, 400)
    assert.ok(audit.some((a) => a.action === 'signed-in' && a.name === 'notes'))
    assert.equal(JSON.stringify(audit).includes('ghp_x'), false, 'no key in the audit log')
  } finally {
    svc.close()
  }
})

test('/os/connectors: nothing new with actions off, or from someone who may not manage the Core', async () => {
  let r = await osFor({ writes: false }).call('POST', '/os/connectors', { action: 'add-catalog', id: 'deepwiki' })
  assert.equal(r.status, 403)
  const guest = osFor({ mayManage: async () => ({ ok: false, error: 'vpn:guest is not allowed to manage computers' }) })
  r = await guest.call('POST', '/os/connectors', { action: 'add-catalog', id: 'deepwiki' })
  assert.equal(r.status, 403)
  assert.match(r.body.error, /not allowed/)
  r = await guest.call('POST', '/os/connectors', { action: 'toggle', name: 'x', enabled: false })
  assert.match(r.body.error, /No connector/, 'switching off is never blocked by that check')
})

test('catalog: every entry is complete, https, and says how it signs in', () => {
  const ids = new Set()
  for (const c of CATALOG) {
    assert.match(c.id, /^[a-z][a-z0-9-]{1,39}$/, c.id)
    assert.ok(!ids.has(c.id), `${c.id} once`)
    ids.add(c.id)
    for (const k of ['name', 'author', 'category', 'description', 'docs']) assert.ok(c[k], `${c.id}.${k}`)
    assert.match(c.url, /^https:\/\//)
    assert.match(c.docs, /^https:\/\//)
    assert.ok(['oauth', 'oauth-own-client', 'token', 'none'].includes(c.auth), c.id)
    if (c.auth === 'token') assert.ok(c.tokenHeader && c.tokenHint, c.id)
    if (c.auth === 'oauth-own-client') assert.ok(c.setup, c.id)
  }
})
