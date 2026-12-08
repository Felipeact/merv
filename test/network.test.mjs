import test from 'node:test'
import assert from 'node:assert/strict'
import { addressAllowed, inCidr, isManagedAddress, parseCidr, validateConfig, DEFAULT_CONFIG } from '../bridge/network-config.mjs'
import { authorizedRanges, discoverLan, guessPlatform, localNetworks, parseNeighbours, probePort, sweepTargets } from '../bridge/lan-discovery.mjs'
import { makeAudit, makeSessions, redact, vetHost } from '../bridge/device-security.mjs'
import { mergeInventory, makeNetwork, parseComputers } from '../bridge/remote-inventory.mjs'
import { classifySsh, makeRemoteAccess, parseMetrics, runSsh, sshArgs, hostAlias, describeMetrics } from '../bridge/remote-access.mjs'
import { describeInventory, networkServer } from '../bridge/network-tools.mjs'
import { decideTool } from '../bridge/policy.mjs'

const config = () => validateConfig(null).config
const call = async (server, name, args = {}) => {
  const t = server.instance._registeredTools[name]
  assert.ok(t, `tool ${name} exists`)
  return (t.handler ?? t.callback)(args, {})
}
const text = (r) => r.content.map((c) => c.text ?? '').join('\n')

// --- settings ---------------------------------------------------------------

test('settings: defaults, bad values reported, and the rules cannot be switched off', () => {
  assert.deepEqual(validateConfig(null).problems, [])
  assert.equal(validateConfig(null).config.limits.maxConcurrentSessions, 5)

  const { config: c, problems } = validateConfig({
    discovery: { intervalSeconds: 1, networks: ['10.20.0.0/24', '8.8.8.0/24', 'nonsense'] },
    security: { allowPublicInternetScanning: true, verifyHostKeys: false, requireDeviceEnrollment: false },
    limits: { maxConcurrentSessions: 3 },
  })
  assert.equal(c.discovery.intervalSeconds, DEFAULT_CONFIG.discovery.intervalSeconds)
  assert.deepEqual(c.discovery.networks, ['10.20.0.0/24'])
  assert.equal(c.limits.maxConcurrentSessions, 3)
  assert.equal(c.security.allowPublicInternetScanning, false)
  assert.equal(c.security.verifyHostKeys, true)
  assert.equal(c.security.requireDeviceEnrollment, true)
  assert.ok(problems.some((p) => /8\.8\.8\.0\/24 is public/.test(p)))
  assert.ok(problems.some((p) => /nonsense/.test(p)))
  assert.ok(problems.some((p) => /intervalSeconds/.test(p)))
  assert.ok(problems.some((p) => /allowPublicInternetScanning cannot/.test(p)))
})

test('addresses: private, VPN and Tailscale ranges are managed; public ones never', () => {
  for (const ip of ['192.168.1.25', '10.0.0.5', '172.20.1.1', '100.101.102.103', 'fd7a:115c:a1e0::1']) assert.ok(isManagedAddress(ip), ip)
  for (const ip of ['8.8.8.8', '1.1.1.1', '192.0.2.2', '2606:4700::1111', 'not-an-ip']) assert.ok(!isManagedAddress(ip), ip)
  assert.ok(inCidr('192.168.1.200', '192.168.1.0/24'))
  assert.ok(!inCidr('192.168.2.1', '192.168.1.0/24'))
  assert.ok(inCidr('fd7a:115c:a1e0::5', 'fd7a:115c:a1e0::/48'))
  assert.equal(parseCidr('192.168.1.77/24').text, '192.168.1.0/24')
  assert.equal(parseCidr('192.168.1.1/33'), null)
  assert.ok(!addressAllowed('8.8.8.8', config()))
})

// --- LAN discovery ------------------------------------------------------------

