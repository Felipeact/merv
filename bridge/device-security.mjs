import { appendFile, chmod, mkdir, open, rename, stat } from 'node:fs/promises'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { createHash, randomUUID } from 'node:crypto'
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
  vpnPeers: process.env.MERV_VPN_PEERS?.trim() || '/etc/merv/vpn-peers.json',
  sshKey: process.env.MERV_SSH_KEY?.trim() || join(MERV_HOME, 'ssh', 'id_ed25519'),
  controlDir: join(MERV_HOME, 'ssh', 'cm'),
  audit: process.env.MERV_AUDIT_LOG?.trim() || join(MERV_HOME, 'audit.log'),
})

// ---------------------------------------------------------------------------
// Redaction.

/** @type {[RegExp, string][]} */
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
//
// Each line carries `prev`, the SHA-256 of the line before it (across
// rotations too), so a line edited or taken out of the middle breaks the chain
// (`merv-core audit verify`). A short copy of each event, with its hash, also
// goes to the service log (the systemd journal on the Core), which the service
// user cannot rewrite: even a whole file rewritten would no longer match it.

const lineHash = (line) => createHash('sha256').update(line).digest('hex')

/** Check a run of audit lines. `prev` is the hash the first should point at (unknown: not checked). */
export function verifyAuditLines(lines, prev = null) {
  let count = 0
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    let e
    try {
      e = JSON.parse(line)
    } catch {
      return { ok: false, count, brokenAt: i, reason: 'a line is not valid JSON' }
    }
    // Lines written before the chain existed have no prev; the chain starts after them.
    if (e.prev !== undefined && prev !== null && e.prev !== prev) {
      return { ok: false, count, brokenAt: i, reason: 'a line does not follow the one before it (edited, removed or reordered)' }
    }
    prev = lineHash(line)
    count++
  }
  return { ok: true, count, last: prev }
}

/** The rotated files oldest first, then the live one. */
export function auditFiles(path, keep = 5, exists = existsSync) {
  const out = []
  for (let i = keep; i >= 1; i--) if (exists(`${path}.${i}`)) out.push(`${path}.${i}`)
  if (exists(path)) out.push(path)
  return out
}

/** Verify the whole log, rotated files included. */
export function verifyAudit(path = PATHS.audit, { keep = 5, read = (p) => readFileSync(p, 'utf8'), exists = existsSync } = {}) {
  let prev = null
  let count = 0
  for (const file of auditFiles(path, keep, exists)) {
    const r = verifyAuditLines(read(file).split('\n'), prev)
    count += r.count
    if (!r.ok) return { ok: false, count, file, line: r.brokenAt + 1, reason: r.reason }
    prev = r.last
  }
  return { ok: true, count, last: prev }
}

