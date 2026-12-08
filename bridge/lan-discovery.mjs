import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'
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
/**
 * Ports that only say what kind of device is there, so a phone, a printer or
 * a TV shows up as one rather than being dropped for having no remote-access
 * service. Connected to and closed, like the others; nothing is sent.
 */
const HINT_PORTS = Object.freeze({
  smb: 445,
  http: 80,
  https: 443,
  ipp: 631, // printers
  jetdirect: 9100, // printers
  iphone: 62078, // iPhones and iPads (Apple's sync service)
  cast: 8009, // Chromecast, Google/Nest speakers, Android TVs
  airplay: 7000, // Apple TV, AirPlay speakers, Macs
  sonos: 1400,
})

/** What kind of device, from which hint ports answered. A guess, said as one. */
export function guessKind({ services = [], hints = [], address = '' }) {
  if (hints.includes('iphone')) return 'phone'
  if (hints.includes('ipp') || hints.includes('jetdirect')) return 'printer'
  if (hints.includes('sonos')) return 'speaker'
  if (hints.includes('cast') || hints.includes('airplay')) return 'tv or speaker'
  if (services.length || hints.includes('smb')) return 'computer'
  if (/\.1$/.test(address) && (hints.includes('http') || hints.includes('https'))) return 'router'
  return null
}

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
      // Node 18.0-18.3 reported the family as a number.
      const family = /** @type {4|6} */ (a.family === 'IPv6' || /** @type {unknown} */ (a.family) === 6 ? 6 : 4)
      if (family === 6 && /^fe80/i.test(a.address)) continue // link-local: not a network to manage
      const c = parseCidr(a.cidr ?? `${a.address}/${family === 4 ? 24 : 64}`)
      if (!c || !isManagedRange(c)) continue
      /** @type {'lan'|'tailscale'|'vpn'} */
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
    const first = c.bits >= 31 ? Number(c.base) : Number(c.base) + 1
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

/**
 * `arp -a` on Windows ("  192.168.1.20   aa-bb-cc-dd-ee-ff   dynamic") and
 * macOS ("? (192.168.1.20) at aa:bb:cc:dd:ee:ff on en0 ifscope [ethernet]").
 * Without this a MERV running on either had an empty neighbour list, so a
 * quick look found nothing at all.
 */
export function parseArpA(text) {
  const out = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /(\d{1,3}(?:\.\d{1,3}){3})\)?\s+(?:at\s+)?([0-9a-f]{1,2}(?:[-:][0-9a-f]{1,2}){5})\b(?:.*?\bon\s+(\S+))?/i.exec(line)
    if (!m) continue
    const mac = m[2].toLowerCase().replace(/-/g, ':').replace(/\b([0-9a-f])\b/g, '0$1')
    if (mac === 'ff:ff:ff:ff:ff:ff' || mac === '00:00:00:00:00:00' || /^01:00:5e/.test(mac)) continue
    out.push({ address: m[1], mac, iface: m[3] ?? null, fresh: false })
  }
  return out
}

export async function readNeighbours({ exec = run, read = (p) => readFile(p, 'utf8'), platform = process.platform } = {}) {
  if (platform === 'win32' || platform === 'darwin') return parseArpA(await exec('arp', ['-a']))
  const json = await exec('ip', ['-j', 'neigh', 'show'])
  if (json) return parseNeighbours(json)
  try {
    return parseNeighbours(await read('/proc/net/arp'))
  } catch {
    return []
  }
}

/**
 * The name a device gives itself over multicast DNS ("Alexs-iPhone.local"),
 * asked of that device alone: a reverse lookup sent straight to its port
 * 5353. Phones, Macs, printers and most Linux machines answer; routers
 * often know none of these names, so reverse DNS alone left them as bare
 * addresses.
 */
export function mdnsName(address, { timeoutMs = 700 } = {}) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address) || !isManagedAddress(address)) return Promise.resolve(null)
  return new Promise((resolve) => {
    let sock
    const done = (name) => {
      clearTimeout(timer)
      try {
        sock?.close()
      } catch {}
      resolve(name)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    try {
      sock = createSocket('udp4')
      sock.on('error', () => done(null))
      sock.on('message', (msg) => done(readPtrAnswer(msg)))
      const q = `${address.split('.').reverse().join('.')}.in-addr.arpa`
      const labels = Buffer.concat([...q.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])])
      // Header: id 0, flags 0, one question. Then the name, type PTR (12),
      // class IN with the "answer me directly" bit.
      const packet = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), labels, Buffer.from([0, 12, 0x80, 1])])
      sock.send(packet, 5353, address, (err) => err && done(null))
    } catch {
      done(null)
    }
  })
}

