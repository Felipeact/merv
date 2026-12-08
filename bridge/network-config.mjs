import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'

/**
 * Network management settings: /etc/merv/network-management.json on MERV
 * Core (MERV_NETWORK_CONFIG elsewhere). Everything has a default, and a bad
 * value is reported and replaced by its default rather than stopping MERV.
 *
 * What discovery may look at is the point of this file: the Core's own
 * private subnets unless `discovery.networks` names others (a VPN's routed
 * range, a second office). Public addresses are never scanned, whatever the
 * file says.
 */

export const NETWORK_CONFIG_PATH = process.env.MERV_NETWORK_CONFIG?.trim() || '/etc/merv/network-management.json'

export const DEFAULT_CONFIG = Object.freeze({
  discovery: {
    lan: true,
    tailscale: true,
    remoteInventory: true,
    intervalSeconds: 60,
    // Extra authorized ranges, e.g. "10.20.0.0/24" behind a site-to-site VPN.
    // Empty: the Core's own private subnets.
    networks: [],
    // Probe every address in the authorized ranges when asked for a thorough
    // discovery. The background refresh never sweeps.
    sweep: true,
    maxSweepHosts: 1024,
  },
  remoteAccess: {
    ssh: true,
    windowsOpenSSH: true,
    rdp: true,
    vnc: true,
    vpn: true,
  },
  security: {
    requireDeviceEnrollment: true,
    verifyHostKeys: true,
    auditSessions: true,
    allowPublicInternetScanning: false,
    // VNC has no encryption of its own; off the tailnet it would cross the
    // network in the clear, so MERV refuses unless this is turned on.
    allowUnencryptedVnc: false,
    // Who may manage computers from another device, by Tailscale login
    // ("name@example.com", "name@github"). Empty: the Tailscale user this Core
    // is signed in as. "*" is anyone on the tailnet with a Tailscale user.
    // The Core itself (merv-core on its own terminal) is always allowed.
    managers: [],
  },
  limits: {
    maxConcurrentSessions: 5,
    connectionTimeoutSeconds: 10,
    sessionIdleTimeoutMinutes: 15,
    commandTimeoutSeconds: 60,
    // However busy, a session ends after this long; open it again if needed.
    maxSessionMinutes: 480,
    // Sign-in failures (refused key, wrong password, changed identity) to one
    // computer within authLockoutMinutes before MERV stops trying it for that long.
    maxAuthFailures: 5,
    authLockoutMinutes: 15,
    // People watching one remote desktop at once.
    maxViewersPerDesktop: 2,
    // The audit log is rotated at this size, keeping this many old files.
    auditLogMaxMB: 10,
    auditLogFiles: 5,
  },
})

const clone = (v) => JSON.parse(JSON.stringify(v))

/**
 * The settings, checked. Returns the usable config and what was wrong with
 * the file, in words for the log and `merv-core network check`.
 * @returns {{ config: typeof DEFAULT_CONFIG, problems: string[] }}
 */
export function validateConfig(raw) {
  const config = clone(DEFAULT_CONFIG)
  const problems = []
  if (raw == null) return { config, problems }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { config, problems: ['The file is not a JSON object; using the defaults.'] }
  }

  const bool = (section, key) => {
    const v = raw?.[section]?.[key]
    if (v === undefined) return
    if (typeof v === 'boolean') config[section][key] = v
    else problems.push(`${section}.${key} must be true or false.`)
  }
  const num = (section, key, min, max) => {
    const v = raw?.[section]?.[key]
    if (v === undefined) return
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) config[section][key] = Math.round(v)
    else problems.push(`${section}.${key} must be a number from ${min} to ${max}.`)
  }

  for (const section of ['discovery', 'remoteAccess', 'security', 'limits']) {
    const v = raw[section]
    if (v !== undefined && (typeof v !== 'object' || v === null || Array.isArray(v))) {
      problems.push(`${section} must be an object.`)
    }
  }
  for (const k of ['lan', 'tailscale', 'remoteInventory', 'sweep']) bool('discovery', k)
  num('discovery', 'intervalSeconds', 15, 3600)
  num('discovery', 'maxSweepHosts', 1, 4096)
  for (const k of ['ssh', 'windowsOpenSSH', 'rdp', 'vnc', 'vpn']) bool('remoteAccess', k)
  for (const k of ['requireDeviceEnrollment', 'verifyHostKeys', 'auditSessions', 'allowPublicInternetScanning', 'allowUnencryptedVnc']) bool('security', k)
  num('limits', 'maxConcurrentSessions', 1, 50)
  num('limits', 'connectionTimeoutSeconds', 2, 120)
  num('limits', 'sessionIdleTimeoutMinutes', 1, 24 * 60)
  num('limits', 'commandTimeoutSeconds', 5, 3600)
  num('limits', 'maxSessionMinutes', 5, 7 * 24 * 60)
  num('limits', 'maxAuthFailures', 1, 100)
  num('limits', 'authLockoutMinutes', 1, 24 * 60)
  num('limits', 'maxViewersPerDesktop', 1, 10)
  num('limits', 'auditLogMaxMB', 1, 1024)
  num('limits', 'auditLogFiles', 1, 100)

  const managers = raw?.security?.managers
  if (managers !== undefined) {
    if (!Array.isArray(managers)) {
      problems.push('security.managers must be a list of Tailscale logins, like ["name@example.com"].')
    } else {
      for (const m of managers) {
        const v = typeof m === 'string' ? m.trim().toLowerCase() : ''
        if (v === '*' || /^[^\s@]+@[^\s@]+$/.test(v) || /^vpn:[a-z0-9][a-z0-9-]{0,31}$/.test(v)) config.security.managers.push(v)
        else problems.push(`security.managers: "${m}" is not a Tailscale login like name@example.com, a VPN device like vpn:phone, or "*".`)
      }
    }
  }

  const nets = raw?.discovery?.networks
  if (nets !== undefined) {
    if (!Array.isArray(nets)) {
      problems.push('discovery.networks must be a list of ranges like "192.168.1.0/24".')
    } else {
      for (const n of nets) {
        const c = parseCidr(n)
        if (!c) problems.push(`discovery.networks: "${n}" is not a range like 192.168.1.0/24.`)
        else if (!isManagedRange(c)) problems.push(`discovery.networks: ${n} is public; only private, VPN and Tailscale ranges can be used.`)
        else config.discovery.networks.push(c.text)
      }
    }
  }

  // These are the rules, not preferences.
  if (config.security.allowPublicInternetScanning) {
    problems.push('security.allowPublicInternetScanning cannot be turned on: MERV only looks at private networks.')
    config.security.allowPublicInternetScanning = false
  }
  if (!config.security.verifyHostKeys) {
    problems.push('security.verifyHostKeys cannot be turned off: MERV only connects to computers whose identity it checked at enrollment.')
    config.security.verifyHostKeys = true
  }
  if (!config.security.requireDeviceEnrollment) {
    problems.push('security.requireDeviceEnrollment cannot be turned off: discovery never grants control.')
    config.security.requireDeviceEnrollment = true
  }
  return { config, problems }
}

