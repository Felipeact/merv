/**
 * Who may manage other computers through MERV, and when nobody may.
 *
 * Reaching MERV is not the same as being allowed to drive the computers it
 * manages. Everything from another device arrives through Tailscale Serve
 * (never Funnel), which signs each request with the Tailscale user it came
 * from (the Tailscale-User-Login header; Serve removes any copy the client
 * sent). Network management checks that login against security.managers in
 * the network settings, or, when that list is empty, against the Tailscale
 * user this Core is signed in as: the owner's own phone and PCs, nobody
 * else's. A device with no Tailscale user (a tagged server) is refused.
 * Requests made on the Core itself (merv-core in its own terminal) are the
 * administrator's.
 *
 * And regardless of who asks, management stops while the setup around it is
 * unsafe: the bridge listening on more than loopback, the remote desktop
 * gateway somewhere other than this machine, or Tailscale Funnel putting the
 * Core on the public internet.
 */

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])
export const isLoopbackHost = (h) => LOOPBACK.has(String(h ?? '').trim().replace(/^\[|\]$/g, '').toLowerCase()) || /^127\./.test(String(h ?? '').trim())

/**
 * Where a request comes from. `local` is the Core (or this computer) itself;
 * `tailnet` is another device, with its Tailscale login when Serve gave one.
 * @param {{ headers: Record<string, string | string[] | undefined> }} req
 * @param {{ tailnetOrigins?: Set<string> }} [opts]
 */
export function principalOf(req, { tailnetOrigins = new Set() } = {}) {
  const h = req?.headers ?? {}
  const one = (v) => (Array.isArray(v) ? v[0] : v)
  const login = String(one(h['tailscale-user-login']) ?? '').trim().toLowerCase() || null
  const origin = String(one(h.origin) ?? '').replace(/\/+$/, '')
  const remote =
    Boolean(login) || one(h['x-merv-remote']) === '1' || (origin.startsWith('https://') && tailnetOrigins.has(origin))
  if (!remote) return { kind: 'local', login: null, label: 'the Core itself' }
  return { kind: 'tailnet', login, label: login ?? 'a tailnet device with no Tailscale user' }
}

/**
 * @param {{
 *   config: any,
 *   owner?: () => Promise<string | null>,
 *   funnel?: () => Promise<{ on: boolean, hosts: string[] } | null>,
 *   bridgeHost?: string,
 *   guacdHost?: string,
 *   audit?: { log: (e: string, f?: object) => unknown } | null,
 *   now?: () => number,
 * }} deps
 */
export function makeNetworkGuard({ config, owner = async () => null, funnel = async () => null, bridgeHost = '127.0.0.1', guacdHost = '127.0.0.1', audit = null, now = () => Date.now() }) {
  let ownerLogin = null
  let ownerAt = 0
  let funnelState = null
  let funnelAt = 0
  const REFRESH = 5 * 60_000

  async function managers() {
    const listed = config.security.managers ?? []
    if (listed.length) return { list: listed, source: 'settings' }
    if (!ownerLogin || now() - ownerAt > REFRESH) {
      const o = await owner().catch(() => null)
      if (o) ownerLogin = o
      ownerAt = now()
    }
    return ownerLogin ? { list: [ownerLogin], source: 'tailscale' } : { list: [], source: null }
  }

  async function checkFunnel(force = false) {
    if (force || !funnelAt || now() - funnelAt > 60_000) {
      const f = await funnel().catch(() => null)
      // Unknown stays as last known: a slow `tailscale` is not Funnel.
      if (f) funnelState = f
      funnelAt = now()
    }
    return funnelState
  }

  /** Why network management is off for everyone right now, or null. */
  async function problem() {
    if (!isLoopbackHost(bridgeHost)) {
      return `MERV's bridge is listening on ${bridgeHost}, not loopback only, so remote management is off. Unset MERV_BRIDGE_HOST and restart.`
    }
    if (!isLoopbackHost(guacdHost)) {
      return `The remote desktop gateway is set to ${guacdHost}; it must run on this machine (127.0.0.1), so remote management is off. Unset MERV_GUACD_HOST.`
    }
    const f = await checkFunnel()
    if (f?.on) {
      return (
        `Tailscale Funnel is on (${f.hosts.join(', ')}), which puts MERV on the public internet, so remote management is off. ` +
        'Turn it off with: tailscale funnel reset (MERV only uses tailscale serve, inside your tailnet).'
      )
    }
    return null
  }

  return {
    managers,
    problem,
    checkFunnel,
    /**
     * May this principal manage computers? `{ ok, who }` or `{ ok: false, error }`.
     * Refusals are audited.
     */
    async authorize(principal, { what = 'network management' } = {}) {
      const p = principal ?? { kind: 'local', login: null, label: 'the Core itself' }
      const deny = (error) => {
        audit?.log('access-denied', { by: p.label, what, reason: error.slice(0, 200) })
        return { ok: false, error }
      }
      const off = await problem()
      if (off) return deny(off)
      if (p.kind === 'local') return { ok: true, who: p.label, login: null }
      if (!p.login) {
        return deny('Only people signed in to Tailscale can manage computers through MERV, and this device has no Tailscale user (a tagged device?).')
      }
      const m = await managers()
      if (!m.list.length) {
        return deny(
          "MERV could not tell which Tailscale user owns this Core, so nobody may manage computers from another device yet. " +
            'The administrator names them in security.managers (merv-core network edit).',
        )
      }
      if (m.list.includes('*') || m.list.includes(p.login)) return { ok: true, who: p.login, login: p.login }
      return deny(`${p.login} is not allowed to manage computers on this MERV Core. The administrator can add them to security.managers (merv-core network edit).`)
    },
    /** For the page and `merv-core doctor`. */
    async describe() {
      const m = await managers()
      return { managers: m.list, managersFrom: m.source, problem: await problem() }
    },
  }
}
