import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { discoverLan, identify, probePort } from './lan-discovery.mjs'
import { PATHS, fileProblem } from './device-security.mjs'
import { sameMachine } from './tailnet.mjs'

/**
 * One list of the user's devices, from four places:
 *
 *   - the LAN and VPN ranges (lan-discovery.mjs),
 *   - Tailscale (tailnet.mjs),
 *   - the computers the administrator enrolled for remote management
 *     (/etc/merv/computers.json, written by `merv-core enroll`),
 *   - the MERV desktop apps that are connected (devices.mjs).
 *
 * The same machine seen by several of them is one entry. Each entry says how
 * far MERV can go with it, and these are kept apart on purpose:
 *
 *   discovered  seen on a network, nothing more
 *   service     a remote-access service answers (SSH, RDP, VNC), but the
 *               computer is not enrolled: MERV may not use it
 *   enrolled    the administrator enrolled it; access not yet proven
 *   verified    MERV logged in with its own key, host key matching
 *   merv-app    the MERV desktop app is open on it (apps, screenshots, …)
 */

export const ACCESS_LABEL = Object.freeze({
  'merv-app': 'MERV app open',
  verified: 'enrolled, access verified',
  enrolled: 'enrolled, not yet verified',
  service: 'remote service found, not enrolled',
  discovered: 'seen on the network only',
})

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$|^[0-9a-fA-F:]+$/
const PLATFORMS = new Set(['windows', 'linux', 'mac'])

/** Machine names compare like Tailscale and Windows do: case and punctuation aside. */
export const normName = (x) =>
  String(x ?? '')
    .toLowerCase()
    .split('.')[0]
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

const port = (v, fallback) => (Number.isInteger(v) && v > 0 && v < 65536 ? v : fallback)

/**
 * The enrolled computers, checked. A bad entry is left out with a reason
 * rather than half-used.
 * @returns {{ computers: object[], problems: string[] }}
 */
export function parseComputers(raw) {
  const problems = []
  const computers = []
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.computers) ? raw.computers : []
  const names = new Set()
  for (const c of list) {
    const name = String(c?.name ?? '')
    if (!NAME_RE.test(name)) {
      problems.push(`An entry has an unusable name ("${name}").`)
      continue
    }
    if (names.has(normName(name))) {
      problems.push(`${name} is enrolled twice; the first one is used.`)
      continue
    }
    const host = String(c?.host ?? '')
    if (!HOST_RE.test(host) || host.startsWith('-')) {
      problems.push(`${name}: "${host}" is not a usable host.`)
      continue
    }
    const platform = PLATFORMS.has(c?.platform) ? c.platform : null
    const entry = {
      name,
      host,
      platform,
      network: typeof c?.network === 'string' ? c.network.slice(0, 40) : null,
      enrolledAt: typeof c?.enrolledAt === 'string' ? c.enrolledAt : null,
      enrolledBy: typeof c?.enrolledBy === 'string' ? c.enrolledBy.slice(0, 60) : null,
      ssh: null,
      rdp: null,
      vnc: null,
      allowCommands: c?.allowCommands !== false,
    }
    if (c?.ssh) {
      const user = String(c.ssh.user ?? '')
      if (!/^[A-Za-z0-9._\\-]{1,64}$/.test(user) || user.startsWith('-')) {
        problems.push(`${name}: the SSH user "${user}" is not usable.`)
      } else {
        entry.ssh = { user, port: port(c.ssh.port, 22) }
      }
    }
    const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
    if (c?.rdp) {
      entry.rdp = {
        port: port(c.rdp.port, 3389),
        user: str(c.rdp.user, 104),
        domain: str(c.rdp.domain, 64),
        // SHA-256 of its TLS certificate, pinned at enrollment.
        certificate: /^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(c.rdp.certificate ?? '') ? c.rdp.certificate.toUpperCase() : null,
      }
    }
    if (c?.vnc) entry.vnc = { port: port(c.vnc.port, 5900), user: str(c.vnc.user, 64) }
    names.add(normName(name))
    computers.push(entry)
  }
  return { computers, problems }
}

