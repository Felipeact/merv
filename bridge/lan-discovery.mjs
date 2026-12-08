import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { reverse } from 'node:dns/promises'
import { inCidr, intToV4, isManagedAddress, isManagedRange, parseCidr, v4ToInt } from './network-config.mjs'

/**
 * What is on the networks the Core sits on: the devices the router and this
 * machine have talked to (the neighbour table), and, when asked for a thorough
 * look, every address in the authorized ranges.
 *
 * Looking is a TCP connection to the remote-access ports (SSH, RDP, VNC, and
 * 445 only as a hint that it is Windows), with a short timeout. Nothing is
 * logged into; a port that answers is "a service is there", not "MERV can
 * use it". Only private, VPN and Tailscale addresses are ever probed
 * (network-config.mjs), and a range bigger than maxSweepHosts is refused.
 */

export const SERVICE_PORTS = Object.freeze({ ssh: 22, rdp: 3389, vnc: 5900 })
const HINT_PORTS = Object.freeze({ smb: 445 })

/** Interfaces that belong to containers, not to the network. */
const CONTAINER_IFACE = /^(docker\d*|br-|veth|virbr|lxc|cni|flannel|cali|kube)/

/**
 * The Core's own networks, from its interfaces.
 * @returns {{ iface: string, address: string, family: 4|6, cidr: string, kind: 'lan'|'tailscale'|'vpn' }[]}
 */
export function localNetworks(ifaces = networkInterfaces()) {
  const out = []
  for (const [name, addrs] of Object.entries(ifaces ?? {})) {
    if (CONTAINER_IFACE.test(name)) continue
    for (const a of addrs ?? []) {
      if (a.internal) continue
      const family = a.family === 'IPv6' || a.family === 6 ? 6 : 4
      if (family === 6 && /^fe80/i.test(a.address)) continue // link-local: not a network to manage
      const c = parseCidr(a.cidr ?? `${a.address}/${family === 4 ? 24 : 64}`)
      if (!c || !isManagedRange(c)) continue
      const kind = /^(tailscale|utun)/.test(name) || inCidr(a.address, '100.64.0.0/10')
        ? 'tailscale'
        : /^(wg|tun|tap|ppp|ipsec|zt|nordlynx|proton|vpn)/i.test(name)
          ? 'vpn'
          : 'lan'
      out.push({ iface: name, address: a.address, family, cidr: c.text, kind })
    }
  }
  return out
}

/**
 * The ranges discovery may look at: the configured ones if any, else the
 * Core's own LAN and VPN subnets. Tailscale has its own, better, source.
 */
export function authorizedRanges(config, nets = localNetworks()) {
  const configured = config?.discovery?.networks ?? []
  if (configured.length) return configured.map((text) => ({ cidr: text, kind: 'configured' }))
  return nets
    .filter((n) => n.kind !== 'tailscale' && (n.kind === 'lan' || config?.remoteAccess?.vpn !== false))
    .map((n) => ({ cidr: n.cidr, kind: n.kind, iface: n.iface }))
}

/** Every host address in IPv4 ranges, up to `max`; IPv6 ranges are too big to sweep. */
export function sweepTargets(ranges, max = 1024) {
  const out = []
  const skipped = []
  for (const r of ranges) {
    const c = parseCidr(r.cidr ?? r)
    if (!c || c.family !== 4) {
      skipped.push(`${r.cidr ?? r} (IPv6 ranges are not swept)`)
      continue
    }
    const size = 2 ** (32 - c.bits)
    const hosts = c.bits >= 31 ? size : size - 2
    if (out.length + hosts > max) {
      skipped.push(`${c.text} (${hosts} addresses, more than the ${max} limit)`)
      continue
    }
    const first = c.bits >= 31 ? c.base : c.base + 1
    for (let i = 0; i < hosts; i++) out.push(intToV4(first + i))
  }
  return { targets: out, skipped }
}

// ---------------------------------------------------------------------------
// The neighbour (ARP / NDP) table.

const run = (bin, args, ms = 4000) =>
  new Promise((resolve) => execFile(bin, args, { encoding: 'utf8', timeout: ms, maxBuffer: 4 << 20 }, (err, out) => resolve(err ? null : out)))

/** `ip -j neigh` output, or /proc/net/arp text, into entries. */
export function parseNeighbours(text) {
  const s = String(text ?? '').trim()
  if (!s) return []
  if (s.startsWith('[')) {
    try {
      return JSON.parse(s)
        .filter((n) => n?.dst && !['FAILED', 'INCOMPLETE'].some((x) => (n.state ?? []).includes(x)))
        .map((n) => ({
          address: n.dst,
          mac: n.lladdr ? String(n.lladdr).toLowerCase() : null,
          iface: n.dev ?? null,
          fresh: (n.state ?? []).some((x) => ['REACHABLE', 'DELAY', 'PROBE', 'PERMANENT'].includes(x)),
        }))
    } catch {
      return []
    }
  }
  // /proc/net/arp: IP address, HW type, Flags, HW address, Mask, Device.
  return s
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 6 && p[2] !== '0x0' && p[3] !== '00:00:00:00:00:00')
    .map((p) => ({ address: p[0], mac: p[3].toLowerCase(), iface: p[5], fresh: false }))
}

