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
 * Without Tailscale (MERV_CORE_MODE=vpn, `merv-core vpn`), devices come in
 * over the Core's own WireGuard network through Caddy, which forwards the
 * bridge's requests straight to it with the device's VPN address in
 * Merv-Vpn-Peer (and removes any copy the client sent). WireGuard only lets
 * a device send from the address its key was given, so the address names the
 * device: /etc/merv/vpn-peers.json, written by root, says which. Those
 * devices are `vpn:<name>`, and manage computers only when security.managers
 * names them: never by default, and never as the Tailscale owner. The page's
 * own server (vite, which Tailscale Serve reaches) drops Merv-Vpn-Peer, so it
 * can't be claimed from the tailnet.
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
 * `tailnet` is another device, with its Tailscale login when Serve gave one;
 * `vpn` a device on the Core's own WireGuard network, `vpn:<name>` when its
 * address is one `merv-core vpn add` gave out.
 * @param {{ headers: Record<string, string | string[] | undefined> }} req
 * @param {{ tailnetOrigins?: Set<string>, vpnPeers?: () => Map<string, string> }} [opts]
 */
export function principalOf(req, { tailnetOrigins = new Set(), vpnPeers = () => new Map() } = {}) {
  const h = req?.headers ?? {}
  const one = (v) => (Array.isArray(v) ? v[0] : v)
  const peer = String(one(h['merv-vpn-peer']) ?? '').trim()
  if (peer) {
    const name = vpnPeers().get(peer.replace(/^::ffff:/, ''))
    if (name) return { kind: 'vpn', login: `vpn:${name}`, label: `vpn:${name}` }
    return { kind: 'vpn', login: null, label: `an unknown VPN address (${peer.slice(0, 45)})` }
  }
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
      if (!p.login && p.kind === 'vpn') {
        return deny('This VPN address is not one merv-core vpn gave out, so it may not manage computers.')
      }
      if (!p.login) {
        return deny('Only people signed in to Tailscale can manage computers through MERV, and this device has no Tailscale user (a tagged device?).')
      }
      const m = await managers()
      if (p.kind === 'vpn' && m.source !== 'settings') {
        // The Tailscale owner says nothing about VPN devices.
        return deny(`${p.login} may not manage computers: VPN devices need naming in security.managers (merv-core vpn add NAME --manager, or merv-core network edit).`)
      }
      if (!m.list.length) {
        return deny(
          "MERV could not tell which Tailscale user owns this Core, so nobody may manage computers from another device yet. " +
            'The administrator names them in security.managers (merv-core network edit).',
        )
      }
      if (m.list.includes('*') || m.list.includes(p.login)) return { ok: true, who: p.login, login: p.login }
      const how = p.kind === 'vpn' ? `merv-core vpn add ${p.login.slice(4)} --manager, or merv-core network edit` : 'merv-core network edit'
      return deny(`${p.login} is not allowed to manage computers on this MERV Core. The administrator can add them to security.managers (${how}).`)
    },
    /** For the page and `merv-core doctor`. */
    async describe() {
      const m = await managers()
      return { managers: m.list, managersFrom: m.source, problem: await problem() }
    },
  }
}

/**
 * The Core's WireGuard devices, address → name, from /etc/merv/vpn-peers.json
 * ({"peers":[{"name":"phone","address":"10.77.0.2"}]}). A file the service
 * could have written itself names nobody. Read again when it changes.
 * @param {{ path: string, read: (p: string) => string, mtime: (p: string) => number, checkFile: (p: string, kind: "admin") => string | null, warn?: (m: string) => void }} opts
 */
export function makeVpnPeers({ path, read, mtime, checkFile, warn = () => {} }) {
  let at = -1
  let map = new Map()
  return () => {
    let m
    try {
      m = mtime(path)
    } catch {
      at = -1
      map = new Map()
      return map
    }
    if (m === at) return map
    at = m
    map = new Map()
    const loose = checkFile(path, 'admin')
    if (loose) {
      warn(`No VPN device is recognised: ${loose} Fix it with merv-core doctor --fix.`)
      return map
    }
    try {
      for (const p of JSON.parse(read(path))?.peers ?? []) {
        const name = String(p?.name ?? '')
        const address = String(p?.address ?? '')
        if (/^[a-z0-9][a-z0-9-]{0,31}$/.test(name) && /^10\.77\.0\.(\d{1,3})$/.test(address)) map.set(address, name)
      }
    } catch (err) {
      warn(`Could not read ${path}: ${err?.message ?? err}`)
    }
    return map
  }
}