export function loadComputers({ path = PATHS.computers, read = (p) => readFileSync(p, 'utf8'), checkFile = fileProblem } = {}) {
  // An inventory the service could have written itself grants nothing.
  const loose = checkFile(path, 'admin')
  if (loose) return { computers: [], problems: [`No computer is treated as enrolled: ${loose} Fix it with merv-core doctor --fix.`], path }
  try {
    return { ...parseComputers(JSON.parse(read(path))), path }
  } catch (err) {
    if (err?.code === 'ENOENT') return { computers: [], problems: [], path }
    return { computers: [], problems: [`Could not read ${path}: ${err?.message ?? err}`], path }
  }
}

const PLATFORM_FROM_OS = { Windows: 'windows', Mac: 'mac', Linux: 'linux', 'iPhone/iPad': 'ios', Android: 'android' }
const PLATFORM_FROM_NODE = { win32: 'windows', darwin: 'mac', linux: 'linux' }

/**
 * Merge every source into one list. Pure, for tests.
 *
 * @param {{ lan?: object[], tailnet?: object[] | null, enrolled?: object[], apps?: object[],
 *   verified?: Map<string, object>, now?: string }} sources
 */
export function mergeInventory({ lan = [], tailnet = [], enrolled = [], apps = [], verified = new Map(), now = new Date().toISOString() } = {}) {
  /** @type {object[]} */
  const records = []
  const byAddr = new Map()
  const byName = new Map()
  const byMac = new Map()

  const index = (r) => {
    for (const a of r.addresses) byAddr.set(a, r)
    for (const n of [r.name, r.hostname, ...(r.aliases ?? [])]) if (n) byName.set(normName(n), r)
    if (r.mac) byMac.set(r.mac, r)
  }
  const find = ({ addresses = [], names = [], mac = null }) =>
    (mac && byMac.get(mac)) ??
    addresses.map((a) => byAddr.get(a)).find(Boolean) ??
    names.map((n) => n && byName.get(normName(n))).find(Boolean) ??
    null
  const blank = (id, name) => ({
    id,
    name,
    hostname: null,
    aliases: [],
    addresses: [],
    mac: null,
    platform: null,
    platformVerified: false,
    sources: [],
    networks: [],
    protocols: [],
    status: 'unknown',
    lastSeen: null,
    enrolled: null,
    mervApp: null,
    self: false,
    tailscale: null,
    kind: null,
  })
  const add = (r, src) => {
    if (!r.sources.includes(src)) r.sources.push(src)
  }
  const addAll = (list, items) => {
    for (const x of items) if (x && !list.includes(x)) list.push(x)
  }

  // Enrolled first: their names are the ones the administrator chose.
  for (const c of enrolled) {
    const r = blank(`pc:${normName(c.name)}`, c.name)
    if (isIP(c.host)) r.addresses.push(c.host)
    else r.hostname = c.host
    r.aliases.push(c.host)
    r.platform = c.platform
    r.enrolled = c
    add(r, 'inventory')
    if (c.network) addAll(r.networks, [c.network])
    addAll(r.protocols, [c.ssh && 'ssh', c.rdp && 'rdp', c.vnc && 'vnc'])
    records.push(r)
    index(r)
  }

  for (const t of tailnet ?? []) {
    let r = find({ addresses: t.addresses, names: [t.name, t.host] })
    if (!r) {
      r = blank(`ts:${normName(t.name)}`, t.name)
      records.push(r)
    }
    r.tailscale = { name: t.name, online: t.online, os: t.os, lastSeen: t.lastSeen }
    r.self ||= Boolean(t.self)
    addAll(r.addresses, t.addresses)
    addAll(r.aliases, [t.name, t.host])
    if (!r.platform) r.platform = PLATFORM_FROM_OS[t.os] ?? null
    add(r, 'tailscale')
    addAll(r.networks, ['tailscale'])
    if (t.online) {
      r.status = 'online'
      r.lastSeen = now
    } else {
      if (r.status === 'unknown') r.status = 'offline'
      if (t.lastSeen && !r.lastSeen) r.lastSeen = t.lastSeen
    }
    index(r)
  }

  for (const d of lan) {
    let r = find({ addresses: d.addresses, names: [d.name, d.hostname], mac: d.mac })
    if (!r) {
      r = blank(d.mac ? `mac:${d.mac}` : `ip:${d.addresses[0]}`, d.name ?? d.addresses[0])
      records.push(r)
    }
    addAll(r.addresses, d.addresses)
    if (d.hostname && !r.hostname) r.hostname = d.hostname
    if (d.mac && !r.mac) r.mac = d.mac
    if (!r.platform && d.platform) r.platform = d.platform
    addAll(r.protocols, d.protocols)
    add(r, 'lan')
    addAll(r.networks, ['lan'])
    if (d.reachable) {
      r.status = 'online'
      r.lastSeen = now
    }
    if (d.banner) r.banner = d.banner
    if (d.kind && !r.kind) r.kind = d.kind
    // A name the device gave itself beats a bare address.
    if (d.name && /^[\d.:]+$/.test(r.name ?? '')) r.name = d.name
    index(r)
  }

  for (const app of apps) {
    let r = records.find((x) => [x.name, x.hostname, ...x.aliases].some((n) => n && sameMachine({ name: n, host: n }, app.name)))
    if (!r) {
      r = blank(`app:${normName(app.name)}`, app.name)
      records.push(r)
    }
    r.mervApp = { id: app.id, name: app.name, platform: app.platform }
    r.platform = PLATFORM_FROM_NODE[app.platform] ?? r.platform
    r.platformVerified = true
    r.status = 'online'
    r.lastSeen = now
    add(r, 'merv-app')
    index(r)
  }

  for (const r of records) {
    const v = verified.get(r.id)
    if (v && r.enrolled) {
      r.platformVerified = true
      if (v.platform) r.platform = v.platform
      // A sign-in is the best proof of life there is.
      if (!r.lastSeen || Date.parse(v.at) > Date.parse(r.lastSeen)) r.lastSeen = v.at
      if (r.status !== 'online' && Date.parse(now) - Date.parse(v.at) < 10 * 60_000) r.status = 'online'
    }
    r.access = r.mervApp ? 'merv-app' : r.enrolled && v ? 'verified' : r.enrolled ? 'enrolled' : r.protocols.length ? 'service' : 'discovered'
    r.capabilities = capabilities(r, Boolean(v))
    r.protocols.sort()
  }

  const rank = { 'merv-app': 0, verified: 1, enrolled: 2, service: 3, discovered: 4 }
  return records.sort(
    (a, b) =>
      rank[a.access] - rank[b.access] ||
      Number(b.status === 'online') - Number(a.status === 'online') ||
      String(a.name).localeCompare(String(b.name)),
  )
}

