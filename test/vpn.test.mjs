// MERV Core without Tailscale: its own WireGuard VPN, with Caddy in front.
// The bridge's half (who a VPN device is, and that it manages nothing unless
// named) and merv-core's (the peers file, the WireGuard and Caddy configs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateConfig } from '../bridge/network-config.mjs'
import { makeNetworkGuard, makeVpnPeers, principalOf } from '../bridge/network-auth.mjs'

const settings = (raw = null) => validateConfig(raw).config
const peersOf = (entries) => () => new Map(entries)

// --- the bridge ---------------------------------------------------------------------------

test('principal: a VPN device is named by its address, and never the Core itself', () => {
  const vpnPeers = peersOf([['10.77.0.2', 'phone']])
  assert.deepEqual(principalOf({ headers: { 'merv-vpn-peer': '10.77.0.2', 'x-merv-remote': '1' } }, { vpnPeers }), {
    kind: 'vpn',
    login: 'vpn:phone',
    label: 'vpn:phone',
  })
  const unknown = principalOf({ headers: { 'merv-vpn-peer': '10.77.0.9' } }, { vpnPeers })
  assert.equal(unknown.kind, 'vpn', 'an address nobody was given is still remote, not local')
  assert.equal(unknown.login, null)
  // Caddy removes the Tailscale header; if one got through, the VPN address still decides.
  assert.equal(principalOf({ headers: { 'merv-vpn-peer': '10.77.0.2', 'tailscale-user-login': 'owner@example.com' } }, { vpnPeers }).login, 'vpn:phone')
  assert.equal(principalOf({ headers: { 'merv-vpn-peer': '::ffff:10.77.0.2' } }, { vpnPeers }).login, 'vpn:phone')
})

test('guard: VPN devices manage computers only when security.managers names them', async () => {
  const phone = { kind: 'vpn', login: 'vpn:phone', label: 'vpn:phone' }
  const stranger = { kind: 'vpn', login: null, label: 'an unknown VPN address' }
  // The Tailscale owner is no reason to let a VPN device in.
  let g = makeNetworkGuard({ config: settings(), owner: async () => 'me@example.com' })
  assert.match((await g.authorize(phone)).error, /VPN devices need naming in security\.managers/)
  g = makeNetworkGuard({ config: settings() })
  assert.equal((await g.authorize(phone)).ok, false, 'nobody, by default')
  assert.match((await g.authorize(stranger)).error, /not one merv-core vpn gave out/)
  g = makeNetworkGuard({ config: settings({ security: { managers: ['vpn:phone'] } }) })
  assert.deepEqual(await g.authorize(phone), { ok: true, who: 'vpn:phone', login: 'vpn:phone' })
  assert.match((await g.authorize({ ...phone, login: 'vpn:laptop', label: 'vpn:laptop' })).error, /merv-core vpn add laptop --manager/)
  assert.equal((await g.authorize(stranger)).ok, false, 'not even with a list')
})

test('settings: security.managers takes vpn:NAME', () => {
  const r = validateConfig({ security: { managers: ['vpn:Phone', 'vpn:', 'vpn:bad name', 'me@example.com'] } })
  assert.deepEqual(r.config.security.managers, ['vpn:phone', 'me@example.com'])
  assert.equal(r.problems.length, 2)
})

test('peers file: read when it changes, and ignored if the service could write it', () => {
  const files = { '/p': JSON.stringify({ peers: [{ name: 'phone', address: '10.77.0.2' }, { name: 'Bad Name', address: '10.77.0.3' }, { name: 'pc', address: '192.168.1.5' }] }) }
  let mtime = 1
  let loose = null
  let reads = 0
  const warnings = []
  const peers = makeVpnPeers({
    path: '/p',
    read: (p) => (reads++, files[p]),
    mtime: () => mtime,
    checkFile: () => loose,
    warn: (m) => warnings.push(m),
  })
  assert.deepEqual([...peers()], [['10.77.0.2', 'phone']], 'only well-formed names on the VPN network')
  peers()
  assert.equal(reads, 1, 'not read again while unchanged')
  loose = '/p can be changed by other users (mode 0666); it should be 644, owned by root.'
  mtime = 2
  assert.equal(peers().size, 0)
  assert.match(warnings.at(-1), /No VPN device is recognised/)
  loose = null
  mtime = 3
  files['/p'] = '{not json'
  assert.equal(peers().size, 0)
  assert.match(warnings.at(-1), /Could not read/)
  const gone = makeVpnPeers({ path: '/none', read: () => '', mtime: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }) }, checkFile: () => null })
  assert.equal(gone().size, 0)
})

