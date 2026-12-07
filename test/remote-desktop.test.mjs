import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { createServer as createTlsServer } from 'node:tls'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { createCanvas } from '@napi-rs/canvas'
import { encode, makeParser, parseChord, charKeysym, KEYSYM } from '../bridge/guacamole.mjs'
import { HeadlessDisplay } from '../bridge/remote-screen.mjs'
import { seal, unseal, storeDesktopSecret, loadDesktopSecret, removeDesktopSecrets } from '../bridge/desktop-secrets.mjs'
import { describeActions, makeRemoteDesktop, normFingerprint, onTailnet, rdpCertificate } from '../bridge/remote-desktop.mjs'
import { makeAudit, makeSessions } from '../bridge/device-security.mjs'
import { validateConfig } from '../bridge/network-config.mjs'
import { mergeInventory, parseComputers } from '../bridge/remote-inventory.mjs'
import { networkServer } from '../bridge/network-tools.mjs'

// MERV Core runs on Linux: file modes and '/' paths mean nothing on Windows.
const posixOnly = { skip: process.platform === 'win32' && 'MERV Core is Linux-only' }

const tmp = () => mkdtempSync(join(tmpdir(), 'merv-rd-'))
/** The audit log writes in the background. */
const flushed = () => new Promise((r) => setTimeout(r, 30))
const config = (patch = {}) => {
  const c = validateConfig(null).config
  Object.assign(c.security, patch)
  return c
}

// --- the Guacamole protocol -----------------------------------------------------

test('guacamole: lengths count code points, and instructions survive any split', () => {
  const text = encode('name', 'héllo😀,;') + encode('size', 0, 1024, 768) + encode('', 'ping', 1)
  assert.ok(text.startsWith('4.name,8.héllo😀,;;'), 'the emoji counts once, separators inside a value are data')
  for (const step of [1, 2, 3, 7, text.length]) {
    const got = []
    const p = makeParser((o, a) => got.push([o, a]))
    for (let i = 0; i < text.length; i += step) p.push(text.slice(i, i + step))
    assert.deepEqual(got, [
      ['name', ['héllo😀,;']],
      ['size', ['0', '1024', '768']],
      ['', ['ping', '1']],
    ])
  }
  assert.throws(() => makeParser(() => {}).push('x.abc;'), /length/)
  assert.throws(() => makeParser(() => {}).push('3.abc!'), /terminator/)
})

test('guacamole: key chords and characters', () => {
  assert.deepEqual(parseChord('ctrl+alt+delete').syms, [KEYSYM.ctrl, KEYSYM.alt, KEYSYM.delete])
  assert.deepEqual(parseChord('Win + R').syms, [KEYSYM.win, 'r'.codePointAt(0)])
  assert.match(parseChord('ctrl+bogus').error, /bogus/)
  assert.equal(charKeysym('\n'), KEYSYM.enter)
  assert.equal(charKeysym('é'), 0xe9)
  assert.equal(charKeysym('€'), 0x01000000 | 0x20ac)
})

// --- the renderer ------------------------------------------------------------------