export async function readNeighbours({ exec = run, read = (p) => readFile(p, 'utf8') } = {}) {
  const json = await exec('ip', ['-j', 'neigh', 'show'])
  if (json) return parseNeighbours(json)
  try {
    return parseNeighbours(await read('/proc/net/arp'))
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// Probing.

/**
 * Is a TCP port open? Reads a first line when the service speaks first (SSH
 * says "SSH-2.0-OpenSSH_for_Windows_9.5", VNC "RFB 003.008"), which says
 * more about what is there than the port alone.
 */
export function probePort(address, port, { timeoutMs = 600, wantBanner = false } = {}) {
  if (!isManagedAddress(address)) return Promise.resolve({ open: false, refused: true })
  return new Promise((resolve) => {
    const sock = new Socket()
    let done = false
    let banner = ''
    const finish = (open) => {
      if (done) return
      done = true
      sock.destroy()
      resolve({ open, banner: banner.split(/\r?\n/)[0].slice(0, 120) || undefined })
    }
    sock.setTimeout(timeoutMs)
    sock.once('timeout', () => finish(Boolean(banner) || sock.connecting === false))
    sock.once('error', () => finish(false))
    sock.once('connect', () => {
      if (!wantBanner) return finish(true)
      sock.setTimeout(Math.max(300, timeoutMs))
    })
    sock.on('data', (d) => {
      banner += d.toString('latin1')
      if (banner.includes('\n') || banner.length > 200) finish(true)
    })
    sock.connect(port, address)
  })
}

/** Best guess at the OS from what answered. Only verified by logging in. */
export function guessPlatform({ services = [], hints = [], banner = '' }) {
  if (/windows/i.test(banner)) return 'windows'
  if (/ubuntu|debian|raspbian|fedora|centos|alpine/i.test(banner)) return 'linux'
  if (services.includes('rdp') || hints.includes('smb')) return 'windows'
  if (/OpenSSH/i.test(banner)) return 'linux'
  return null
}

/** Which remote-access services answer on one address. */
export async function identify(address, { probe = probePort, timeoutMs = 600, ports = SERVICE_PORTS } = {}) {
  const services = []
  const hints = []
  let banner = ''
  await Promise.all([
    ...Object.entries(ports).map(async ([name, port]) => {
      const r = await probe(address, port, { timeoutMs, wantBanner: name === 'ssh' })
      if (r.open) {
        services.push(name)
        if (name === 'ssh' && r.banner) banner = r.banner
      }
    }),
    ...Object.entries(HINT_PORTS).map(async ([name, port]) => {
      const r = await probe(address, port, { timeoutMs })
      if (r.open) hints.push(name)
    }),
  ])
  services.sort()
  return { services, hints, banner: banner || undefined, platformGuess: guessPlatform({ services, hints, banner }) }
}

async function inBatches(items, size, fn) {
  const out = []
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))))
  }
  return out
}

async function nameOf(address, rev = reverse, ms = 800) {
  try {
    const names = await Promise.race([rev(address), new Promise((_, no) => setTimeout(() => no(new Error('slow')), ms))])
    const n = String(names?.[0] ?? '').replace(/\.$/, '')
    return n || null
  } catch {
    return null
  }
}

/**
 * Devices on the LAN and VPN ranges.
 *
 * Passive (the background refresh): the neighbour table, with a quick probe of
 * each entry. Thorough (`sweep`): every address in the authorized ranges too.
 *
 * @returns {Promise<{ devices: object[], ranges: object[], skipped: string[] }>}
 */
export async function discoverLan({
  config,
  sweep = false,
  nets = localNetworks(),
  neighbours = readNeighbours,
  probe = probePort,
  rev = reverse,
  timeoutMs = 600,
  concurrency = 64,
} = {}) {
  const ranges = authorizedRanges(config, nets)
  const inRange = (ip) => ranges.some((r) => inCidr(ip, r.cidr))
  const own = new Set(nets.map((n) => n.address))

  const seen = new Map()
  for (const n of await neighbours()) {
    if (!inRange(n.address) || own.has(n.address)) continue
    seen.set(n.address, { address: n.address, mac: n.mac, iface: n.iface, fresh: n.fresh, via: 'neighbours' })
  }

  let skipped = []
  if (sweep && config?.discovery?.sweep !== false) {
    const r = sweepTargets(ranges, config?.discovery?.maxSweepHosts ?? 1024)
    skipped = r.skipped
    for (const ip of r.targets) {
      if (!own.has(ip) && !seen.has(ip)) seen.set(ip, { address: ip, mac: null, iface: null, fresh: false, via: 'sweep' })
    }
  }

  const found = await inBatches([...seen.values()], concurrency, async (n) => {
    const id = await identify(n.address, { probe, timeoutMs })
    // A swept address that answered nothing is nobody, as far as we can tell.
    if (n.via === 'sweep' && !id.services.length && !id.hints.length) return null
    const hostname = await nameOf(n.address, rev)
    return {
      name: hostname ? hostname.split('.')[0] : null,
      hostname,
      addresses: [n.address],
      mac: n.mac,
      iface: n.iface,
      sources: ['lan'],
      protocols: id.services,
      platform: id.platformGuess,
      platformVerified: false,
      // Answered a probe, or the router saw it moments ago.
      reachable: id.services.length > 0 || id.hints.length > 0 || n.fresh,
      banner: id.banner,
    }
  })
  return { devices: found.filter(Boolean), ranges, skipped }
}

export { v4ToInt }
