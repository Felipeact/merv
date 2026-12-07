import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateConfig } from '../bridge/network-config.mjs'
import { makeNetworkGuard, principalOf, isLoopbackHost } from '../bridge/network-auth.mjs'
import { auditFiles, fileProblem, makeAudit, makeSessions, verifyAudit } from '../bridge/device-security.mjs'
import { loadDesktopSecret } from '../bridge/desktop-secrets.mjs'
import { loadComputers, mergeInventory, parseComputers } from '../bridge/remote-inventory.mjs'
import { closeStaleMasters, makeRemoteAccess } from '../bridge/remote-access.mjs'
import { makeRemoteDesktop } from '../bridge/remote-desktop.mjs'
import { commandProblem, pathProblem } from '../bridge/policy.mjs'
import { parseFunnel, parseOwner } from '../bridge/tailnet.mjs'
import { makeNetworkHttp } from '../bridge/network-http.mjs'
import { networkServer } from '../bridge/network-tools.mjs'

// MERV Core runs on Linux: file modes and '/' paths mean nothing on Windows.
const posixOnly = { skip: process.platform === 'win32' && 'MERV Core is Linux-only' }

const tmp = () => mkdtempSync(join(tmpdir(), 'merv-hard-'))
const flushed = () => new Promise((r) => setTimeout(r, 30))
const settings = (raw = null) => validateConfig(raw).config

// --- settings ------------------------------------------------------------------------

test('settings: managers are Tailscale logins, and the new limits are bounded', () => {
  const { config, problems } = validateConfig({
    security: { managers: ['Owner@Example.com', '*', 'not a login', 7] },
    limits: { maxSessionMinutes: 2, maxAuthFailures: 3, maxViewersPerDesktop: 99, auditLogMaxMB: 5 },
  })
  assert.deepEqual(config.security.managers, ['owner@example.com', '*'])
  assert.equal(problems.filter((p) => p.startsWith('security.managers')).length, 2)
  assert.equal(config.limits.maxSessionMinutes, 480, 'out of range: the default')
  assert.equal(config.limits.maxAuthFailures, 3)
  assert.equal(config.limits.maxViewersPerDesktop, 2)
  assert.equal(config.limits.auditLogMaxMB, 5)
  assert.deepEqual(validateConfig(null).config.security.managers, [], 'empty by default: the Core owner')
})

// --- who is asking ----------------------------------------------------------------------

test('principal: the Core itself, or a tailnet device with the login Serve gave it', () => {
  const origins = new Set(['https://core.tail.ts.net'])
  assert.equal(principalOf({ headers: { origin: 'http://localhost:5173' } }, { tailnetOrigins: origins }).kind, 'local')
  assert.deepEqual(principalOf({ headers: { 'x-merv-remote': '1', 'tailscale-user-login': 'Me@Example.com' } }), {
    kind: 'tailnet',
    login: 'me@example.com',
    label: 'me@example.com',
  })
  const tagged = principalOf({ headers: { origin: 'https://core.tail.ts.net' } }, { tailnetOrigins: origins })
  assert.equal(tagged.kind, 'tailnet', 'the tailnet origin is remote even without the proxy mark')
  assert.equal(tagged.login, null)
  assert.ok(isLoopbackHost('127.0.0.1') && isLoopbackHost('::1') && isLoopbackHost('[::1]') && !isLoopbackHost('0.0.0.0'))
})