test('renderer: images, fills, copies and layers make the picture; sync and blobs are answered', async () => {
  const sent = []
  const d = new HeadlessDisplay({ send: (...a) => sent.push(a) })
  const png = createCanvas(10, 10)
  const g = png.getContext('2d')
  g.fillStyle = '#ff0000'
  g.fillRect(0, 0, 10, 10)
  const b64 = (await png.encode('png')).toString('base64')

  const feed = (o, ...a) => d.handle(o, a.map(String))
  feed('size', 0, 100, 50)
  feed('rect', 0, 0, 0, 100, 50)
  feed('cfill', 0xe, 0, 0, 0, 255, 255) // blue background
  feed('img', 1, 0xe, 0, 'image/png', 5, 5)
  feed('blob', 1, b64.slice(0, 12))
  feed('blob', 1, b64.slice(12))
  feed('end', 1)
  feed('copy', 0, 5, 5, 10, 10, 0xc, 0, 60, 20) // the red square, copied
  feed('size', 2, 4, 4) // a visible layer on top, green
  feed('rect', 2, 0, 0, 4, 4)
  feed('cfill', 0xe, 2, 0, 255, 0, 255)
  feed('move', 2, 0, 90, 40, 1)
  feed('sync', 1234)
  await d.settle()

  assert.deepEqual(sent.filter(([o]) => o === 'ack'), [['ack', '1', 'OK', 0], ['ack', '1', 'OK', 0]])
  assert.deepEqual(sent.at(-1), ['sync', '1234'])
  assert.equal(d.frames, 1)

  const shot = await d.snapshot({ format: 'png' })
  assert.equal(shot.width, 100)
  assert.equal(shot.height, 50)
  const { loadImage } = await import('@napi-rs/canvas')
  const img = await loadImage(shot.data)
  const c = createCanvas(100, 50)
  const ctx = c.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const px = (x, y) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)]
  assert.deepEqual(px(1, 1), [0, 0, 255], 'background')
  assert.deepEqual(px(8, 8), [255, 0, 0], 'the image')
  assert.deepEqual(px(64, 24), [255, 0, 0], 'the copy')
  assert.deepEqual(px(91, 41), [0, 255, 0], 'the layer on top')
  const small = await d.snapshot({ maxWidth: 50 })
  assert.equal(small.width, 50)
  assert.equal(small.mimeType, 'image/jpeg')
})

// --- stored passwords --------------------------------------------------------------

test('secrets: encrypted, bound to their computer, and never on disk in the clear', posixOnly, () => {
  const dir = tmp()
  const opts = { store: join(dir, 'desktop-secrets.json'), keyPath: join(dir, 'home', 'secret.key') }
  assert.deepEqual(loadDesktopSecret('pc', 'rdp', opts), {}, 'none stored')
  storeDesktopSecret('Office-PC', 'rdp', 'Hunter2-correct-horse', opts)
  const raw = readFileSync(opts.store, 'utf8')
  assert.ok(!raw.includes('Hunter2'))
  assert.equal(statSync(opts.keyPath).mode & 0o777, 0o600)
  assert.equal(statSync(opts.store).mode & 0o777, 0o640)
  assert.equal(loadDesktopSecret('office-pc', 'rdp', opts).password, 'Hunter2-correct-horse')

  // An entry moved onto another computer does not decrypt.
  const data = JSON.parse(raw)
  data.secrets['other-pc/rdp'] = data.secrets['office-pc/rdp']
  writeFileSync(opts.store, JSON.stringify(data))
  assert.match(loadDesktopSecret('other-pc', 'rdp', opts).error, /could not be decrypted/)
  // Without the key, nothing.
  assert.match(loadDesktopSecret('office-pc', 'rdp', { ...opts, keyPath: join(dir, 'missing.key') }).error, /key .* is missing/)

  const key = Buffer.alloc(32, 7)
  const box = seal(key, 'a/rdp', 'x')
  assert.equal(unseal(key, 'a/rdp', box), 'x')
  assert.throws(() => unseal(key, 'b/rdp', box))
  removeDesktopSecrets('office-pc', opts)
  assert.deepEqual(loadDesktopSecret('office-pc', 'rdp', opts), {})
})

// --- the RDP certificate -----------------------------------------------------------

/** A stand-in RDP server: X.224 negotiation, then TLS with a self-signed certificate. */
function fakeRdp({ selected = 1, failure = null, legacy = false } = {}) {
  const dir = tmp()
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=OFFICE-PC', '-days', '2', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })
  if (made.status !== 0) return null
  const key = readFileSync(join(dir, 'k.pem'))
  const cert = readFileSync(join(dir, 'c.pem'))
  const fp = spawnSync('openssl', ['x509', '-in', join(dir, 'c.pem'), '-noout', '-fingerprint', '-sha256'], { encoding: 'utf8' }).stdout.split('=')[1].trim()
  const tls = createTlsServer({ key, cert })
  const server = createServer((sock) => {
    sock.once('data', () => {
      if (legacy) return sock.write(Buffer.from([3, 0, 0, 11, 6, 0xd0, 0, 0, 0, 0, 0]))
      const rsp = Buffer.from([3, 0, 0, 19, 14, 0xd0, 0, 0, 0, 0, 0, failure ? 3 : 2, 0, 8, 0, 0, 0, 0, 0])
      rsp.writeUInt32LE(failure ?? selected, 15)
      sock.write(rsp)
      if (!failure && selected) tls.emit('connection', sock)
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, fp, close: () => server.close() })))
}