/** What MERV can actually do with a device, and nothing it can't. */
export function capabilities(r, verified = false) {
  const e = r.enrolled
  const terminal = Boolean(e?.ssh && e.allowCommands)
  return {
    terminal,
    terminalVerified: terminal && verified,
    metrics: Boolean(e?.ssh),
    // Through guacd on the Core: the screen, and (with actions on) mouse and keyboard.
    remoteDesktop: Boolean(e?.rdp || e?.vnc),
    screenshot: Boolean(r.mervApp || e?.rdp || e?.vnc),
    inputControl: Boolean(e?.rdp || e?.vnc),
    apps: Boolean(r.mervApp),
  }
}

/**
 * The live inventory: refreshed in the background (passively) and on demand
 * (thoroughly), remembered between calls.
 * @param {any} opts
 */
export function makeNetwork({
  config,
  readTailnet = async () => null,
  apps = () => [],
  loadEnrolled = () => loadComputers(),
  lan = discoverLan,
  audit = null,
  now = () => new Date().toISOString(),
} = {}) {
  let last = { records: [], at: null, ranges: [], skipped: [], problems: [] }
  /** What the sources said last time, so the list can be re-merged cheaply. */
  let raw = { lan: [], tailnet: [], enrolled: [] }
  let running = null
  /** Device id → what a successful login told us. */
  const verified = new Map()
  let timer = null

  function merge() {
    const records = mergeInventory({ ...raw, apps: apps(), verified, now: now() })
    // Keep a last-seen time for devices that dropped out of this round.
    for (const r of records) {
      const before = last.records.find((x) => x.id === r.id)
      if (!r.lastSeen && before?.lastSeen) r.lastSeen = before.lastSeen
    }
    return records
  }

  async function refresh({ sweep = false } = {}) {
    if (running && !sweep) return running
    running = (async () => {
      const problems = []
      const enrolled = config.discovery.remoteInventory ? loadEnrolled() : { computers: [], problems: [] }
      problems.push(...enrolled.problems)
      const [lanResult, tailnet] = await Promise.all([
        config.discovery.lan ? lan({ config, sweep }).catch((err) => (problems.push(`LAN discovery failed: ${err?.message ?? err}`), null)) : null,
        config.discovery.tailscale ? readTailnet().catch(() => null) : null,
      ])
      if (config.discovery.tailscale && !tailnet) problems.push('Tailscale could not be read on the Core.')
      raw = { lan: lanResult?.devices ?? [], tailnet: tailnet ?? [], enrolled: enrolled.computers }
      last = { records: merge(), at: now(), ranges: lanResult?.ranges ?? [], skipped: lanResult?.skipped ?? [], problems }
      if (sweep) audit?.log('discovery', { thorough: true, devices: last.records.length, ranges: last.ranges.map((r) => r.cidr).join(' ') })
      return last
    })().finally(() => {
      running = null
    })
    return running
  }

  return {
    config,
    refresh,
    /** The inventory, refreshed if older than the interval. */
    async current({ maxAgeMs = config.discovery.intervalSeconds * 1000 } = {}) {
      if (!last.at || Date.now() - Date.parse(last.at) > maxAgeMs) await refresh()
      // The MERV apps come and go faster than the interval.
      else last = { ...last, records: merge() }
      return last
    },
    snapshot: () => last,
    /** A device by what the user called it: name, host, address. */
    find(wanted) {
      const w = String(wanted ?? '').trim().toLowerCase()
      if (!w) return null
      const list = last.records
      return (
        list.find((r) => r.name?.toLowerCase() === w) ??
        list.find((r) => [r.name, r.hostname, ...r.aliases].some((n) => n && normName(n) === normName(w))) ??
        list.find((r) => r.addresses.includes(w)) ??
        list.find((r) => r.name?.toLowerCase().includes(w)) ??
        null
      )
    },
    markVerified(id, info = {}) {
      verified.set(id, { at: now(), ...info })
      const r = last.records.find((x) => x.id === id)
      if (r && r.enrolled) {
        r.access = r.mervApp ? 'merv-app' : 'verified'
        r.platformVerified = true
        if (info.platform) r.platform = info.platform
        r.status = 'online'
        r.lastSeen = now()
        r.capabilities = capabilities(r, true)
      }
    },
    forgetVerified(id) {
      verified.delete(id)
    },
    start() {
      if (timer) return
      refresh().catch(() => {})
      timer = setInterval(() => refresh().catch(() => {}), config.discovery.intervalSeconds * 1000)
      timer.unref?.()
    },
    stop() {
      clearInterval(timer)
      timer = null
    },
    /** Probe one device's services right now. */
    async probe(record, { timeoutMs = 1500 } = {}) {
      const results = []
      // The enrolled ports where they differ from the usual ones.
      const e = record.enrolled
      const ports = { ssh: e?.ssh?.port ?? 22, rdp: e?.rdp?.port ?? 3389, vnc: e?.vnc?.port ?? 5900 }
      for (const a of record.addresses) {
        results.push({ address: a, ...(await identify(a, { probe: probePort, timeoutMs, ports })) })
      }
      return results
    },
  }
}