test('the page server never passes a VPN name on (only Caddy, straight to the bridge, may)', () => {
  const vite = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')
  assert.match(vite, /proxyReq\.removeHeader\('merv-vpn-peer'\)/)
})

// --- merv-core vpn ---------------------------------------------------------------------------

const script = readFileSync(new URL('../core/merv-core', import.meta.url), 'utf8')
const usable = process.platform !== 'win32' && spawnSync('jq', ['--version']).status === 0

/** merv-core's VPN functions, with its files under a temporary folder. */
function core() {
  const dir = mkdtempSync(join(tmpdir(), 'merv-vpn-'))
  for (const d of ['wg', 'merv', 'caddy', 'ca']) mkdirSync(join(dir, d))
  const start = script.indexOf('VPN_IF=merv0')
  const end = script.indexOf(`# ${'-'.repeat(67)} backups`)
  assert.ok(start > 0 && end > start, "merv-core's VPN section")
  const writeRoot = /^write_root\(\) \{[\s\S]*?^\}/m.exec(script)[0]
  const body = [
    'set -euo pipefail',
    `ENV_FILE=${dir}/core.env`,
    'root() { if [ "$1" = chown ]; then return 0; fi; "$@"; }',
    'by_whom() { echo admin; }',
    'lan_addresses() { echo 192.168.1.2; }',
    writeRoot,
    script.slice(start, end),
    '"$@"',
  ]
    .join('\n')
    .replaceAll('/etc/wireguard', join(dir, 'wg'))
    .replaceAll('/etc/merv', join(dir, 'merv'))
    .replaceAll('/etc/caddy', join(dir, 'caddy'))
    .replaceAll('/var/lib/merv/ca', join(dir, 'ca'))
  writeFileSync(join(dir, 'core.env'), '')
  const run = (...args) => spawnSync('bash', ['-c', body, 'merv-core', ...args], { encoding: 'utf8' })
  const ok = (...args) => {
    const r = run(...args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const put = (...args) => writeFileSync(join(dir, 'merv', 'vpn-peers.json'), ok('vpn_peers_put', ...args))
  return { dir, run, ok, put }
}

const KEY_A = 'pI65JiIvFOW/kiGKdZHQNNgR5AghfqTk+ZMtPcsdhFg='
const KEY_B = 'NTxiRscoY6q5iMsEidx+yKNxYhtpqi/MvkDplyEGPXo='

test('merv-core vpn: addresses handed out in turn, and freed on remove', { skip: !usable && 'needs bash and jq' }, () => {
  const { dir, ok, put } = core()
  assert.equal(ok('vpn_next_address').trim(), '10.77.0.2', 'the Core is .1')
  put('phone', '10.77.0.2', KEY_A, 'admin')
  put('pc', '10.77.0.3', KEY_B, 'admin')
  assert.equal(ok('vpn_next_address').trim(), '10.77.0.4')
  put('phone')
  const peers = JSON.parse(readFileSync(join(dir, 'merv', 'vpn-peers.json'), 'utf8')).peers
  assert.deepEqual(peers.map((p) => [p.name, p.address, p.publicKey, p.addedBy]), [['pc', '10.77.0.3', KEY_B, 'admin']])
  assert.equal(ok('vpn_next_address').trim(), '10.77.0.2', 'a removed device frees its address')
})

test('merv-core vpn: the WireGuard config lists each device as one address, and firewalls the rest', { skip: !usable && 'needs bash and jq' }, () => {
  const { dir, ok, put } = core()
  writeFileSync(join(dir, 'merv', 'vpn.env'), 'MERV_VPN_ENDPOINT=home.example.net\nMERV_VPN_PORT=51999\n')
  put('phone', '10.77.0.2', KEY_A, 'admin')
  const conf = ok('vpn_conf', 'SERVERKEY')
  assert.match(conf, /^Address = 10\.77\.0\.1\/24$/m)
  assert.match(conf, /^ListenPort = 51999$/m)
  assert.match(conf, /^PrivateKey = SERVERKEY$/m)
  assert.match(conf, /\[Peer\]\n# phone\nPublicKey = pI65.*\nAllowedIPs = 10\.77\.0\.2\/32/)
  assert.match(conf, /iptables -A merv-vpn -p tcp -m multiport --dports 80,443 -j ACCEPT; .*iptables -A merv-vpn -j DROP/)
  assert.match(conf, /iptables -I FORWARD 1 -i %i -j DROP/, 'nothing passed on to the rest of the network')
  assert.equal(ok('vpn_port').trim(), '51999')
})

test('merv-core vpn: Caddy on the VPN address only, naming the device to the bridge', { skip: !usable && 'needs bash and jq' }, () => {
  const { dir, ok } = core()
  writeFileSync(join(dir, 'core.env'), 'MERV_ALLOW_WRITES=1\nMERV_BRIDGE_PORT=8790\n')
  const site = ok('vpn_caddyfile')
  assert.equal((site.match(/^\tbind 10\.77\.0\.1$/gm) ?? []).length, 2, 'both sites bound to the VPN address')
  assert.match(site, /tls internal/)
  assert.match(site, /reverse_proxy 127\.0\.0\.1:8790 \{[\s\S]*?header_up -Tailscale-User-Login[\s\S]*?header_up Merv-Vpn-Peer \{remote_host\}/)
  assert.match(site, /reverse_proxy 127\.0\.0\.1:4173 \{[\s\S]*?header_up -Merv-Vpn-Peer/)
  const caddy = spawnSync('caddy', ['version'])
  if (caddy.status === 0) {
    writeFileSync(join(dir, 'caddy', 'merv.caddy'), site)
    writeFileSync(join(dir, 'caddy', 'Caddyfile'), `{\n\tauto_https disable_redirects\n\tskip_install_trust\n}\n\nimport ${join(dir, 'caddy', 'merv.caddy')}\n`)
    const v = spawnSync('caddy', ['validate', '--adapter', 'caddyfile', '--config', join(dir, 'caddy', 'Caddyfile')], {
      encoding: 'utf8',
      env: { ...process.env, XDG_DATA_HOME: join(dir, 'xdg'), XDG_CONFIG_HOME: join(dir, 'xdgc') },
    })
    assert.equal(v.status, 0, v.stderr)
  }
})

test('merv-core vpn: --manager names the device in security.managers, and remove takes it out', { skip: !usable && 'needs bash and jq' }, () => {
  const { dir, ok } = core()
  const file = join(dir, 'merv', 'network-management.json')
  writeFileSync(file, JSON.stringify({ discovery: { lan: false }, security: { managers: ['me@example.com'] } }))
  writeFileSync(file, ok('vpn_manager', 'add', 'phone'))
  let s = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(s.security.managers, ['me@example.com', 'vpn:phone'])
  assert.equal(s.discovery.lan, false, 'the rest of the settings kept')
  writeFileSync(file, ok('vpn_manager', 'add', 'phone'))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).security.managers, ['me@example.com', 'vpn:phone'], 'not twice')
  writeFileSync(file, ok('vpn_manager', 'remove', 'phone'))
  s = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(s.security.managers, ['me@example.com'])
  assert.deepEqual(validateConfig(s).problems, [])
})

test('merv-core vpn list: each device, and which may manage computers', { skip: !usable && 'needs bash and jq' }, () => {
  const { dir, ok, put } = core()
  assert.match(ok('vpn_list'), /No devices yet/)
  put('phone', '10.77.0.2', KEY_A, 'admin')
  put('pc', '10.77.0.3', KEY_B, 'admin')
  writeFileSync(join(dir, 'merv', 'network-management.json'), JSON.stringify({ security: { managers: ['vpn:phone'] } }))
  const out = ok('vpn_list')
  assert.match(out, /phone\t10\.77\.0\.2\tnever connected\tmay manage computers/)
  assert.match(out, /pc\t10\.77\.0\.3\tnever connected\n/)
})