test('guard: only the owner (or the listed managers) may manage computers from another device', async () => {
  const audited = []
  const audit = { log: (e, f) => audited.push({ event: e, ...f }) }
  const me = { kind: 'tailnet', login: 'me@example.com', label: 'me@example.com' }
  const other = { kind: 'tailnet', login: 'guest@example.com', label: 'guest@example.com' }
  const tagged = { kind: 'tailnet', login: null, label: 'x' }
  const local = { kind: 'local', login: null, label: 'the Core itself' }

  let g = makeNetworkGuard({ config: settings(), owner: async () => 'me@example.com', audit })
  assert.deepEqual(await g.authorize(me), { ok: true, who: 'me@example.com', login: 'me@example.com' })
  assert.equal((await g.authorize(local)).ok, true)
  assert.match((await g.authorize(other)).error, /guest@example.com is not allowed.*security\.managers/)
  assert.match((await g.authorize(tagged)).error, /no Tailscale user/)
  assert.equal(audited.filter((e) => e.event === 'access-denied').length, 2)
  assert.deepEqual(await g.describe(), { managers: ['me@example.com'], managersFrom: 'tailscale', problem: null })

  g = makeNetworkGuard({ config: settings({ security: { managers: ['guest@example.com'] } }), owner: async () => 'me@example.com' })
  assert.equal((await g.authorize(other)).ok, true, 'the list replaces the owner')
  assert.equal((await g.authorize(me)).ok, false)

  g = makeNetworkGuard({ config: settings(), owner: async () => null })
  assert.match((await g.authorize(me)).error, /could not tell which Tailscale user owns this Core/, 'unknown owner: refused, not open')
  assert.equal((await g.authorize(local)).ok, true)

  g = makeNetworkGuard({ config: settings({ security: { managers: ['*'] } }) })
  assert.equal((await g.authorize(other)).ok, true)
  assert.equal((await g.authorize(tagged)).ok, false, '"*" still needs a Tailscale user')
})

test('guard: Funnel, or anything off loopback, turns management off for everyone', async () => {
  let funnel = { on: true, hosts: ['core.tail.ts.net:443'] }
  const g = makeNetworkGuard({ config: settings(), owner: async () => 'me@example.com', funnel: async () => funnel, now: (() => { let t = 0; return () => (t += 61_000) })() })
  const local = { kind: 'local', login: null, label: 'the Core itself' }
  assert.match((await g.authorize(local)).error, /Funnel is on .*public internet/)
  funnel = { on: false, hosts: [] }
  assert.equal((await g.authorize(local)).ok, true, 'checked again: off now')
  funnel = null
  assert.equal((await g.authorize(local)).ok, true, "tailscale not answering is not Funnel")
  assert.match(await makeNetworkGuard({ config: settings(), bridgeHost: '0.0.0.0' }).problem(), /listening on 0\.0\.0\.0/)
  assert.match(await makeNetworkGuard({ config: settings(), guacdHost: '10.0.0.4' }).problem(), /gateway is set to 10\.0\.0\.4/)
  assert.deepEqual(parseFunnel({ AllowFunnel: { 'a:443': true, 'b:8443': false } }), ['a:443'])
  assert.deepEqual(parseFunnel({}), [])
  assert.equal(parseOwner({ Self: { UserID: 12 }, User: { 12: { LoginName: 'Me@Example.com' } } }), 'me@example.com')
  assert.equal(parseOwner({ Self: {} }), null)
})

test('http and tools: refused before anything is looked at or done', async () => {
  let asked = 0
  const network = { config: settings(), current: async () => (asked++, {}), snapshot: () => ({ records: [], ranges: [], skipped: [], problems: [] }) }
  const handle = makeNetworkHttp({
    network,
    access: {},
    desktop: null,
    sessions: makeSessions({ sweepMs: 3_600_000 }),
    authorize: async () => ({ ok: false, error: 'not you' }),
  })
  let status = 0
  let body = ''
  await handle({ method: 'GET', url: '/net/state', headers: {} }, { writeHead: (s) => (status = s), end: (t) => (body = t) }, {})
  assert.equal(status, 403)
  assert.deepEqual(JSON.parse(body), { error: 'not you', denied: true })
  assert.equal(asked, 0)

  const server = networkServer({ network, access: {}, sessions: makeSessions({ sweepMs: 3_600_000 }), authorize: async () => ({ ok: false, error: 'not you' }) })
  const discover = server.instance._registeredTools.discover_network_devices
  const r = await discover.handler({}, {})
  assert.equal(r.isError, true)
  assert.match(r.content[0].text, /not you/)
  assert.equal(asked, 0)
})

