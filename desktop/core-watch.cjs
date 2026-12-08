/**
 * Watching MERV Core from this computer, so a Core that drops off the network
 * is noticed when it happens rather than when you next need it.
 *
 * Every minute the app asks: as a terminal, the Core's own /bridge/health
 * (over Tailscale); otherwise, whether `merv-core.local` (its name on the home
 * network, set up by `merv-core reachable`) answers on the SSH port. Nothing
 * is said about a Core this computer has never seen. Once one has been seen,
 * five quiet minutes bring one notification, with when and where it was last
 * seen, and another when it answers again.
 *
 * Kept free of Electron so it can be tested.
 */

const dns = require('node:dns')
const net = require('node:net')

const EVERY_MS = 60_000
const QUIET_MS = 5 * 60_000

/** Within ms, or null. */
function within(promise, ms) {
  let timer
  return Promise.race([promise, new Promise((r) => (timer = setTimeout(() => r(null), ms)))]).finally(() => clearTimeout(timer))
}

/** The Core as a terminal sees it: its health answer, and the home address it reports. */
function healthProbe(address, fetchFn, timeoutMs = 5000) {
  return async () => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const r = await fetchFn(`${address}/bridge/health`, { signal: ctl.signal })
      if (!r.ok) return { ok: false }
      const body = await r.json()
      const lan = Array.isArray(body?.lan) ? body.lan.filter((a) => typeof a === 'string') : []
      return { ok: body?.ok === true, where: lan[0] ?? null }
    } catch {
      return { ok: false }
    } finally {
      clearTimeout(timer)
    }
  }
}

/** The Core on the home network by name: does it resolve, and take a connection on port 22? */
function lanProbe(name, { lookup = dns.promises.lookup, connect = net.connect, port = 22, timeoutMs = 4000 } = {}) {
  return async () => {
    const found = await within(
      lookup(name, { family: 4 }).catch(() => null),
      timeoutMs,
    )
    const address = found?.address
    if (!address) return { ok: false }
    const ok = await new Promise((resolve) => {
      const socket = connect({ host: address, port })
      const done = (v) => {
        socket.destroy()
        resolve(v)
      }
      socket.setTimeout(timeoutMs, () => done(false))
      socket.once('connect', () => done(true))
      socket.once('error', () => done(false))
    })
    return { ok, where: address }
  }
}

function clock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/**
 * @param {{
 *   probe: () => Promise<{ ok: boolean, where?: string | null }>,
 *   notify: (title: string, body: string) => void,
 *   onChange?: (status: object) => void,
 *   load?: () => object, save?: (seen: object) => void,
 *   now?: () => number, quietMs?: number, label?: string,
 * }} opts
 */
function makeCoreWatch({ probe, notify, onChange = () => {}, load = () => ({}), save = () => {}, now = Date.now, quietMs = QUIET_MS, label = 'MERV Core' }) {
  const kept = load() ?? {}
  let seenAt = Number.isFinite(kept.seenAt) ? kept.seenAt : null
  let where = typeof kept.where === 'string' ? kept.where : null
  let quietSince = null
  let warned = false
  let timer = null
  let running = false

  const status = () => ({ known: seenAt !== null, up: seenAt !== null && quietSince === null, seenAt, where, quietSince })

  async function tick() {
    if (running) return status()
    running = true
    try {
      const r = /** @type {{ ok: boolean, where?: string }} */ (await probe().catch(() => ({ ok: false })))
      if (r?.ok) {
        if (warned) notify(`${label} is back`, `It's answering again${r.where ?? where ? ` at ${r.where ?? where}` : ''}.`)
        warned = false
        quietSince = null
        seenAt = now()
        where = r.where ?? where
        save({ seenAt, where })
      } else if (seenAt !== null) {
        quietSince ??= now()
        if (!warned && now() - quietSince >= quietMs) {
          warned = true
          const mins = Math.round((now() - quietSince) / 60_000)
          notify(
            `${label} isn't answering`,
            `Not a word for ${mins} minutes. Last seen at ${clock(seenAt)}${where ? ` on ${where}` : ''}. ` +
              'Check it is switched on; if it is, its own screen shows why it is stuck.',
          )
        }
      }
      onChange(status())
      return status()
    } finally {
      running = false
    }
  }

  return {
    tick,
    status,
    start() {
      if (timer) return
      void tick()
      timer = setInterval(() => void tick(), EVERY_MS)
      timer.unref?.()
    },
    stop() {
      clearInterval(timer)
      timer = null
    },
  }
}

/** One line for the tray. */
function describe(s, label = 'MERV Core') {
  if (!s.known) return null
  if (s.up) return `${label}: answering${s.where ? ` (${s.where})` : ''}`
  return `${label}: quiet since ${clock(s.quietSince ?? s.seenAt)}`
}

module.exports = { makeCoreWatch, healthProbe, lanProbe, describe, EVERY_MS, QUIET_MS }
