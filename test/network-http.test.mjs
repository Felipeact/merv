import test from 'node:test'
import assert from 'node:assert/strict'
import { makeNetworkHttp, deviceView } from '../bridge/network-http.mjs'
import { validateConfig } from '../bridge/network-config.mjs'
import { makeSessions } from '../bridge/device-security.mjs'
import { mergeInventory, parseComputers } from '../bridge/remote-inventory.mjs'

const FP = Array.from({ length: 32 }, () => 'AB').join(':')

function world({ allowWrites = false } = {}) {
  const config = validateConfig(null).config
  const enrolled = parseComputers([
    { name: 'office-pc', host: '100.70.0.5', platform: 'windows', rdp: { user: 'alex', certificate: FP }, ssh: { user: 'alex' } },
  ]).computers
  const records = mergeInventory({
    enrolled,
    lan: [{ name: null, hostname: null, addresses: ['192.168.1.9'], mac: 'aa:bb:cc:00:00:09', protocols: ['ssh'], platform: null, reachable: true }],
  })
  const calls = []
  const sessions = makeSessions({ max: 3, idleMs: 60_000, sweepMs: 3_600_000 })
  const network = {
    config,
    current: async () => ({ records }),
    refresh: async (o) => (calls.push(['refresh', o]), { records }),
    snapshot: () => ({ records, at: '2026-12-07T10:00:00.000Z', ranges: [{ cidr: '192.168.1.0/24', kind: 'lan', iface: 'eth0' }], skipped: [], problems: [] }),
    probe: async (r) => r.addresses.map((address) => ({ address, services: ['rdp'] })),
  }
  const access = {
    verify: async () => ({ ok: true }),
    metrics: async () => ({ metrics: { os: 'Windows', cpuPercent: 12 } }),
    connect: async (r, o) => (calls.push(['ssh', r.name, o.identity]), sessions.create({ deviceId: r.id, device: r.name, protocol: 'ssh', identity: 'x', close: () => {} })),
    disconnect: async () => ({ ok: true }),
  }
  let open = null
  const desktop = {
    list: () => (open ? [open] : []),
    find: () => open,
    start: async (r, o) => {
      calls.push(['desktop', r.name, o])
      const made = sessions.create({ deviceId: r.id, device: r.name, protocol: 'rdp', identity: 'y', close: () => {} })
      open = { deviceId: r.id, protocol: 'rdp', viewers: new Set(), warning: null, session: made.session }
      return { desktop: open }
    },
    ticket: (r, o) => (calls.push(['ticket', o]), 'T1'),
    stop: () => ((open = null), { ok: true }),
  }
  const audit = { tail: (n) => [{ at: '1', event: 'a' }, { at: '2', event: 'b' }].slice(-n) }
  const handle = makeNetworkHttp({ network, access, desktop, sessions, audit, allowWrites })
  return { handle, calls, sessions, records }
}

/** One request through the handler, as the bridge would make it. */
async function call(handle, method, path, body, headers = { origin: 'http://localhost:5173' }) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = { method, url: path, headers, async *[Symbol.asyncIterator]() { yield* chunks } }
  let status = 0
  let data = ''
  const res = { writeHead: (s) => (status = s), end: (t) => (data = t) }
  const handled = await handle(req, res, {})
  return { handled, status, data: data ? JSON.parse(data) : null }
}

test('net http: the state is the inventory, sessions and settings, nothing secret', async () => {
  const w = world()
  assert.equal((await call(w.handle, 'GET', '/dash/state')).handled, false, 'not ours')
  const r = await call(w.handle, 'GET', '/net/state')
  assert.equal(r.status, 200)
  assert.equal(r.data.devices.length, 2)
  const pc = r.data.devices.find((d) => d.name === 'office-pc')
  assert.equal(pc.enrolled.rdp.certificatePinned, true)
  assert.equal(pc.enrolled.rdp.certificate, undefined, 'the shape is explicit')
  assert.equal(r.data.writes, false)
  assert.equal(r.data.ranges[0].cidr, '192.168.1.0/24')
  assert.deepEqual((await call(w.handle, 'GET', '/net/audit?n=1')).data.events, [{ at: '2', event: 'b' }])
  assert.equal(deviceView(w.records[0]).access, 'enrolled')
})

test('net http: POSTs need an Origin, a known device, and actions on to take control', async () => {
  const w = world()
  assert.equal((await call(w.handle, 'POST', '/net/discover', { thorough: true }, {})).status, 403)
  assert.equal((await call(w.handle, 'POST', '/net/discover', { thorough: true })).status, 200)
  assert.deepEqual(w.calls[0], ['refresh', { sweep: true }])
  assert.equal((await call(w.handle, 'POST', '/net/check', { id: 'nope' })).status, 404)
  const id = 'pc:office-pc'
  const chk = await call(w.handle, 'POST', '/net/check', { id })
  assert.deepEqual(chk.data.ssh, { ok: true })
  assert.match((await call(w.handle, 'POST', '/net/metrics', { id })).data.summary, /Windows; CPU 12%/)
  const v = await call(w.handle, 'POST', '/net/view', { id, control: true })
  assert.equal(v.data.ticket, 'T1')
  assert.equal(v.data.control, false, 'actions off: watching only, whatever the page asks')
  assert.deepEqual(w.calls.at(-1), ['ticket', { control: false, by: null }])
  assert.equal(w.calls.find((c) => c[0] === 'desktop')[2].identity, 'the dashboard')
  const s = await call(w.handle, 'POST', '/net/connect', { id, protocol: 'ssh' })
  assert.equal(s.data.session.protocol, 'ssh')
  const d = await call(w.handle, 'POST', '/net/disconnect', { id })
  assert.deepEqual(d.data.closed, ['ssh', 'desktop'])
  assert.equal((await call(w.handle, 'DELETE', '/net/state')).status, 405)
  w.sessions.stop()

  const rw = world({ allowWrites: true })
  assert.equal((await call(rw.handle, 'POST', '/net/view', { id, control: true })).data.control, true)
  assert.equal((await call(rw.handle, 'POST', '/net/view', { id, control: false })).data.control, false)
  rw.sessions.stop()
})