/** Read and check the file. A missing file is the defaults, not a problem. */
export function loadConfig({ path = NETWORK_CONFIG_PATH, read = (p) => readFileSync(p, 'utf8') } = {}) {
  let text
  try {
    text = read(path)
  } catch (err) {
    if (err?.code === 'ENOENT') return { ...validateConfig(null), path, found: false }
    return { ...validateConfig(null), problems: [`Could not read ${path}: ${err?.message ?? err}`], path, found: false }
  }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { ...validateConfig(null), problems: [`${path} is not valid JSON (${err.message}); using the defaults.`], path, found: true }
  }
  return { ...validateConfig(raw), path, found: true }
}

// ---------------------------------------------------------------------------
// Addresses and ranges.

/** IPv4 dotted quad to a number, or null. */
export function v4ToInt(ip) {
  const p = String(ip).split('.')
  if (p.length !== 4) return null
  let n = 0
  for (const s of p) {
    if (!/^\d{1,3}$/.test(s)) return null
    const v = Number(s)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n
}

export const intToV4 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')

function v6ToBig(ip) {
  let s = String(ip).toLowerCase().split('%')[0]
  if (isIP(s) !== 6) return null
  // An embedded IPv4 tail (::ffff:1.2.3.4).
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (tail) {
    const v = v4ToInt(tail[1])
    if (v == null) return null
    s = s.slice(0, -tail[1].length) + ((v >>> 16).toString(16) + ':' + (v & 0xffff).toString(16))
  }
  const [head, rest] = s.split('::')
  const h = head ? head.split(':') : []
  const r = rest !== undefined ? (rest ? rest.split(':') : []) : []
  const fill = s.includes('::') ? 8 - h.length - r.length : 0
  const groups = [...h, ...Array(fill).fill('0'), ...r]
  if (groups.length !== 8) return null
  let big = 0n
  for (const g of groups) big = (big << 16n) + BigInt(parseInt(g || '0', 16))
  return big
}

/**
 * "192.168.1.0/24" → { family: 4, base, bits, text }. A bare address is a
 * single-host range.
 */
export function parseCidr(value) {
  const s = String(value ?? '').trim()
  const [addr, bitsRaw, extra] = s.split('/')
  if (extra !== undefined || !addr) return null
  const family = isIP(addr)
  if (!family) return null
  const max = family === 4 ? 32 : 128
  const bits = bitsRaw === undefined ? max : /^\d{1,3}$/.test(bitsRaw) ? Number(bitsRaw) : NaN
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null
  if (family === 4) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    const base = (v4ToInt(addr) & mask) >>> 0
    return { family, base, bits, text: `${intToV4(base)}/${bits}` }
  }
  const big = v6ToBig(addr)
  const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n)
  const base = big & mask
  return { family, base, bits, text: `${addr}/${bits}` }
}

export function inCidr(ip, cidr) {
  const c = typeof cidr === 'string' ? parseCidr(cidr) : cidr
  if (!c) return false
  if (c.family === 4) {
    const v = v4ToInt(ip)
    if (v == null) return false
    const mask = c.bits === 0 ? 0 : (0xffffffff << (32 - c.bits)) >>> 0
    return ((v & mask) >>> 0) === c.base
  }
  const v = v6ToBig(ip)
  if (v == null) return false
  const mask = c.bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - c.bits)) - 1n)
  return (v & mask) === c.base
}

/**
 * Private, link-local, Tailscale/CGNAT or unique-local: addresses that only
 * mean something inside the user's own networks. Everything MERV may look at
 * or connect to is one of these, or inside a configured range that is.
 */
const MANAGED = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', 'fc00::/7', 'fe80::/10'].map(parseCidr)

export function isManagedAddress(ip) {
  const addr = String(ip ?? '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1')
  if (!isIP(addr)) return false
  return MANAGED.some((c) => c.family === isIP(addr) && inCidr(addr, c))
}

/** A whole range is managed when it sits inside one of the private blocks. */
export function isManagedRange(c) {
  return MANAGED.some((m) => m.family === c.family && m.bits <= c.bits && inCidr(c.family === 4 ? intToV4(c.base) : c.text.split('/')[0], m))
}

/** May MERV connect to this address under these settings? */
export function addressAllowed(ip, config) {
  if (isManagedAddress(ip)) return true
  return (config?.discovery?.networks ?? []).some((n) => inCidr(ip, n))
}