test('rdp: the certificate fingerprint is read the way openssl reads it; old or odd servers are refused', async (t) => {
  const ok = await fakeRdp()
  if (!ok) return t.skip('openssl not available')
  const got = await rdpCertificate('127.0.0.1', ok.port)
  assert.equal(got.fingerprint, ok.fp)
  assert.equal(got.subject, 'OFFICE-PC')
  ok.close()

  const legacy = await fakeRdp({ legacy: true })
  assert.match((await rdpCertificate('127.0.0.1', legacy.port)).error, /legacy RDP security/)
  legacy.close()
  const plain = await fakeRdp({ selected: 0 })
  assert.match((await rdpCertificate('127.0.0.1', plain.port)).error, /legacy RDP security/)
  plain.close()
  const failing = await fakeRdp({ failure: 5 })
  assert.match((await rdpCertificate('127.0.0.1', failing.port)).error, /requires its own RDP security/)
  failing.close()
  assert.equal(normFingerprint('ab cd:EF-01'), 'AB:CD:EF:01')
})

// --- the desktop manager ------------------------------------------------------------

const FP = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(':')

/** A guacd that is never there: an open() that answers like guacd would, and frames on demand. */
class FakeGuacd extends EventEmitter {
  constructor(log, { refuse = null } = {}) {
    super()
    this.log = log
    this.refuse = refuse
    this.sent = []
  }
  async open(opts) {
    this.log.push(opts)
    if (this.refuse) throw new Error(this.refuse)
    this.id = '$fake-connection'
    // The first picture, after the handshake, as guacd would send it.
    setTimeout(() => {
      this.emit('instruction', 'size', ['0', '200', '100'])
      this.emit('instruction', 'sync', ['1'])
    }, 5)
    return this
  }
  send(...a) {
    this.sent.push(a)
  }
  close(reason) {
    if (this.closed) return
    this.closed = true
    this.emit('close', reason)
  }
}

function world({ entry, secret = { password: 'pw' }, cert = { fingerprint: FP }, address = '100.70.0.5', security = {}, refuse = null } = {}) {
  const audited = []
  const audit = makeAudit({ path: '/dev/null', write: async (_p, t) => audited.push(JSON.parse(t)) })
  const sessions = makeSessions({ max: 3, idleMs: 60_000, audit, sweepMs: 3_600_000 })
  const opened = []
  const conns = []
  const { computers, problems } = parseComputers([{ name: 'OFFICE-PC', host: 'office-pc.lan', platform: 'windows', ...entry }])
  assert.deepEqual(problems, [])
  const [record] = mergeInventory({ enrolled: computers })
  const desktop = makeRemoteDesktop({
    network: { forgetVerified: () => {}, markVerified: () => {} },
    sessions,
    audit,
    config: config(security),
    vet: async () => ({ address, addresses: [address] }),
    secrets: () => secret,
    certificate: async () => cert,
    connection: () => {
      const c = new FakeGuacd(opened, { refuse })
      conns.push(c)
      return c
    },
  })
  return { desktop, record, sessions, audited, opened, conns }
}

test('desktop: RDP connects only with a pinned certificate that matches, a user and a password', async () => {
  const rdp = { port: 3389, user: 'CORP\\alex', certificate: FP }

  let w = world({ entry: { rdp: { ...rdp, certificate: undefined } } })
  assert.match((await w.desktop.start(w.record)).error, /no pinned RDP certificate/)
  w = world({ entry: { rdp }, secret: {} })
  assert.match((await w.desktop.start(w.record)).error, /No RDP password is stored/)
  w = world({ entry: { rdp }, cert: { fingerprint: FP.replace(/^10/, 'AA') } })
  assert.match((await w.desktop.start(w.record)).error, /not the one pinned/)
  await flushed()
  assert.equal(w.audited.find((e) => e.event === 'hostkey-mismatch').device, 'OFFICE-PC')
  assert.equal(w.opened.length, 0, 'guacd never asked')

  w = world({ entry: { rdp } })
  const s = await w.desktop.start(w.record, { identity: 'the phone' })
  assert.equal(s.error, undefined)
  const p = w.opened[0]
  assert.equal(p.select, 'rdp')
  assert.equal(p.params.hostname, '100.70.0.5', 'the vetted address, not the name')
  assert.equal(p.params.username, 'alex')
  assert.equal(p.params.domain, 'CORP')
  assert.equal(p.params['ignore-cert'], 'true', 'only after our own check above')
  assert.equal(w.sessions.open()[0].protocol, 'rdp')
  await flushed()
  assert.ok(!JSON.stringify(w.audited).includes('"pw"'), 'the password is never audited')
  const again = await w.desktop.start(w.record)
  assert.equal(again.reused, true)
  assert.equal(w.opened.length, 1)
  w.desktop.stopAll()
  assert.equal(w.sessions.open().length, 0)
  assert.equal(w.conns[0].closed, true)
  w.sessions.stop()
})

