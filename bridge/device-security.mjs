import { appendFile, chmod, mkdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isIP } from 'node:net'
import { addressAllowed } from './network-config.mjs'

/**
 * The rules around reaching another computer without MERV on it:
 *
 *   - Only enrolled computers. Enrolling is done by the administrator on the
 *     Core (`merv-core enroll`, with sudo), never by MERV himself: the files
 *     it writes are not writable by the service. Discovery never grants
 *     control.
 *   - Only the identity checked at enrollment: SSH host keys are pinned in
 *     MERV's own known_hosts, and a changed key is refused, not accepted.
 *   - Only private, VPN and Tailscale addresses (network-config.mjs), checked
 *     on the address actually connected to, after DNS.
 *   - MERV's own SSH key, no passwords: nothing secret is stored in the
 *     inventory, and revoking MERV is removing one line from authorized_keys
 *     (or `merv-core ssh-key rotate` for everything at once).
 *   - Every connection, command and screenshot goes in an audit log, with
 *     anything that looks like a secret masked.
 */

const MERV_HOME = process.env.MERV_HOME?.trim() || join(homedir(), '.merv')

export const PATHS = Object.freeze({
  computers: process.env.MERV_COMPUTERS?.trim() || '/etc/merv/computers.json',
  knownHosts: process.env.MERV_KNOWN_HOSTS?.trim() || '/etc/merv/known_hosts',
  sshKey: process.env.MERV_SSH_KEY?.trim() || join(MERV_HOME, 'ssh', 'id_ed25519'),
  controlDir: join(MERV_HOME, 'ssh', 'cm'),
  audit: process.env.MERV_AUDIT_LOG?.trim() || join(MERV_HOME, 'audit.log'),
})

// ---------------------------------------------------------------------------
// Redaction.