test('LAN: own networks skip containers, loopback and public; ranges come from them', () => {
  const nets = localNetworks({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true, cidr: '127.0.0.1/8' }],
    eth0: [{ address: '192.168.1.10', family: 'IPv4', internal: false, cidr: '192.168.1.10/24' }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false, cidr: '172.17.0.1/16' }],
    tailscale0: [{ address: '100.90.1.2', family: 'IPv4', internal: false, cidr: '100.90.1.2/32' }],
    wg0: [{ address: '10.8.0.2', family: 'IPv4', internal: false, cidr: '10.8.0.2/24' }],
    wan: [{ address: '203.0.113.5', family: 'IPv4', internal: false, cidr: '203.0.113.5/24' }],
  })
  assert.deepEqual(nets.map((n) => [n.iface, n.kind, n.cidr]), [
    ['eth0', 'lan', '192.168.1.0/24'],
    ['tailscale0', 'tailscale', '100.90.1.2/32'],
    ['wg0', 'vpn', '10.8.0.0/24'],
  ])
  assert.deepEqual(authorizedRanges(config(), nets).map((r) => r.cidr), ['192.168.1.0/24', '10.8.0.0/24'])
  const c = validateConfig({ discovery: { networks: ['10.20.0.0/24'] } }).config
  assert.deepEqual(authorizedRanges(c, nets).map((r) => r.cidr), ['10.20.0.0/24'])
})

test('LAN: sweeps are capped and skip IPv6', () => {
  const { targets, skipped } = sweepTargets([{ cidr: '192.168.1.0/24' }, { cidr: '10.0.0.0/16' }, { cidr: 'fd00::/64' }], 1024)
  assert.equal(targets.length, 254)
  assert.equal(targets[0], '192.168.1.1')
  assert.equal(targets.at(-1), '192.168.1.254')
  assert.equal(skipped.length, 2)
})

test('LAN: neighbour tables from ip -j and /proc/net/arp', () => {
  const json = JSON.stringify([
    { dst: '192.168.1.25', dev: 'eth0', lladdr: 'AA:BB:CC:00:11:22', state: ['REACHABLE'] },
    { dst: '192.168.1.99', dev: 'eth0', state: ['FAILED'] },
    { dst: '192.168.1.30', dev: 'eth0', lladdr: 'aa:bb:cc:00:11:33', state: ['STALE'] },
  ])
  assert.deepEqual(parseNeighbours(json), [
    { address: '192.168.1.25', mac: 'aa:bb:cc:00:11:22', iface: 'eth0', fresh: true },
    { address: '192.168.1.30', mac: 'aa:bb:cc:00:11:33', iface: 'eth0', fresh: false },
  ])
  const proc = 'IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.1      0x1         0x2         00:11:22:33:44:55     *        eth0\n192.168.1.7      0x1         0x0         00:00:00:00:00:00     *        eth0'
  assert.deepEqual(parseNeighbours(proc), [{ address: '192.168.1.1', mac: '00:11:22:33:44:55', iface: 'eth0', fresh: false }])
})