// --- sessions --------------------------------------------------------------------------

test('sessions: end after the time limit however busy, and sign-in failures lock a computer out for a while', async () => {
  let t = Date.parse('2026-12-07T10:00:00Z')
  const audited = []
  const s = makeSessions({ maxMs: 60 * 60_000, idleMs: 30 * 60_000, maxAuthFailures: 3, lockoutMs: 15 * 60_000, now: () => t, sweepMs: 5, audit: { log: (e, f) => audited.push({ event: e, ...f }) } })
  const { session } = s.create({ deviceId: 'pc', device: 'PC', protocol: 'ssh', identity: 'x', close: () => {} })
  s.opened(session.id)
  for (let i = 0; i < 7; i++) {
    t += 10 * 60_000
    s.touch(session.id)
  }
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(s.get(session.id).status, 'closed')
  assert.equal(s.get(session.id).endReason, 'time limit reached')

  assert.equal(s.lockedOut('pc'), null)
  s.authFailed('pc', 'PC')
  s.authFailed('pc', 'PC')
  assert.equal(s.lockedOut('pc'), null)
  s.authFailed('pc', 'PC')
  assert.match(s.lockedOut('pc'), /failed 3 times.*15 more minutes/)
  assert.equal(audited.filter((e) => e.event === 'lockout').length, 1)
  t += 15 * 60_000
  assert.equal(s.lockedOut('pc'), null, 'ends by itself')
  s.authFailed('pc', 'PC')
  s.authOk('pc')
  s.authFailed('pc', 'PC')
  s.authFailed('pc', 'PC')
  assert.equal(s.lockedOut('pc'), null, 'a success starts the count again')
  s.stop()
})