test('desktop: VNC is refused off the tailnet unless allowed, and then comes with a warning', async () => {
  assert.equal(onTailnet('100.70.0.5'), true)
  assert.equal(onTailnet('192.168.1.5'), false)
  let w = world({ entry: { vnc: { port: 5900 } }, address: '192.168.1.40' })
  assert.match((await w.desktop.start(w.record)).error, /VNC is not encrypted/)
  w = world({ entry: { vnc: { port: 5900 } }, address: '192.168.1.40', security: { allowUnencryptedVnc: true } })
  const s = await w.desktop.start(w.record)
  assert.match(s.desktop.warning, /unencrypted/)
  await flushed()
  assert.equal(w.audited.find((e) => e.event === 'desktop-open').unencrypted, true)
  w.desktop.stopAll()
  w = world({ entry: { vnc: { port: 5901 } } })
  assert.equal((await w.desktop.start(w.record)).desktop.warning, null, 'on the tailnet: no warning')
  assert.equal(w.opened[0].params.port, '5901')
  w.desktop.stopAll()
})

test('desktop: a refusal from guacd or the computer ends the session at once, with the reason', async () => {
  let w = world({ entry: { vnc: {} }, refuse: 'guacd is not running on the Core' })
  assert.match((await w.desktop.start(w.record)).error, /guacd is not running/)
  assert.equal(w.sessions.open().length, 0)

  w = world({ entry: { vnc: {} } })
  const orig = FakeGuacd.prototype.open
  w.desktop = makeRemoteDesktop({
    network: null,
    sessions: w.sessions,
    audit: null,
    config: config(),
    vet: async () => ({ address: '100.70.0.5' }),
    secrets: () => ({}),
    connection: () => {
      const c = new FakeGuacd([])
      c.open = async function () {
        setTimeout(() => this.emit('instruction', 'error', ['Aborted. See logs.', '519']), 5)
        return this
      }
      return c
    },
  })
  const t0 = Date.now()
  const r = await w.desktop.start(w.record)
  assert.match(r.error, /refused the remote desktop \(guacd said: Aborted\. See logs\)/)
  assert.ok(Date.now() - t0 < 2000, 'not left waiting for the timeout')
  assert.equal(w.sessions.open().length, 0)
  FakeGuacd.prototype.open = orig
})

test('desktop: input is scaled to the remote screen, and audited without what was typed', async () => {
  const w = world({ entry: { vnc: {} } })
  const shot = await w.desktop.screenshot(w.record, { maxWidth: 100 })
  assert.equal(shot.shot.width, 100)
  assert.equal(shot.shot.sourceWidth, 200)
  const conn = w.conns[0]
  conn.sent.length = 0
  const r = await w.desktop.input(w.record, [
    { type: 'click', x: 10, y: 20 },
    { type: 'type', text: 'secret words' },
    { type: 'key', keys: 'ctrl+s' },
  ])
  assert.equal(r.error, undefined)
  const mouse = conn.sent.filter(([o]) => o === 'mouse')
  assert.deepEqual(mouse[1], ['mouse', 20, 40, 1], 'doubled: the picture was half size')
  const keys = conn.sent.filter(([o]) => o === 'key')
  assert.equal(keys.length, 12 * 2 + 4)
  await flushed()
  const a = w.audited.find((e) => e.event === 'remote-input')
  assert.equal(a.actions, 'click 10,20; type (12 characters); key ctrl+s')
  assert.ok(!JSON.stringify(w.audited).includes('secret words'))
  assert.match((await w.desktop.input(w.record, [{ type: 'key', keys: 'hyper+q' }])).error, /Unknown key/)
  assert.equal(describeActions([{ type: 'drag', x: 1, y: 2, to_x: 3, to_y: 4 }]), 'drag 1,2→3,4')
  w.desktop.stopAll()
  assert.match((await w.desktop.input(w.record, [{ type: 'wait', ms: 1 }])).error, /no remote desktop open/)
})

