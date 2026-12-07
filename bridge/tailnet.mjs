import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'

/**
 * Every device on the user's Tailscale network, as `tailscale status` sees it
 * from the machine the bridge runs on: the PCs, the phone, the Core itself.
 *
 * MERV can only act on a computer whose MERV desktop app is open (devices.mjs),
 * but "list the devices on my network" means all of them, so list_computers
 * shows these too and says which ones MERV can control.
 *
 * Async on purpose: the bridge serves every screen from one process, and a
 * slow `tailscale` must not freeze them.
 */

const CANDIDATES = [
  'tailscale',
  '/usr/bin/tailscale',
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  'C:\\Program Files\\Tailscale\\tailscale.exe',
]

const OS_NAME = {
  windows: 'Windows',
  macos: 'Mac',
  linux: 'Linux',
  ios: 'iPhone/iPad',
  android: 'Android',
  freebsd: 'FreeBSD',
  tvos: 'Apple TV',
}

/**
 * @typedef {{ name: string, host: string, os: string, online: boolean, self: boolean, lastSeen: string | null, addresses: string[] }} NetDevice
 */

/** Turn `tailscale status --json` into a list. Pure, for tests. @returns {NetDevice[]} */
export function parseTailnet(status) {
  if (!status || typeof status !== 'object') return []
  const one = (p, self) => {
    const dns = String(p?.DNSName ?? '').replace(/\.$/, '')
    const name = dns.split('.')[0] || String(p?.HostName ?? '')
    if (!name) return null
    const os = String(p?.OS ?? '')
    const seen = String(p?.LastSeen ?? '')
    return {
      name,
      host: String(p?.HostName ?? name),
      os: OS_NAME[os.toLowerCase()] ?? os,
      // Self has no Online flag; it is running, or this would not answer.
      online: self ? true : Boolean(p?.Online),
      self,
      lastSeen: seen && !seen.startsWith('0001-') ? seen : null,
      addresses: Array.isArray(p?.TailscaleIPs) ? p.TailscaleIPs.map(String) : [],
    }
  }
  const list = [one(status.Self, true), ...Object.values(status.Peer ?? {}).map((p) => one(p, false))].filter(Boolean)
  // Online first, then by name.
  return list.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
}

function run(bin, args, ms) {
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: 'utf8', timeout: ms, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout) =>
      resolve(err ? null : stdout),
    )
  })
}

let found // the working command, once known

/**
 * The devices on the network, or null when Tailscale is missing, signed out
 * or slow. `exec` is for tests.
 * @returns {Promise<NetDevice[] | null>}
 */
export async function readTailnet({ exec = run, ms = 5000 } = {}) {
  const tries = found ? [found] : CANDIDATES.filter((c) => c === 'tailscale' || existsSync(c))
  for (const bin of tries) {
    const out = await exec(bin, ['status', '--json'], ms)
    if (!out) continue
    let status
    try {
      status = JSON.parse(out)
    } catch {
      continue
    }
    found = bin
    if (status.BackendState && status.BackendState !== 'Running') return null
    return parseTailnet(status)
  }
  return null
}

/** Does this network device run the connected MERV app called `name`? */
export function sameMachine(net, name) {
  const norm = (x) => String(x ?? '').toLowerCase().split('.')[0].replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const n = norm(name)
  if (!n) return false
  return [net.name, net.host].some((x) => norm(x) === n)
}

// ---------------------------------------------------------------------------
// Who owns this machine on the tailnet, and is anything of it on the internet.

/** The Tailscale login this machine is signed in as, from `tailscale status --json`. Pure. */
export function parseOwner(status) {
  const id = status?.Self?.UserID
  if (id === undefined || id === null) return null
  const login = status?.User?.[String(id)]?.LoginName
  return typeof login === 'string' && login.includes('@') ? login.trim().toLowerCase() : null
}

async function tailscaleJson(args, exec, ms) {
  const tries = found ? [found] : CANDIDATES.filter((c) => c === 'tailscale' || existsSync(c))
  for (const bin of tries) {
    const out = await exec(bin, args, ms)
    if (!out) continue
    try {
      const json = JSON.parse(out)
      found = bin
      return json
    } catch {
      /* not this one */
    }
  }
  return null
}

/** The Core's own Tailscale login, or null when Tailscale can't say. */
export async function readTailnetOwner({ exec = run, ms = 5000 } = {}) {
  const status = await tailscaleJson(['status', '--json'], exec, ms)
  if (!status || (status.BackendState && status.BackendState !== 'Running')) return null
  return parseOwner(status)
}

/**
 * Which of this machine's served addresses are open to the public internet
 * (Tailscale Funnel), from `tailscale serve status --json`. Pure.
 * @returns {string[]} "host:port" entries with Funnel on
 */
export function parseFunnel(serve) {
  const allow = serve?.AllowFunnel
  if (!allow || typeof allow !== 'object') return []
  return Object.entries(allow)
    .filter(([, on]) => on === true)
    .map(([hp]) => hp)
}

/**
 * Funnel state: `{ on, hosts }`, or null when Tailscale is missing or would not
 * answer (then nothing is known either way).
 */
export async function readFunnel({ exec = run, ms = 5000 } = {}) {
  const serve = await tailscaleJson(['serve', 'status', '--json'], exec, ms)
  if (!serve) return null
  const hosts = parseFunnel(serve)
  return { on: hosts.length > 0, hosts }
}