export function makeAudit({
  path = PATHS.audit,
  enabled = true,
  write = appendFile,
  now = () => new Date(),
  maxBytes = 10 * 1024 * 1024,
  keep = 5,
  mirror = null,
  fs = { stat, rename, open },
} = {}) {
  let ready = null
  async function prepare() {
    ready ??= mkdir(dirname(path), { recursive: true, mode: 0o700 }).catch(() => {})
    return ready
  }
  /**
   * The hash of the last line in the file, read at each write: the service
   * and merv-core's own commands both append, and the chain must follow the
   * file, not one process's memory of it.
   */
  async function lastHash() {
    let fh
    try {
      fh = await fs.open(path, 'r')
      const { size } = await fh.stat()
      const len = Math.min(size, 64 * 1024)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, size - len)
      const last = buf.toString('utf8').trimEnd().split('\n').pop()
      return last ? lineHash(last) : null
    } catch {
      return null
    } finally {
      await fh?.close().catch(() => {})
    }
  }
  async function rotate(adding) {
    if (write !== appendFile) return
    let size = 0
    try {
      size = (await fs.stat(path)).size
    } catch {
      return
    }
    if (size + adding <= maxBytes) return
    for (let i = keep - 1; i >= 1; i--) await fs.rename(`${path}.${i}`, `${path}.${i + 1}`).catch(() => {})
    await fs.rename(path, `${path}.1`).catch(() => {})
  }
  let chain = Promise.resolve()
  let last = null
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
        if (v === undefined || v === null || k === 'prev') continue
        entry[k] = typeof v === 'string' ? redact(v).slice(0, 500) : v
      }
      chain = chain
        .then(prepare)
        .then(async () => {
          // Measured before rotating, so the first line of a new file still
          // points at the last one of the old.
          const prev = write === appendFile ? await lastHash() : last
          if (prev) entry.prev = prev
          const line = JSON.stringify(entry)
          await rotate(line.length + 1)
          await write(path, line + '\n', { mode: 0o600 })
          if (write === appendFile) await chmod(path, 0o600).catch(() => {})
          last = lineHash(line)
          if (mirror) {
            const what = ['device', 'protocol', 'by', 'reason'].filter((k) => typeof entry[k] === 'string').map((k) => `${k}=${JSON.stringify(entry[k].slice(0, 80))}`)
            mirror(`[audit] ${[entry.event, ...what].join(' ')} #${last.slice(0, 16)}`)
          }
        })
        .catch((err) => console.warn(`[merv] audit log: ${err?.message ?? err}`))
      return chain
    },
    /** The last `n` events, newest last (from the previous file too if needed). */
    tail(n = 50, read = (p) => readFileSync(p, 'utf8')) {
      const parse = (file) => {
        try {
          return read(file)
            .trim()
            .split('\n')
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
      }
      let events = parse(path)
      if (events.length < n) events = [...parse(`${path}.1`), ...events]
      return events.slice(-n)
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
export function makeSessions({
  max = 5,
  idleMs = 15 * 60_000,
  maxMs = 8 * 60 * 60_000,
  maxAuthFailures = 5,
  lockoutMs = 15 * 60_000,
  audit = null,
  now = () => Date.now(),
  sweepMs = 30_000,
} = {}) {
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
      else if ((s.status === 'open' || s.status === 'connecting') && t - Date.parse(s.startedAt) > maxMs) end(s.id, 'time limit reached')
      // Keep a short history of ended sessions, not all of them forever.
      if (s.endedAt && t - Date.parse(s.endedAt) > 60 * 60_000) all.delete(s.id)
    }
  }, sweepMs)
  timer.unref?.()

  /** deviceId → recent sign-in failure times, and when a lockout ends */
  const failures = new Map()

  return {
    /**
     * Why MERV won't try this computer now (too many failed sign-ins), or
     * null. A lockout ends by itself; `merv-core restart` also clears it.
     */
    lockedOut(deviceId) {
      const f = failures.get(deviceId)
      if (!f?.until) return null
      if (now() >= f.until) {
        failures.delete(deviceId)
        return null
      }
      const min = Math.ceil((f.until - now()) / 60_000)
      return `Sign-in to ${f.device} failed ${maxAuthFailures} times in a row, so MERV stopped trying for ${min} more minute${min === 1 ? '' : 's'}. Check its key or password on the Core first.`
    },
    /** A refused key or password, or an identity that did not match. */
    authFailed(deviceId, device) {
      const t = now()
      const f = failures.get(deviceId) ?? { times: [], until: 0, device }
      f.device = device
      f.times = [...f.times.filter((x) => t - x < lockoutMs), t]
      if (f.times.length >= maxAuthFailures && !f.until) {
        f.until = t + lockoutMs
        audit?.log('lockout', { device, failures: f.times.length, minutes: Math.round(lockoutMs / 60_000) })
      }
      failures.set(deviceId, f)
    },
    authOk(deviceId) {
      failures.delete(deviceId)
    },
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

// ---------------------------------------------------------------------------
// File permissions: what keeps the credentials and the enrollment honest.
//
//   private  (MERV's SSH key, the desktop-password key, the audit log): the
//            service user's alone, no access for anyone else.
//   admin    (computers.json, known_hosts, the network settings): written by
//            root through merv-core, never writable by the service, so MERV
//            cannot enroll a computer or trust a new host key by himself.
//   sealed   (the encrypted desktop passwords): root's to write, the service's
//            group's to read, nobody else's.

const octal = (m) => '0' + (m & 0o777).toString(8)

/**
 * What is wrong with one file's permissions, or null (also null when it does
 * not exist, or on a system without Unix permissions).
 * @param {'private'|'admin'|'sealed'} kind
 */
export function fileProblem(path, kind, { stat = statSync, uid = process.getuid?.() } = {}) {
  if (uid === undefined || process.platform === 'win32') return null
  let st
  try {
    st = stat(path)
  } catch {
    return null
  }
  const m = st.mode & 0o777
  const service = uid !== 0 && st.uid === uid
  if (kind === 'private') {
    if (m & 0o077) return `${path} can be read by other users (mode ${octal(m)}); it should be 600.`
    return null
  }
  if (kind === 'admin') {
    if (m & 0o022) return `${path} can be changed by other users (mode ${octal(m)}); it should be 644, owned by root.`
    if (service) return `${path} belongs to the service user, so MERV could change it himself; it should be owned by root.`
    return null
  }
  if (m & 0o007) return `${path} can be read by every user (mode ${octal(m)}); it should be 640, owned by root and the service's group.`
  if (m & 0o020) return `${path} can be changed by its group (mode ${octal(m)}); it should be 640.`
  if (service) return `${path} belongs to the service user, so MERV could change it himself; it should be owned by root.`
  return null
}

/**
 * Every credential and enrollment file, checked. `extra` adds files kept
 * elsewhere (the desktop secrets, the network settings).
 * @returns {string[]}
 */
export function credentialProblems({ extra = [], ...opts } = {}) {
  const files = [
    [PATHS.sshKey, 'private'],
    [PATHS.audit, 'private'],
    [PATHS.computers, 'admin'],
    [PATHS.knownHosts, 'admin'],
    [PATHS.vpnPeers, 'admin'],
    ...extra,
  ]
  return files.map(([p, k]) => fileProblem(p, k, opts)).filter(Boolean)
}