test('LAN: platform is only guessed from what answers', () => {
  assert.equal(guessPlatform({ banner: 'SSH-2.0-OpenSSH_for_Windows_9.5' }), 'windows')
  assert.equal(guessPlatform({ services: ['rdp'] }), 'windows')
  assert.equal(guessPlatform({ banner: 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13' }), 'linux')
  assert.equal(guessPlatform({ services: ['vnc'] }), null)
})

test('LAN: never probes a public address', async () => {
  const r = await probePort('8.8.8.8', 22)
  assert.equal(r.open, false)
  assert.equal(r.refused, true)
})

test('LAN: discovery uses neighbours and the sweep, inside the authorized ranges only', async () => {
  const nets = [{ iface: 'eth0', address: '192.168.1.10', family: 4, cidr: '192.168.1.0/24', kind: 'lan' }]
  const probed = []
  const open = { '192.168.1.25:3389': true, '192.168.1.25:445': true, '192.168.1.40:22': 'SSH-2.0-OpenSSH_9.6p1 Ubuntu' }
  const probe = async (ip, port) => {
    probed.push(ip)
    const v = open[`${ip}:${port}`]
    return { open: Boolean(v), banner: typeof v === 'string' ? v : undefined }
  }
  const neighbours = async () => [
    { address: '192.168.1.25', mac: 'aa:bb:cc:00:11:22', iface: 'eth0', fresh: true },
    { address: '203.0.113.9', mac: 'aa:aa:aa:aa:aa:aa', iface: 'eth0', fresh: true }, // not in range
  ]
  const rev = async (ip) => (ip === '192.168.1.25' ? ['office-pc.lan'] : [])
  const passive = await discoverLan({ config: config(), nets, neighbours, probe, rev })
  assert.equal(passive.devices.length, 1)
  assert.deepEqual(passive.devices[0].protocols, ['rdp'])
  assert.equal(passive.devices[0].platform, 'windows')
  assert.equal(passive.devices[0].name, 'office-pc')
  assert.ok(!probed.includes('203.0.113.9'))

  const thorough = await discoverLan({ config: config(), nets, neighbours, probe, rev, sweep: true })
  assert.deepEqual(thorough.devices.map((d) => d.addresses[0]).sort(), ['192.168.1.25', '192.168.1.40'])
  assert.equal(thorough.devices.find((d) => d.addresses[0] === '192.168.1.40').platform, 'linux')
  assert.ok(!probed.includes('192.168.1.10'), 'does not probe itself')
})

// --- inventory ----------------------------------------------------------------

const ENROLLED = parseComputers({
  computers: [
    { name: 'OFFICE-PC', host: '192.168.1.25', platform: 'windows', ssh: { user: 'admin', port: 22 }, rdp: {} },
    { name: 'server-01', host: 'server-01.lan', platform: 'linux', ssh: { user: 'ops' } },
  ],
}).computers

test('enrolled computers: bad entries are refused, not half-used', () => {
  const { computers, problems } = parseComputers({
    computers: [
      { name: 'ok-pc', host: '10.0.0.5', platform: 'linux', ssh: { user: 'me' } },
      { name: 'evil', host: '-oProxyCommand=touch /tmp/x', ssh: { user: 'me' } },
      { name: 'evil2', host: '10.0.0.6', ssh: { user: '-oProxyCommand=x' } },
      { name: 'bad name!', host: '10.0.0.7' },
      { name: 'OK-PC', host: '10.0.0.8' },
    ],
  })
  assert.deepEqual(computers.map((c) => c.name), ['ok-pc', 'evil2'])
  assert.equal(computers[1].ssh, null, 'an SSH user starting with - is dropped')
  assert.equal(problems.length, 4)
})

test('inventory: one machine seen four ways is one entry, with the right access', () => {
  const recs = mergeInventory({
    enrolled: ENROLLED,
    tailnet: [
      { name: 'office-pc', host: 'OFFICE-PC', os: 'Windows', online: true, self: false, addresses: ['100.64.0.7'] },
      { name: 'felipes-iphone', host: 'iPhone', os: 'iPhone/iPad', online: true, self: false, addresses: ['100.64.0.8'] },
      { name: 'merv-core', host: 'merv-core', os: 'Linux', online: true, self: true, addresses: ['100.64.0.1'] },
    ],
    lan: [
      { name: 'office-pc', hostname: 'office-pc.lan', addresses: ['192.168.1.25'], mac: 'aa:bb:cc:00:11:22', protocols: ['rdp', 'ssh'], platform: 'windows', reachable: true },
      { name: null, hostname: null, addresses: ['192.168.1.50'], mac: 'aa:bb:cc:00:11:50', protocols: ['vnc'], platform: null, reachable: true },
      { name: null, hostname: null, addresses: ['192.168.1.60'], mac: 'aa:bb:cc:00:11:60', protocols: [], platform: null, reachable: true },
    ],
    apps: [{ id: 'd1', name: 'DESKTOP-HOME', platform: 'win32' }],
  })
  const office = recs.filter((r) => r.name === 'OFFICE-PC')
  assert.equal(office.length, 1)
  assert.deepEqual(office[0].sources.sort(), ['inventory', 'lan', 'tailscale'])
  assert.deepEqual(office[0].addresses.sort(), ['100.64.0.7', '192.168.1.25'])
  assert.equal(office[0].access, 'enrolled')
  assert.equal(office[0].capabilities.terminal, true)
  assert.equal(office[0].capabilities.remoteDesktop, true, 'enrolled with RDP')
  assert.equal(office[0].capabilities.screenshot, true)
  assert.equal(recs.find((r) => r.name === 'server-01').capabilities.remoteDesktop, false, 'SSH only: no desktop promised')
  assert.equal(recs.find((r) => r.name === 'DESKTOP-HOME').access, 'merv-app')
  assert.equal(recs.find((r) => r.addresses.includes('192.168.1.50')).access, 'service')
  assert.equal(recs.find((r) => r.addresses.includes('192.168.1.60')).access, 'discovered')
  assert.equal(recs.find((r) => r.name === 'merv-core').self, true)
  assert.equal(recs.find((r) => r.name === 'server-01').status, 'unknown')
  // Verified only after a real sign-in.
  const v = mergeInventory({ enrolled: ENROLLED, verified: new Map([['pc:office-pc', { platform: 'windows' }]]) })
  assert.equal(v.find((r) => r.name === 'OFFICE-PC').access, 'verified')
})

test('inventory: the list says what MERV can do with each device, grouped', () => {
  const snap = {
    records: mergeInventory({
      enrolled: ENROLLED,
      lan: [{ addresses: ['192.168.1.50'], protocols: ['vnc'], reachable: true }],
      apps: [{ id: 'd1', name: 'DESKTOP-HOME', platform: 'win32' }],
    }),
    problems: [],
  }
  const t = describeInventory(snap, { hereAppId: 'd1' })
  assert.match(t, /MERV can control \(MERV app open\):\n {2}• DESKTOP-HOME \(Windows\).*the one the user is at/)
  assert.match(t, /Managed remotely[^\n]*\n {2}• OFFICE-PC \(Windows\?, 192\.168\.1\.25\) — unknown — enrolled, not yet verified/)
  assert.match(t, /not enrolled \(MERV may not use it\):\n {2}• 192\.168\.1\.50/)
})

// --- security ---------------------------------------------------------------

test('secrets are masked before anything is logged', () => {
  const s = redact('mysql -u root --password hunter2 && curl -H "Authorization: Bearer abc.def" https://bob:pw@x.lan token=xyz ghp_abcdefghijklmnopqrstuvwxyz123456')
  for (const secret of ['hunter2', 'abc.def', 'bob:pw@', 'xyz', 'ghp_abc']) assert.ok(!s.includes(secret), `${secret} in ${s}`)
  assert.match(s, /--password \[redacted\]/)
})

test('audit log: one JSON line per event, redacted', async () => {
  const lines = []
  const audit = makeAudit({ path: '/x/audit.log', write: async (_p, line) => lines.push(line), now: () => new Date('2026-12-07T10:00:00Z') })
  await audit.log('terminal', { device: 'OFFICE-PC', command: 'net user bob P@ss --password=s3cret' })
  const e = JSON.parse(lines[0])
  assert.equal(e.event, 'terminal')
  assert.equal(e.at, '2026-12-07T10:00:00.000Z')
  assert.ok(!e.command.includes('s3cret'))
})

test('sessions: a limit, and an idle timeout that closes them', async () => {
  let t = Date.parse('2026-12-07T10:00:00Z')
  let closed = 0
  const s = makeSessions({ max: 2, idleMs: 60_000, now: () => t, sweepMs: 10 })
  const a = s.create({ deviceId: 'a', device: 'A', protocol: 'ssh', identity: 'x', close: () => closed++ }).session
  s.opened(a.id)
  s.opened(s.create({ deviceId: 'b', device: 'B', protocol: 'ssh', identity: 'x' }).session.id)
  assert.match(s.create({ deviceId: 'c', device: 'C', protocol: 'ssh', identity: 'x' }).error, /limit/)
  t += 61_000
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(s.get(a.id).status, 'closed')
  assert.equal(s.get(a.id).endReason, 'idle timeout')
  assert.equal(closed, 1)
  s.stop()
})

test('targets: public and malformed hosts are refused after DNS', async () => {
  const c = config()
  assert.match((await vetHost('8.8.8.8', c)).error, /not a private/)
  assert.match((await vetHost('-oProxyCommand=x', c)).error, /not a usable/)
  assert.match((await vetHost('evil.example', c, { resolve: async () => [{ address: '192.168.1.5' }, { address: '93.184.216.34' }] })).error, /93\.184\.216\.34/)
  assert.equal((await vetHost('office.lan', c, { resolve: async () => [{ address: '192.168.1.25' }] })).address, '192.168.1.25')
  assert.equal((await vetHost('100.64.0.7', c)).address, '100.64.0.7')
})

// --- SSH ------------------------------------------------------------------------

test('ssh: strict host keys, MERV\'s key only, no passwords, command last', () => {
  const args = sshArgs({ computer: ENROLLED[0], address: '192.168.1.25', keyPath: '/k', knownHosts: '/kh', command: 'whoami' })
  const opts = args.join(' ')
  for (const o of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'UserKnownHostsFile=/kh', `HostKeyAlias=${hostAlias('OFFICE-PC')}`, 'IdentitiesOnly=yes', 'PasswordAuthentication=no', 'ForwardAgent=no']) {
    assert.ok(opts.includes(o), o)
  }
  assert.deepEqual(args.slice(0, 2), ['-F', '/dev/null'])
  assert.deepEqual(args.slice(-3), ['--', '192.168.1.25', 'whoami'])
  assert.equal(args[args.indexOf('-l') + 1], 'admin')
})

test('ssh: failures are named for what they are', () => {
  assert.equal(classifySsh(255, '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@').kind, 'hostkey')
  assert.equal(classifySsh(255, 'admin@1.2.3.4: Permission denied (publickey).').kind, 'auth')
  assert.equal(classifySsh(255, 'ssh: connect to host x port 22: Connection refused').kind, 'unavailable')
  assert.equal(classifySsh(255, 'ssh: connect to host x port 22: Connection timed out').kind, 'unreachable')
  assert.equal(classifySsh(1, 'ls: cannot access'), null, 'a command failing is not an SSH failure')
  assert.equal(classifySsh(0, '', true).kind, 'timeout')
})

test('ssh: runSsh caps output and stops slow commands', async () => {
  const big = await runSsh(['-e', 'process.stdout.write("x".repeat(200000))'], { bin: process.execPath, maxBytes: 1000 })
  assert.equal(big.stdout.length, 1000)
  assert.equal(big.truncated, true)
  const slow = await runSsh(['-e', 'setTimeout(()=>{}, 10000)'], { bin: process.execPath, timeoutMs: 300 })
  assert.equal(slow.timedOut, true)
})

test('metrics: Linux and Windows output read the same way', () => {
  const lin = parseMetrics('@host server-01\n@os Linux 6.8.0\n@cpus 4\n@load 1.00 0.5 0.2\n@uptime 90061.5\n@mem 8589934592 4294967296\n@disk 100000000000 25000000000')
  assert.equal(lin.cpuPercent, 25)
  assert.equal(lin.memory.usedPercent, 50)
  assert.equal(lin.disk.usedPercent, 75)
  assert.equal(lin.uptimeSeconds, 90062)
  assert.match(describeMetrics(lin), /CPU 25% of 4 cores; memory 50% used .*; disk 75% used .*; up 1 day 1 hour/)
  const win = parseMetrics('@host OFFICE-PC\r\n@os Microsoft Windows 11 Pro 10.0.22631\r\n@cpus 8\r\n@cpu 12\r\n@uptime 3600\r\n@mem 17179869184 8589934592\r\n@disk 500000000000 100000000000\r\n')
  assert.equal(win.cpuPercent, 12)
  assert.equal(win.host, 'OFFICE-PC')
})

function fakeWorld({ run, pinned = ['merv-office-pc ssh-ed25519 AAAA'], key = true } = {}) {
  const c = config()
  const events = []
  // The real audit writer, into memory: what it records is what is tested.
  const audit = makeAudit({ path: '/x/audit.log', write: async (_p, line) => events.push(JSON.parse(line)) })
  const sessions = makeSessions({ max: c.limits.maxConcurrentSessions, audit, sweepMs: 3_600_000 })
  const network = makeNetwork({
    config: { ...c, discovery: { ...c.discovery, lan: false, tailscale: false } },
    loadEnrolled: () => ({ computers: ENROLLED, problems: [] }),
    apps: () => [],
    audit,
  })
  const calls = []
  const access = makeRemoteAccess({
    network,
    sessions,
    audit,
    config: c,
    run: async (args, opts) => {
      calls.push(args)
      return run(args, opts)
    },
    vet: (host, cfg) => vetHost(host, cfg, { resolve: async () => [{ address: '192.168.1.26' }] }),
    keyExists: () => key,
    pinned: () => pinned,
    controlDir: '/tmp/merv-test-cm',
  })
  return { network, access, sessions, events, calls }
}

test('remote access: unenrolled, keyless and unpinned computers are refused before any connection', async () => {
  const w = fakeWorld({ run: async () => assert.fail('must not connect') })
  await w.network.refresh()
  assert.match((await w.access.exec({ id: 'ip:x', name: '192.168.1.50', enrolled: null }, 'whoami')).error, /not enrolled/)
  const nokey = fakeWorld({ run: async () => assert.fail('must not connect'), key: false })
  await nokey.network.refresh()
  assert.match((await nokey.access.exec(nokey.network.find('office-pc'), 'whoami')).error, /no SSH key/)
  const nopin = fakeWorld({ run: async () => assert.fail('must not connect'), pinned: [] })
  await nopin.network.refresh()
  assert.match((await nopin.access.exec(nopin.network.find('office-pc'), 'whoami')).error, /no pinned host key/)
})

test('remote access: a command runs, is audited without secrets, and verifies the computer', async () => {
  const w = fakeWorld({ run: async () => ({ code: 0, stdout: 'office-pc\\admin\r\n', stderr: '', timedOut: false, truncated: false }) })
  await w.network.refresh()
  const r = w.network.find('office-pc')
  assert.equal(r.access, 'enrolled')
  const x = await w.access.exec(r, 'whoami && echo password=hunter2')
  assert.equal(x.code, 0)
  assert.equal(w.network.find('office-pc').access, 'verified')
  await new Promise((r) => setTimeout(r, 20))
  const audited = w.events.find((e) => e.event === 'terminal')
  assert.equal(audited.device, 'OFFICE-PC')
  assert.match(audited.command, /^whoami && echo password=\[redacted\]$/)
  assert.ok(!JSON.stringify(w.events).includes('hunter2'))
  assert.equal(w.calls[0].at(-2), '192.168.1.25')
  w.sessions.stop()
})

test('remote access: a changed host key is refused and the computer is no longer verified', async () => {
  let n = 0
  const w = fakeWorld({
    run: async () =>
      n++ === 0
        ? { code: 0, stdout: 'merv-ok', stderr: '' }
        : { code: 255, stdout: '', stderr: 'Host key verification failed.' },
  })
  await w.network.refresh()
  assert.ok((await w.access.verify(w.network.find('office-pc'))).ok)
  assert.equal(w.network.find('office-pc').access, 'verified')
  const x = await w.access.exec(w.network.find('office-pc'), 'whoami')
  assert.match(x.error, /not the one pinned/)
  await w.network.refresh()
  assert.equal(w.network.find('office-pc').access, 'enrolled')
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(w.events.some((e) => e.event === 'connection-failure' && e.reason === 'hostkey'))
  w.sessions.stop()
})

test('remote access: connect opens a session that commands reuse, disconnect closes it', async () => {
  const w = fakeWorld({ run: async () => ({ code: 0, stdout: '', stderr: '' }) })
  await w.network.refresh()
  const r = w.network.find('server-01')
  const c = await w.access.connect(r)
  assert.ok(c.session)
  assert.ok(w.calls[0].includes('ControlMaster=yes'))
  assert.equal(w.sessions.open().length, 1)
  await w.access.exec(r, 'uptime')
  assert.ok(w.calls.at(-1).includes('ControlMaster=no'))
  await w.access.disconnect(r)
  assert.equal(w.sessions.open().length, 0)
  assert.ok(w.calls.at(-1).includes('-O') && w.calls.at(-1).includes('exit'))
  w.sessions.stop()
})

// --- tools and policy ------------------------------------------------------------

test('tools: no terminal without actions on; the rest answer from the inventory', async () => {
  const w = fakeWorld({ run: async () => ({ code: 0, stdout: '@host server-01\n@os Linux\n@cpus 2\n@load 0.5 0.4 0.3\n@uptime 100\n@mem 1000 500\n@disk 1000 900', stderr: '' }) })
  const ro = networkServer({ network: w.network, access: w.access, sessions: w.sessions })
  assert.equal(ro.instance._registeredTools.remote_terminal, undefined)
  const rw = networkServer({ network: w.network, access: w.access, sessions: w.sessions, allowWrites: true })
  assert.ok(rw.instance._registeredTools.remote_terminal)

  assert.match(text(await call(ro, 'inspect_computer', { computer: 'office-pc' })), /Access: enrolled, not yet verified[\s\S]*over RDP \(remote desktop\)[\s\S]*NO certificate pinned/)
  assert.match(text(await call(ro, 'get_device_metrics', { computer: 'server-01' })), /server-01: Linux; CPU 25% of 2 cores; memory 50% used/)
  const rdp = await call(ro, 'connect_remote_computer', { computer: 'office-pc', protocol: 'rdp' })
  assert.equal(rdp.isError, true)
  assert.match(text(rdp), /Remote desktop is turned off/, 'no desktop manager given')
  assert.equal((await call(ro, 'inspect_computer', { computer: 'nope' })).isError, true)
  w.sessions.stop()
})

test('policy: looking at the network is free, running commands needs actions on', () => {
  assert.equal(decideTool('mcp__merv_network__list_computers', false), true)
  assert.equal(decideTool('mcp__merv_network__discover_network_devices', false), true)
  assert.equal(decideTool('mcp__merv_network__remote_terminal', false), false)
  assert.equal(decideTool('mcp__merv_network__remote_terminal', true), true)
  assert.equal(decideTool('mcp__merv_network__remote_desktop_input', false), false)
  assert.equal(decideTool('mcp__merv_network__remote_desktop_input', true), true)
})

test('arp -a is read on Windows and macOS, and broadcast/multicast entries are not devices', async () => {
  const { parseArpA, readNeighbours } = await import('../bridge/lan-discovery.mjs')
  const win = `Interface: 192.168.1.10 --- 0x7
  Internet Address      Physical Address      Type
  192.168.1.1           a4-2b-b0-11-22-33     dynamic
  192.168.1.23          f0-18-98-aa-bb-cc     dynamic
  192.168.1.255         ff-ff-ff-ff-ff-ff     static
  224.0.0.251           01-00-5e-00-00-fb     static`
  assert.deepEqual(parseArpA(win).map((n) => [n.address, n.mac]), [['192.168.1.1', 'a4:2b:b0:11:22:33'], ['192.168.1.23', 'f0:18:98:aa:bb:cc']])
  const mac = `? (192.168.1.1) at a4:2b:b0:11:22:33 on en0 ifscope [ethernet]
? (192.168.1.40) at 6:5:4:3:2:1 on en0 ifscope [ethernet]
? (192.168.1.99) at (incomplete) on en0 ifscope [ethernet]`
  const m = parseArpA(mac)
  assert.deepEqual(m.map((n) => [n.address, n.mac, n.iface]), [['192.168.1.1', 'a4:2b:b0:11:22:33', 'en0'], ['192.168.1.40', '06:05:04:03:02:01', 'en0']])
  const seen = await readNeighbours({ platform: 'win32', exec: async (bin) => (bin === 'arp' ? win : null) })
  assert.equal(seen.length, 2)
})

test('a device that refuses a connection is still a device, and its kind is guessed from what answers', async () => {
  const { identify, guessKind } = await import('../bridge/lan-discovery.mjs')
  const refusesAll = async () => ({ open: false, alive: true })
  const r = await identify('192.168.1.50', { probe: refusesAll })
  assert.equal(r.alive, true)
  assert.deepEqual(r.services, [])
  const phone = await identify('192.168.1.51', { probe: async (_a, port) => ({ open: port === 62078, alive: true }) })
  assert.equal(phone.kind, 'phone')
  assert.equal(guessKind({ hints: ['ipp'] }), 'printer')
  assert.equal(guessKind({ hints: ['http'], address: '192.168.1.1' }), 'router')
  const silent = await identify('192.168.1.52', { probe: async () => ({ open: false, alive: false }) })
  assert.equal(silent.alive, false)
})

test("a device's own mDNS name is read from its answer", async () => {
  const { readPtrAnswer } = await import('../bridge/lan-discovery.mjs')
  const label = (s) => Buffer.concat([...s.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])])
  const q = label('23.1.168.192.in-addr.arpa')
  const target = label('Alexs-iPhone.local')
  // Header with one answer, no question; the answer name points nowhere special.
  const header = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0])
  const rr = Buffer.concat([q, Buffer.from([0, 12, 0x80, 1, 0, 0, 0, 120, 0, target.length]), target])
  assert.equal(readPtrAnswer(Buffer.concat([header, rr])), 'Alexs-iPhone')
  assert.equal(readPtrAnswer(Buffer.from([1, 2, 3])), null)
})
