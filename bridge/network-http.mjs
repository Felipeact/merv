import { describeMetrics } from './remote-access.mjs'

/**
 * The dashboard's "Network & Devices" page (src/ui/dash/NetworkView.tsx), over
 * HTTP under /net/*: the same inventory, sessions and remote desktops the
 * merv_network tools use, so what the page shows and what MERV says agree.
 *
 * It enrolls nothing and changes no settings: enrolling stays with the
 * administrator on the Core (merv-core enroll). Looking (the list, a status
 * check, metrics, the audit log) is open to the dashboard; acting follows
 * MERV's own rule: commands and remote-desktop control only with actions on.
 * The bridge in front of this already checks the Host, the Origin and the
 * lock; every POST must also name its Origin, so a form on another site
 * cannot post here.
 */

const ACCESS = new Set(['merv-app', 'verified', 'enrolled', 'service', 'discovered'])

/** A device as the page needs it: nothing secret is in a record, but keep the shape explicit. */
export function deviceView(r) {
  const e = r.enrolled
  return {
    id: r.id,
    name: r.name,
    hostname: r.hostname,
    addresses: r.addresses,
    mac: r.mac,
    platform: r.platform,
    platformVerified: r.platformVerified,
    // Phone, printer, TV…: a guess from which ports answered (lan-discovery.mjs).
    kind: r.kind ?? null,
    sources: r.sources,
    networks: r.networks,
    protocols: r.protocols,
    status: r.status,
    lastSeen: r.lastSeen,
    access: ACCESS.has(r.access) ? r.access : 'discovered',
    self: r.self,
    tailscale: r.tailscale ? { name: r.tailscale.name, online: r.tailscale.online, os: r.tailscale.os } : null,
    mervApp: r.mervApp ? { name: r.mervApp.name, platform: r.mervApp.platform } : null,
    capabilities: r.capabilities,
    enrolled: e
      ? {
          name: e.name,
          host: e.host,
          platform: e.platform,
          network: e.network,
          enrolledAt: e.enrolledAt,
          enrolledBy: e.enrolledBy,
          allowCommands: e.allowCommands,
          ssh: e.ssh ? { user: e.ssh.user, port: e.ssh.port } : null,
          rdp: e.rdp ? { user: e.rdp.user, port: e.rdp.port, certificatePinned: Boolean(e.rdp.certificate) } : null,
          vnc: e.vnc ? { port: e.vnc.port } : null,
        }
      : null,
  }
}

const sessionView = (s) => ({
  id: s.id,
  deviceId: s.deviceId,
  device: s.device,
  protocol: s.protocol,
  identity: s.identity,
  status: s.status,
  startedAt: s.startedAt,
  lastActivity: s.lastActivity,
  endedAt: s.endedAt ?? null,
  endReason: s.endReason ?? null,
})

/**
 * @returns {(req, res, cors) => Promise<boolean>} true if the request was a /net one and has been answered.
 */