test('ssh: refused keys count towards the lockout, then MERV stops trying', async () => {
  const sessions = makeSessions({ maxAuthFailures: 2, sweepMs: 3_600_000 })
  const [computer] = parseComputers([{ name: 'box', host: '192.168.1.5', platform: 'linux', ssh: { user: 'me' } }]).computers
  const [record] = mergeInventory({ enrolled: [computer] })
  let runs = 0
  const access = makeRemoteAccess({
    network: null,
    sessions,
    config: settings(),
    run: async () => (runs++, { code: 255, stdout: '', stderr: 'me@192.168.1.5: Permission denied (publickey).' }),
    vet: async () => ({ address: '192.168.1.5' }),
    keyExists: () => true,
    pinned: () => ['merv-box ssh-ed25519 AAAA'],
    checkFile: () => null,
  })
  assert.match((await access.verify(record)).error, /refused MERV's key/)
  assert.match((await access.verify(record)).error, /refused MERV's key/)
  assert.match((await access.verify(record)).error, /failed 2 times in a row/)
  assert.equal(runs, 2, 'the third never reached the computer')

  const loose = makeRemoteAccess({ sessions: makeSessions({ sweepMs: 3_600_000 }), config: settings(), keyExists: () => true, checkFile: () => '/etc/merv/known_hosts can be changed by other users' })
  assert.match((await loose.verify(record)).error, /won't trust its pinned host keys/)
})

test('restart: SSH control connections left from before are closed, not left unlisted', posixOnly, async () => {
  const removed = []
  const ran = []
  const n = await closeStaleMasters({
    dir: '/x',
    list: () => ['a1', 'b2'],
    run: async (args) => (ran.push(args), { code: args.some((a) => a.endsWith('a1')) ? 0 : 255 }),
    remove: (p) => removed.push(p),
  })
  assert.equal(n, 1)
  assert.deepEqual(removed, ['/x/a1', '/x/b2'])
  assert.ok(ran.every((a) => a.includes('-O') && a.includes('exit')))
  assert.equal(await closeStaleMasters({ dir: '/nope', list: () => { throw new Error('ENOENT') } }), 0)
})

// --- remote desktop: tickets and viewers --------------------------------------------------

class FakeGuacd extends EventEmitter {
  sent = []
  async open() {
    this.id = '$c'
    setTimeout(() => {
      this.emit('instruction', 'size', ['0', '200', '100'])
      this.emit('instruction', 'sync', ['1'])
    }, 5)
    return this
  }
  send(...a) {
    this.sent.push(a)
  }
  close(r) {
    if (!this.closed) (this.closed = true), this.emit('close', r)
  }
}
const fakeWs = () => Object.assign(new EventEmitter(), { readyState: 1, sent: [], send(t) { this.sent.push(t) }, close(c, r) { this.closed = [c, r] } })

test('desktop: a ticket works only for whoever asked for it, and viewers are capped', async () => {
  const c = settings({ limits: { maxViewersPerDesktop: 1, maxAuthFailures: 1 } })
  const sessions = makeSessions({ maxAuthFailures: 1, sweepMs: 3_600_000 })
  const [computer] = parseComputers([{ name: 'pc', host: '100.70.0.9', platform: 'linux', vnc: {} }]).computers
  const [record] = mergeInventory({ enrolled: [computer] })
  const desktop = makeRemoteDesktop({
    network: { forgetVerified: () => {}, markVerified: () => {} },
    sessions,
    config: c,
    vet: async () => ({ address: '100.70.0.9' }),
    secrets: () => ({ password: 'pw' }),
    connection: () => new FakeGuacd(),
  })
  assert.ok((await desktop.start(record)).desktop)
  const t = desktop.ticket(record, { by: 'me@example.com' })
  const thief = fakeWs()
  await desktop.attachViewer(thief, t, { by: 'guest@example.com' })
  assert.deepEqual(thief.closed, [4401, '769'])
  const t2 = desktop.ticket(record, { by: 'me@example.com' })
  const mine = fakeWs()
  await desktop.attachViewer(mine, t2, { by: 'me@example.com' })
  assert.equal(mine.closed, undefined)
  assert.equal(desktop.viewerRoom(record), false)
  const second = fakeWs()
  await desktop.attachViewer(second, desktop.ticket(record, { by: 'me@example.com' }), { by: 'me@example.com' })
  assert.deepEqual(second.closed, [4429, '797'], 'too many viewers')
  desktop.stopAll()

  // A refused sign-in counts too, and with the limit at 1 the next try is not made.
  sessions.authFailed(record.id, 'pc')
  assert.match((await desktop.start(record)).error, /failed 1 times/)
})

// --- audit log ----------------------------------------------------------------------------

test('audit: hash-chained across rotations, private, and an edit or a removal shows', async () => {
  const dir = tmp()
  const path = join(dir, 'audit.log')
  const mirrored = []
  const a = makeAudit({ path, maxBytes: 300, keep: 2, mirror: (l) => mirrored.push(l) })
  for (let i = 0; i < 8; i++) a.log('terminal', { device: `pc${i}`, command: 'mysql --password=hunter2' })
  await a.log('session-end', { device: 'pc7' })
  assert.equal(auditFiles(path, 2).length, 3, 'rotated, two old files kept')
  assert.ok(!existsSync(`${path}.3`))
  const v = verifyAudit(path, { keep: 2 })
  assert.equal(v.ok, true)
  assert.ok(!readFileSync(path, 'utf8').includes('hunter2'), 'redacted')
  assert.equal(mirrored.length, 9)
  assert.match(mirrored[0], /^\[audit\] terminal device="pc0" #[0-9a-f]{16}$/, 'no command text in the service log')
  assert.ok(a.tail(50).length > readFileSync(path, 'utf8').trim().split('\n').length, 'tail reaches into the previous file')

  // A second writer (merv-core's own commands) continues the same chain.
  await makeAudit({ path, maxBytes: 1e6 }).log('auth-success', { device: 'pc1' })
  await a.log('session-open', { device: 'pc1' })
  assert.equal(verifyAudit(path, { keep: 2 }).ok, true)

  // A line taken out of the middle breaks the chain. (The last line alone
  // can go unnoticed in the file: the copy in the service log has its hash.)
  const one = join(dir, 'one.log')
  const b = makeAudit({ path: one })
  for (let i = 0; i < 4; i++) b.log('terminal', { device: `pc${i}` })
  await b.log('session-end')
  const lines = readFileSync(one, 'utf8').trimEnd().split('\n')
  writeFileSync(one, [lines[0], ...lines.slice(2)].join('\n') + '\n')
  const broken = verifyAudit(one)
  assert.equal(broken.ok, false)
  assert.equal(broken.line, 2)
  assert.match(broken.reason, /edited, removed or reordered/)
})

// --- credentials ------------------------------------------------------------------------

test('permissions: credentials private, enrollment root\'s, and loose files are not used', posixOnly, () => {
  const st = (mode, uid = 1000) => () => ({ mode: 0o100000 | mode, uid })
  const as = { uid: 1000 }
  assert.equal(fileProblem('/k', 'private', { ...as, stat: st(0o600) }), null)
  assert.match(fileProblem('/k', 'private', { ...as, stat: st(0o644) }), /read by other users \(mode 0644\)/)
  assert.equal(fileProblem('/etc/merv/computers.json', 'admin', { ...as, stat: st(0o644, 0) }), null)
  assert.match(fileProblem('/etc/merv/computers.json', 'admin', { ...as, stat: st(0o644, 1000) }), /MERV could change it himself/)
  assert.match(fileProblem('/etc/merv/computers.json', 'admin', { ...as, stat: st(0o666, 0) }), /changed by other users/)
  assert.equal(fileProblem('/s', 'sealed', { ...as, stat: st(0o640, 0) }), null)
  assert.match(fileProblem('/s', 'sealed', { ...as, stat: st(0o644, 0) }), /read by every user/)
  assert.match(fileProblem('/s', 'sealed', { ...as, stat: st(0o660, 0) }), /changed by its group/)
  assert.equal(fileProblem('/nope', 'private', { ...as, stat: () => { throw new Error('ENOENT') } }), null)

  const loose = (p) => `${p} is loose.`
  assert.match(loadDesktopSecret('pc', 'rdp', { checkFile: loose }).error, /not used: .* merv-core doctor --fix/)
  const inv = loadComputers({ read: () => '[]', checkFile: loose })
  assert.deepEqual(inv.computers, [])
  assert.match(inv.problems[0], /No computer is treated as enrolled/)
})

test("policy: MERV's own tools keep away from its keys, lock and audit log, not its workspace", () => {
  for (const c of ['cat ~/.merv/secret.key', 'cp /etc/merv/desktop-secrets.json /tmp', 'ls ~/.merv/ssh', 'echo > ~/.merv/audit.log', 'cat $MERV_SECRET_KEY']) {
    assert.ok(commandProblem(c), c)
  }
  assert.equal(commandProblem('ls ~/.merv/workspace && df -h'), null)
  const roots = [homedir()]
  assert.match(pathProblem(join(homedir(), '.merv', 'secret.key'), { cwd: '/', roots }), /holds credentials/)
  assert.match(pathProblem(join(homedir(), '.merv', 'ssh', 'id_ed25519'), { cwd: '/', roots }), /holds credentials/)
  assert.match(pathProblem(join(homedir(), '.merv', 'lock.json'), { cwd: '/', roots }), /holds credentials/)
  assert.equal(pathProblem(join(homedir(), '.merv', 'workspace', 'notes.md'), { cwd: '/', roots }), null)
})