const SECRET_PATTERNS = [
  // key=value and key: value for the usual names.
  [/\b(pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth)\b(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[redacted]'],
  // -p<pw> / --password <pw> style flags.
  [/(--?(?:password|passwd|pass|pw)\b[ =])(\S+)/gi, '$1[redacted]'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/g, '$1[redacted]'],
  [/(\bBasic\s+)[A-Za-z0-9+/=]{8,}/g, '$1[redacted]'],
  // Recognisable key formats.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, '[redacted]'],
  // user:password@ in URLs.
  [/(\w+:\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[redacted]@'],
]

export function redact(text) {
  let s = String(text ?? '')
  for (const [re, to] of SECRET_PATTERNS) s = s.replace(re, to)
  return s
}

// ---------------------------------------------------------------------------
// Audit log: one JSON object per line, readable only by the service user.

export function makeAudit({ path = PATHS.audit, enabled = true, write = appendFile, now = () => new Date() } = {}) {
  let ready = null
  async function prepare() {
    if (!ready) {
      ready = mkdir(dirname(path), { recursive: true, mode: 0o700 }).catch(() => {})
    }
    return ready
  }
  let chain = Promise.resolve()
  return {
    path,
    /**
     * Record one event. Values are redacted and cut short; screenshot
     * contents never come here, only that one was taken.
     */
    log(event, fields = {}) {
      if (!enabled) return Promise.resolve()
      const entry = { at: now().toISOString(), event: String(event) }
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined || v === null) continue
        entry[k] = typeof v === 'string' ? redact(v).slice(0, 500) : v
      }
      const line = JSON.stringify(entry) + '\n'
      chain = chain
        .then(prepare)
        .then(() => write(path, line, { mode: 0o600 }))
        .then(() => (write === appendFile ? chmod(path, 0o600).catch(() => {}) : undefined))
        .catch((err) => console.warn(`[merv] audit log: ${err?.message ?? err}`))
      return chain
    },
    /** The last `n` events, newest last. */
    tail(n = 50, read = (p) => readFileSync(p, 'utf8')) {
      try {
        return read(path)
          .trim()
          .split('\n')
          .slice(-n)
          .map((l) => {
            try {
              return JSON.parse(l)
            } catch {
              return null
            }
          })
          .filter(Boolean)
      } catch {
        return []
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Sessions: every open connection to another computer, with a limit and an
// idle timeout.

/**
 * @typedef {{ id: string, deviceId: string, device: string, protocol: string, identity: string,
 *   status: 'connecting'|'open'|'closed'|'failed', startedAt: string, lastActivity: string,
 *   endedAt: string | null, endReason: string | null, close?: () => Promise<void> | void }} Session
 */
export function makeSessions({ max = 5, idleMs = 15 * 60_000, audit = null, now = () => Date.now(), sweepMs = 30_000 } = {}) {
  /** @type {Map<string, Session>} */
  const all = new Map()
  const iso = (t) => new Date(t).toISOString()

  function end(id, reason = 'closed') {
    const s = all.get(id)
    if (!s || s.status === 'closed' || s.status === 'failed') return s ?? null
    s.status = reason === 'failed' ? 'failed' : 'closed'
    s.endedAt = iso(now())
    s.endReason = reason
    try {
      const r = s.close?.()
      if (r && typeof r.catch === 'function') r.catch(() => {})
    } catch {}
    audit?.log('session-end', { session: s.id, device: s.device, protocol: s.protocol, reason })
    return s
  }

  const timer = setInterval(() => {
    const t = now()
    for (const s of all.values()) {
      if (s.status === 'open' && t - Date.parse(s.lastActivity) > idleMs) end(s.id, 'idle timeout')
      // Keep a short history of ended sessions, not all of them forever.
      if (s.endedAt && t - Date.parse(s.endedAt) > 60 * 60_000) all.delete(s.id)
    }
  }, sweepMs)
  timer.unref?.()

  return {
    open() {
      return [...all.values()].filter((s) => s.status === 'open' || s.status === 'connecting')
    },
    list() {
      return [...all.values()]
    },
    get(id) {
      return all.get(id) ?? null
    },
    find(deviceId, protocol) {
      return this.open().find((s) => s.deviceId === deviceId && (!protocol || s.protocol === protocol)) ?? null
    },
    /** A new session, or an error saying why not. */
    create({ deviceId, device, protocol, identity, close }) {
      if (this.open().length >= max) {
        return { error: `There are already ${max} remote sessions open (the limit). Disconnect one first.` }
      }
      const t = iso(now())
      /** @type {Session} */
      const s = {
        id: `rs-${randomUUID().slice(0, 8)}`,
        deviceId,
        device,
        protocol,
        identity,
        status: 'connecting',
        startedAt: t,
        lastActivity: t,
        endedAt: null,
        endReason: null,
        close,
      }
      all.set(s.id, s)
      return { session: s }
    },
    opened(id) {
      const s = all.get(id)
      if (s) {
        s.status = 'open'
        s.lastActivity = iso(now())
        audit?.log('session-open', { session: s.id, device: s.device, protocol: s.protocol, identity: s.identity })
      }
    },
    touch(id) {
      const s = all.get(id)
      if (s && s.status === 'open') s.lastActivity = iso(now())
    },
    end,
    endAll(reason = 'shutdown') {
      for (const s of this.open()) end(s.id, reason)
    },
    stop() {
      clearInterval(timer)
    },
  }
}

// ---------------------------------------------------------------------------
// Where MERV may connect.

/**
 * Resolve an enrolled computer's host and check every answer is a private,
 * VPN or Tailscale address. Returns the address to connect to, so DNS is
 * asked once and the check and the connection agree.
 */
export async function vetHost(host, config, { resolve = (h) => lookup(h, { all: true }) } = {}) {
  const h = String(host ?? '').trim().replace(/^\[|\]$/g, '')
  if (!h || h.startsWith('-') || /[\s/@]/.test(h)) return { error: `"${host}" is not a usable host name.` }
  let addresses
  if (isIP(h)) {
    addresses = [h]
  } else {
    try {
      addresses = (await resolve(h)).map((a) => a.address)
    } catch {
      return { error: `${h} could not be found (DNS). Is Tailscale on, and is the name right?` }
    }
  }
  if (!addresses.length) return { error: `${h} has no address.` }
  const bad = addresses.filter((a) => !addressAllowed(a, config))
  if (bad.length) {
    return {
      error:
        `${h} resolves to ${bad.join(', ')}, which is not a private, VPN or Tailscale address. ` +
        'MERV only connects inside your own networks.',
    }
  }
  return { address: addresses.find((a) => isIP(a) === 4) ?? addresses[0], addresses }
}

/** Is MERV's SSH key there? (`merv-core ssh-key` makes it.) */
export const hasSshKey = (path = PATHS.sshKey, exists = existsSync) => exists(path)

/** Lines in MERV's known_hosts for this computer's alias. */
export function pinnedKeys(alias, { path = PATHS.knownHosts, read = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    return read(path)
      .split('\n')
      .filter((l) => l.split(/\s+/)[0]?.split(',').includes(alias))
  } catch {
    return []
  }
}