/** The first PTR answer's name in a DNS reply, or null. Exported for tests. */
export function readPtrAnswer(msg) {
  try {
    const name = (at, depth = 0) => {
      const parts = []
      let i = at
      while (depth < 10) {
        const len = msg[i]
        if (len === undefined) return null
        if (len === 0) return { text: parts.join('.'), end: i + 1 }
        if ((len & 0xc0) === 0xc0) {
          const rest = name(((len & 0x3f) << 8) | msg[i + 1], depth + 1)
          if (!rest) return null
          if (rest.text) parts.push(rest.text)
          return { text: parts.join('.'), end: i + 2 }
        }
        parts.push(msg.subarray(i + 1, i + 1 + len).toString('utf8'))
        i += len + 1
      }
      return null
    }
    const qd = msg.readUInt16BE(4)
    const an = msg.readUInt16BE(6)
    let i = 12
    for (let q = 0; q < qd; q++) {
      const n = name(i)
      if (!n) return null
      i = n.end + 4
    }
    for (let a = 0; a < an; a++) {
      const n = name(i)
      if (!n) return null
      const type = msg.readUInt16BE(n.end)
      const rdlen = msg.readUInt16BE(n.end + 8)
      const rdata = n.end + 10
      if (type === 12) {
        const target = name(rdata)
        const text = target?.text?.replace(/\.local\.?$/i, '').replace(/[^\w .'’-]/g, '').slice(0, 63)
        return text || null
      }
      i = rdata + rdlen
    }
  } catch {}
  return null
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
    let alive = false
    let banner = ''
    const finish = (open) => {
      if (done) return
      done = true
      sock.destroy()
      resolve({ open, alive: open || alive, banner: banner.split(/\r?\n/)[0].slice(0, 120) || undefined })
    }
    sock.setTimeout(timeoutMs)
    sock.once('timeout', () => finish(Boolean(banner) || sock.connecting === false))
    sock.once('error', (/** @type {NodeJS.ErrnoException} */ err) => {
      // Refused means something is at the address and said no: the device
      // is there, the port is not.
      if (err?.code === 'ECONNREFUSED') alive = true
      finish(false)
    })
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
  let alive = false
  await Promise.all([
    ...Object.entries(ports).map(async ([name, port]) => {
      const r = await probe(address, port, { timeoutMs, wantBanner: name === 'ssh' })
      if (r.alive) alive = true
      if (r.open) {
        services.push(name)
        if (name === 'ssh' && r.banner) banner = r.banner
      }
    }),
    ...Object.entries(HINT_PORTS).map(async ([name, port]) => {
      const r = await probe(address, port, { timeoutMs })
      if (r.alive) alive = true
      if (r.open) hints.push(name)
    }),
  ])
  services.sort()
  hints.sort()
  return {
    services,
    hints,
    alive: alive || services.length > 0 || hints.length > 0,
    banner: banner || undefined,
    platformGuess: guessPlatform({ services, hints, banner }),
    kind: guessKind({ services, hints, address }),
  }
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
 * @param {any} [opts]
 * @returns {Promise<{ devices: object[], ranges: object[], skipped: string[] }>}
 */
export async function discoverLan({
  config,
  sweep = false,
  nets = localNetworks(),
  neighbours = readNeighbours,
  probe = probePort,
  rev = reverse,
  mdns = mdnsName,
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
    if (n.via === 'sweep' && !id.alive) return null
    const [hostname, own] = await Promise.all([nameOf(n.address, rev), mdns(n.address).catch(() => null)])
    return {
      name: own || (hostname ? hostname.split('.')[0] : null),
      hostname,
      addresses: [n.address],
      mac: n.mac,
      iface: n.iface,
      sources: ['lan'],
      protocols: id.services,
      platform: id.platformGuess,
      platformVerified: false,
      // Answered a probe, or the router saw it moments ago.
      reachable: id.alive || n.fresh,
      banner: id.banner,
      kind: id.kind,
    }
  })
  return { devices: found.filter(Boolean), ranges, skipped }
}

export { v4ToInt }