test('desktop: a live-view ticket is one-time, and view-only viewers cannot send input', async () => {
  const w = world({ entry: { vnc: {} } })
  await w.desktop.start(w.record)
  const fakeWs = () => {
    const ws = new EventEmitter()
    ws.readyState = 1
    ws.sent = []
    ws.send = (t) => ws.sent.push(t)
    ws.close = (code, reason) => (ws.closed = [code, reason])
    return ws
  }
  const bad = fakeWs()
  await w.desktop.attachViewer(bad, 'not-a-ticket')
  assert.deepEqual(bad.closed, [4401, '769'])

  const ticket = w.desktop.ticket(w.record, { control: false })
  const ws = fakeWs()
  await w.desktop.attachViewer(ws, ticket)
  assert.equal(w.opened.at(-1).select, '$fake-connection', 'joins the Core\'s connection')
  assert.equal(w.opened.at(-1).params['read-only'], 'true')
  assert.match(ws.sent[0], /^0\.,36\./, 'the tunnel id comes first')
  const join = w.conns.at(-1)
  ws.emit('message', Buffer.from(encode('mouse', 1, 1, 1) + encode('key', 65, 1) + encode('sync', 5) + encode('', 'ping', 9)))
  assert.deepEqual(join.sent, [['sync', '5']], 'input dropped, sync passed on')
  assert.equal(ws.sent.at(-1), encode('', 'ping', '9'), 'pings answered')

  const again = fakeWs()
  await w.desktop.attachViewer(again, ticket)
  assert.deepEqual(again.closed, [4401, '769'], 'used once')
  await flushed()
  assert.equal(w.audited.filter((e) => e.event === 'live-view').length, 1)
  w.desktop.stopAll()
  assert.deepEqual(ws.closed, [1000, '0'], 'viewers close with the desktop')
})

test('tools: remote input only with actions on; enrolled RDP shows in inspect and connects', async () => {
  const w = world({ entry: { rdp: { user: 'alex', certificate: FP } } })
  const network = {
    config: config(),
    current: async () => ({ records: [w.record] }),
    refresh: async () => ({ records: [w.record] }),
    find: () => w.record,
  }
  const access = { disconnect: async () => ({ ok: true }) }
  const ro = networkServer({ network, access, desktop: w.desktop, sessions: w.sessions })
  assert.equal(ro.instance._registeredTools.remote_desktop_input, undefined)
  const rw = networkServer({ network, access, desktop: w.desktop, sessions: w.sessions, allowWrites: true })
  assert.ok(rw.instance._registeredTools.remote_desktop_input)

  const run = (s, n, a) => {
    const t = s.instance._registeredTools[n]
    return (t.handler ?? t.callback)(a, {})
  }
  const txt = (r) => r.content.map((c) => c.text ?? '').join('\n')
  assert.match(txt(await run(ro, 'inspect_computer', { computer: 'office-pc' })), /over RDP \(remote desktop\)[\s\S]*RDP as alex, certificate pinned/)
  const c = await run(ro, 'connect_remote_computer', { computer: 'office-pc' })
  assert.match(txt(c), /Connected to OFFICE-PC's remote desktop over RDP/)
  const input = await run(rw, 'remote_desktop_input', { computer: 'office-pc', actions: [{ type: 'click', x: 1, y: 1 }] })
  assert.equal(input.content[1].type, 'image')
  assert.match(txt(await run(ro, 'disconnect_remote_computer', { computer: 'office-pc' })), /remote desktop \(RDP\)/)
  assert.equal(w.sessions.open().length, 0)
  w.sessions.stop()
})