export function makeNetworkHttp({
  network,
  access,
  desktop,
  sessions,
  audit,
  terminals = null,
  devices = null,
  allowWrites = false,
  who: page = 'the dashboard',
  readBody = /** @type {((req: any) => Promise<any>) | null} */ (null),
  authorize = async (/** @type {any} */ _req, /** @type {string} */ _path) => /** @type {{ ok: boolean, who?: string, login?: string | null, error?: string }} */ ({ ok: true, who: 'the Core itself', login: null }),
  security = async () => null,
}) {
  async function body(req) {
    if (readBody) return readBody(req)
    let text = ''
    for await (const chunk of req) {
      text += chunk
      if (text.length > 16 * 1024) throw new Error('too large')
    }
    return text ? JSON.parse(text) : {}
  }

  async function record(id) {
    await network.current()
    return network.snapshot().records.find((r) => r.id === id) ?? null
  }

  async function state() {
    const snap = network.snapshot()
    const c = network.config
    return {
      at: snap.at,
      devices: snap.records.map(deviceView),
      ranges: snap.ranges.map((r) => ({ cidr: r.cidr, kind: r.kind, iface: r.iface ?? null })),
      skipped: snap.skipped,
      problems: snap.problems,
      sessions: sessions.list().map(sessionView),
      desktops: (desktop?.list() ?? []).map((d) => ({ deviceId: d.deviceId, protocol: d.protocol, viewers: d.viewers.size, warning: d.warning })),
      writes: allowWrites,
      settings: {
        discovery: { lan: c.discovery.lan, tailscale: c.discovery.tailscale, intervalSeconds: c.discovery.intervalSeconds, maxSweepHosts: c.discovery.maxSweepHosts },
        remoteAccess: c.remoteAccess,
        limits: c.limits,
        security: { allowUnencryptedVnc: c.security.allowUnencryptedVnc, auditSessions: c.security.auditSessions },
      },
      // Who may manage computers, and anything about the Core's setup that needs fixing.
      security: await security().catch(() => null),
    }
  }

  return async function handle(req, res, cors) {
    const url = new URL(req.url ?? '/', 'http://bridge')
    if (!url.pathname.startsWith('/net/')) return false
    const reply = (code, data) => {
      res.writeHead(code, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(data))
      return true
    }
    const fail = (error, code = 400) => reply(code, { error })
    try {
      // Who is asking, before anything else (network-auth.mjs).
      const a = await authorize(req, url.pathname)
      if (!a.ok) return reply(403, { error: a.error, denied: true })
      const who = a.login ? `${page} (${a.login})` : page
      if (req.method === 'GET') {
        switch (url.pathname) {
          case '/net/state':
            await network.current().catch(() => {})
            return reply(200, await state())
          case '/net/terminals': {
            // Where the Terminal app can open a shell: the Core, computers with
            // the MERV app (marked when their owner has not turned it on), and
            // enrolled computers over SSH (in /net/state).
            const apps = (devices?.list() ?? []).map((d) => ({ id: `app:${d.id}`, name: d.name, platform: d.platform || null, allowed: Boolean(d.terminal) }))
            return reply(200, { writes: allowWrites, core: Boolean(terminals), apps })
          }
          case '/net/audit': {
            const n = Math.min(500, Math.max(1, Number(url.searchParams.get('n')) || 100))
            return reply(200, { events: audit?.tail(n).reverse() ?? [] })
          }
          default:
            return fail('not found', 404)
        }
      }
      if (req.method !== 'POST') return fail('method not allowed', 405)
      if (!req.headers.origin) return fail('Origin required', 403)
      const b = await body(req)
      audit?.log?.('dashboard-action', { what: url.pathname.slice(5), by: a.who, id: typeof b.id === 'string' ? b.id.slice(0, 80) : undefined, protocol: typeof b.protocol === 'string' ? b.protocol.slice(0, 8) : undefined })

      if (url.pathname === '/net/discover') {
        await network.refresh({ sweep: Boolean(b.thorough) })
        return reply(200, await state())
      }

      if (url.pathname === '/net/terminal' && (b.id === 'core' || String(b.id ?? '').startsWith('app:'))) {
        if (!terminals) return fail('The Terminal is turned off on this MERV.')
        const size = { by: a.login ?? null, cols: Number(b.cols) || 100, rows: Number(b.rows) || 30 }
        let t
        if (b.id === 'core') t = terminals.coreTicket(size)
        else {
          const d = devices?.list().find((x) => `app:${x.id}` === b.id)
          if (!d) return fail('That computer closed its MERV app. Refresh and try again.', 404)
          t = terminals.deviceTicket(d, size)
        }
        if (t.error) return fail(t.error)
        return reply(200, t)
      }

      const r = await record(String(b.id ?? ''))
      if (!r) return fail('That device is no longer in the list. Refresh and try again.', 404)

      switch (url.pathname) {
        case '/net/check': {
          const probes = await network.probe(r)
          let ssh = null
          if (r.enrolled?.ssh) {
            const v = await access.verify(r)
            ssh = v.error ? { ok: false, error: v.error } : { ok: true }
          }
          return reply(200, { probes, ssh, device: deviceView((await record(r.id)) ?? r) })
        }
        case '/net/metrics': {
          const m = await access.metrics(r)
          if (m.error) return fail(m.error)
          return reply(200, { metrics: m.metrics, summary: describeMetrics(m.metrics) })
        }
        case '/net/connect': {
          const protocol = b.protocol === 'rdp' || b.protocol === 'vnc' ? b.protocol : 'ssh'
          if (protocol === 'ssh') {
            const c = await access.connect(r, { identity: who })
            if (c.error) return fail(c.error)
            return reply(200, { session: sessionView(c.session), reused: Boolean(c.reused) })
          }
          if (!desktop) return fail('Remote desktop is turned off on this MERV.')
          const d = await desktop.start(r, { protocol, identity: who })
          if (d.error) return fail(d.error)
          return reply(200, { session: sessionView(d.desktop.session), reused: Boolean(d.reused), warning: d.desktop.warning })
        }
        case '/net/view': {
          // The page's own live view: a ticket for its remote-desktop viewer.
          if (!desktop) return fail('Remote desktop is turned off on this MERV.')
          if (r.mervApp) return fail(`${r.name} has the MERV app open: use its live view from the Command Center instead.`)
          const protocol = b.protocol === 'rdp' || b.protocol === 'vnc' ? b.protocol : undefined
          const d = await desktop.start(r, { protocol, identity: who })
          if (d.error) return fail(d.error)
          if (desktop.viewerRoom && !desktop.viewerRoom(r)) return fail(`${r.name}'s remote desktop already has as many people watching as the settings allow (limits.maxViewersPerDesktop).`, 429)
          const control = allowWrites && b.control !== false
          const ticket = desktop.ticket(r, { control, by: a.login ?? null })
          if (!ticket) return fail('The remote desktop closed before the view could open.')
          return reply(200, { ticket, control, protocol: d.desktop.protocol, warning: d.desktop.warning })
        }
        case '/net/terminal': {
          // The Terminal app: a one-time pass for its socket (terminal.mjs).
          if (!terminals) return fail('The Terminal is turned off on this MERV.')
          const t = await terminals.ticket(r, { by: a.login ?? null, cols: Number(b.cols) || 100, rows: Number(b.rows) || 30, who })
          if (t.error) return fail(t.error)
          return reply(200, t)
        }
        case '/net/disconnect': {
          const closed = []
          if (sessions.find(r.id, 'ssh') && !(await access.disconnect(r)).error) closed.push('ssh')
          if (desktop?.find(r) && !desktop.stop(r).error) closed.push('desktop')
          if (!closed.length) return fail(`There is no open session with ${r.name}.`)
          return reply(200, { closed })
        }
        default:
          return fail('not found', 404)
      }
    } catch (err) {
      return fail(String(err?.message ?? err))
    }
  }
}
