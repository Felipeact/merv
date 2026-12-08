import { Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { randomBytes, randomUUID } from 'node:crypto'
import { GuacdConnection, charKeysym, encode, makeParser, parseChord } from './guacamole.mjs'
import { loadDesktopSecret } from './desktop-secrets.mjs'
import { vetHost } from './device-security.mjs'
import { inCidr } from './network-config.mjs'

/**
 * Remote desktop (RDP and VNC) for enrolled computers, through guacd on the
 * Core. MERV implements neither protocol: guacd (Apache Guacamole) does.
 *
 * One desktop connection per computer, owned by the Core. MERV takes
 * screenshots from it (remote-screen.mjs) and, with actions on, clicks and
 * types into it; the user's browser joins the same connection to watch
 * (and, with actions on, to drive it). Everything visible, nothing covert:
 * it is an ordinary remote-desktop session of the account that was enrolled,
 * shown as such on the remote computer by its own OS, and audited here.
 *
 * Identity: an RDP server's TLS certificate is pinned at enrollment and
 * checked before every connection, the way SSH host keys are. VNC has no
 * such identity and no encryption of its own, so it is only offered on the
 * tailnet (WireGuard-encrypted) unless the settings say otherwise, and MERV
 * says so when it is used elsewhere.
 */

// ---------------------------------------------------------------------------
// The RDP server's certificate.

/** X.224 Connection Request asking for TLS or CredSSP (both run over TLS). */
const X224_CR = Buffer.from([0x03, 0x00, 0x00, 0x13, 0x0e, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x08, 0x00, 0x03, 0x00, 0x00, 0x00])

const NEG_FAILURE = {
  1: 'the server requires TLS but has no certificate',
  2: 'the server only allows legacy RDP security',
  3: 'the server is misconfigured',
  4: 'the server requires CredSSP with early user authentication',
  5: 'the server requires its own RDP security',
}

/**
 * The SHA-256 fingerprint of an RDP server's TLS certificate, as Windows and
 * openssl print it ("AB:CD:…").
 * @returns {Promise<{ fingerprint?: string, subject?: string, validTo?: string, error?: string }>}
 */
export function rdpCertificate(host, port = 3389, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const sock = new Socket()
    let done = false
    let tls = null
    const finish = (v) => {
      if (done) return
      done = true
      clearTimeout(timer)
      tls?.destroy()
      sock.destroy()
      resolve(v)
    }
    const timer = setTimeout(() => finish({ error: 'the RDP server did not answer in time' }), timeoutMs)
    let buf = Buffer.alloc(0)
    const onData = (d) => {
      buf = Buffer.concat([buf, d])
      if (buf.length < 4) return
      const len = buf.readUInt16BE(2)
      if (buf[0] !== 0x03 || len < 11) return finish({ error: 'that port does not speak RDP' })
      if (buf.length < len) return
      sock.off('data', onData)
      if (buf[5] !== 0xd0) return finish({ error: 'the RDP server refused the connection' })
      if (len < 19) return finish({ error: 'the RDP server only offers legacy RDP security, without TLS; MERV will not use it' })
      const type = buf[11]
      const value = buf.readUInt32LE(15)
      if (type === 0x03) return finish({ error: `RDP negotiation failed: ${NEG_FAILURE[value] ?? `code ${value}`}` })
      if (type !== 0x02 || value === 0) return finish({ error: 'the RDP server only offers legacy RDP security, without TLS; MERV will not use it' })
      tls = tlsConnect({ socket: sock, rejectUnauthorized: false })
      tls.once('secureConnect', () => {
        const cert = tls.getPeerCertificate()
        if (!cert?.fingerprint256) return finish({ error: 'the RDP server sent no certificate' })
        finish({ fingerprint: cert.fingerprint256.toUpperCase(), subject: cert.subject?.CN ?? null, validTo: cert.valid_to ?? null })
      })
      tls.once('error', (err) => finish({ error: `TLS with the RDP server failed: ${err.message}` }))
    }
    sock.on('data', onData)
    sock.once('error', (/** @type {NodeJS.ErrnoException} */ err) =>
      finish({ error: err.code === 'ECONNREFUSED' ? 'nothing is listening on the RDP port' : err.code === 'ECONNRESET' ? 'the connection was reset (is that port really RDP?)' : err.message }),
    )
    sock.connect(port, host, () => sock.write(X224_CR))
  })
}

export const normFingerprint = (f) =>
  String(f ?? '')
    .toUpperCase()
    .replace(/[^0-9A-F]/g, '')
    .replace(/(..)(?=.)/g, '$1:')

// ---------------------------------------------------------------------------

const TAILNET = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']
export const onTailnet = (address) => TAILNET.some((c) => inCidr(address, c))

const BUTTON = { left: 1, middle: 2, right: 4 }

/** A short, secret-free summary of what MERV did, for the audit log. */
export function describeActions(actions) {
  return actions
    .map((a) => {
      switch (a.type) {
        case 'type':
          return `type (${[...String(a.text ?? '')].length} characters)`
        case 'key':
          return `key ${a.keys}`
        case 'click':
          return `${a.double ? 'double-' : ''}${a.button && a.button !== 'left' ? `${a.button}-` : ''}click ${Math.round(a.x)},${Math.round(a.y)}`
        case 'drag':
          return `drag ${Math.round(a.x)},${Math.round(a.y)}→${Math.round(a.to_x)},${Math.round(a.to_y)}`
        case 'scroll':
          return `scroll ${a.direction ?? 'down'} ${a.amount ?? 3}`
        default:
          return a.type
      }
    })
    .join('; ')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * @param {{ network: any, sessions: any, audit: any, config: any,
 *   vet?: typeof vetHost, secrets?: typeof loadDesktopSecret, certificate?: typeof rdpCertificate,
 *   connection?: () => GuacdConnection }} deps
 */
export function makeRemoteDesktop({ network, sessions, audit, config, vet = vetHost, secrets = loadDesktopSecret, certificate = rdpCertificate, connection = () => new GuacdConnection() }) {
  /** deviceId → the live desktop */
  const desktops = new Map()
  const maxViewers = config.limits.maxViewersPerDesktop ?? 2
  /** one-time tickets for a browser to join: ticket → { deviceId, control, exp } */
  const tickets = new Map()

  const which = (record, protocol) => {
    const e = record?.enrolled
    if (protocol) return protocol
    return e?.rdp ? 'rdp' : e?.vnc ? 'vnc' : null
  }

  async function prepare(record, protocol) {
    const e = record?.enrolled
    if (!e) {
      return {
        error: `${record?.name ?? 'That device'} is not enrolled for remote management, so MERV may not connect to it. The administrator enrolls it on the Core: merv-core enroll.`,
      }
    }
    protocol = which(record, protocol)
    if (!protocol || !e[protocol]) {
      return { error: `${e.name} is enrolled without remote desktop${protocol ? ` over ${protocol.toUpperCase()}` : ''}. The administrator adds it with merv-core enroll ${e.name} … --${protocol ?? 'rdp'}.` }
    }
    if (!config.remoteAccess[protocol]) return { error: `${protocol.toUpperCase()} is turned off in the network settings on the Core.` }
    const locked = sessions.lockedOut?.(record.id)
    if (locked) return { error: locked }
    const v = await vet(e.host, config)
    if (v.error) return { error: v.error }
    const address = v.address
    const port = e[protocol].port
    const cred = secrets(e.name, protocol)
    if (cred.error) return { error: cred.error }
    let warning = null
    const params = { hostname: address, port: String(port) }
    if (protocol === 'rdp') {
      if (!e.rdp.user) return { error: `${e.name} is enrolled for RDP without a user. Enroll it again with --rdp-user.` }
      if (!cred.password) return { error: `No RDP password is stored for ${e.name}. The administrator sets it with merv-core enroll ${e.name} … --rdp-user ${e.rdp.user}.` }
      if (!e.rdp.certificate) return { error: `${e.name} has no pinned RDP certificate, so MERV can't check it is really that computer. Enroll it again on the Core.` }
      const cert = await certificate(address, port, { timeoutMs: config.limits.connectionTimeoutSeconds * 1000 })
      if (cert.error) return { error: `Could not check ${e.name}'s identity: ${cert.error}.` }
      if (normFingerprint(cert.fingerprint) !== normFingerprint(e.rdp.certificate)) {
        audit?.log('hostkey-mismatch', { device: e.name, protocol: 'rdp', expected: normFingerprint(e.rdp.certificate), got: normFingerprint(cert.fingerprint) })
        network?.forgetVerified(record.id)
        sessions.authFailed?.(record.id, e.name)
        return {
          error:
            `${e.name}'s RDP certificate is not the one pinned at enrollment, so MERV refused to connect: it may not be that computer. ` +
            'If its certificate was renewed on purpose, the administrator enrolls it again.',
        }
      }
      const [user, domain] = e.rdp.user.includes('\\') ? e.rdp.user.split('\\').reverse() : [e.rdp.user, e.rdp.domain ?? '']
      Object.assign(params, {
        username: user,
        domain: domain ?? '',
        password: cred.password,
        security: 'any',
        // The certificate was checked against the pinned one just above.
        'ignore-cert': 'true',
        'disable-audio': 'true',
        'color-depth': '24',
        'resize-method': 'display-update',
        'enable-font-smoothing': 'true',
      })
    } else {
      if (!onTailnet(address)) {
        if (!config.security.allowUnencryptedVnc) {
          return {
            error:
              `VNC is not encrypted, and ${e.name} (${address}) is not on the tailnet, so MERV won't send its screen and keystrokes over it. ` +
              'Reach it through its Tailscale address, use RDP, or allow it in the network settings (security.allowUnencryptedVnc).',
          }
        }
        warning = `VNC is unencrypted and ${e.name} is reached at ${address}, outside Tailscale: anyone on that network could watch.`
      }
      Object.assign(params, { password: cred.password ?? '', 'color-depth': '24' })
      if (e.vnc.user) params.username = e.vnc.user
    }
    return { computer: e, protocol, params, address, warning }
  }

  function endDesktop(d, reason) {
    if (d.ended) return
    d.ended = true
    clearInterval(d.keepalive)
    desktops.delete(d.deviceId)
    for (const v of d.viewers) v.close(reason)
    d.conn.close(reason)
    sessions.end(d.session.id, reason)
  }

  /** @param {any} record @param {{ protocol?: string, identity?: string }} [opts] */
  async function start(record, { protocol, identity = 'MERV' } = {}) {
    const existing = desktops.get(record.id)
    if (existing && !existing.ended && (!protocol || existing.protocol === protocol)) {
      sessions.touch(existing.session.id)
      return { desktop: existing, reused: true }
    }
    if (existing) endDesktop(existing, 'replaced')
    const prep = await prepare(record, protocol)
    if (prep.error) return prep
    // Loaded on first use: it needs a native canvas module the rest of MERV doesn't.
    let HeadlessDisplay
    try {
      ;({ HeadlessDisplay } = await import('./remote-screen.mjs'))
    } catch (err) {
      return { error: `The remote-desktop renderer could not load on this machine (${err?.message ?? err}).` }
    }
    const conn = connection()
    const made = sessions.create({
      deviceId: record.id,
      device: record.name,
      protocol: prep.protocol,
      identity: `${prep.computer[prep.protocol].user ?? 'VNC password'}@${prep.computer.name} on behalf of ${identity}`,
      close: () => {
        const d = desktops.get(record.id)
        if (d && d.conn === conn) endDesktop(d, 'session ended')
        else conn.close('session ended')
      },
    })
    if (made.error) return made
    const d = {
      deviceId: record.id,
      name: record.name,
      protocol: prep.protocol,
      conn,
      session: made.session,
      display: null,
      viewers: new Set(),
      scale: 1,
      clipboard: null,
      ended: false,
      warning: prep.warning,
    }
    d.display = new HeadlessDisplay({ send: (o, ...a) => conn.send(o, ...a), onClipboard: (t) => (d.clipboard = t) })
    conn.on('instruction', (o, a) => {
      if (o === 'error') {
        // guacd's last word: the remote side refused or dropped the session.
        d.lastError = String(a[0] ?? 'error').replace(/\.+$/, '')
        // guacd's status 0x0301-0x0303 (769-771): the remote side refused the sign-in.
        const refused = ['769', '771'].includes(String(a[1])) || /auth|password|credential|logon|denied/i.test(d.lastError)
        if (refused) sessions.authFailed?.(record.id, record.name)
        audit?.log(refused ? 'auth-failure' : 'connection-failure', { device: record.name, protocol: prep.protocol, reason: d.lastError })
        if (desktops.get(record.id) === d) endDesktop(d, `closed: ${d.lastError}`)
        return
      }
      if (o === 'disconnect') return
      d.display.handle(o, a)
    })
    conn.on('close', (reason) => {
      const live = desktops.get(record.id)
      if (live === d) endDesktop(d, d.lastError ? `closed: ${d.lastError}` : `closed (${reason})`)
    })
    try {
      await conn.open({
        select: prep.protocol,
        params: prep.params,
        width: 1280,
        height: 800,
        timeoutMs: (config.limits.connectionTimeoutSeconds + 10) * 1000,
      })
    } catch (err) {
      sessions.end(made.session.id, 'failed')
      audit?.log('connection-failure', { device: record.name, protocol: prep.protocol, reason: err.message })
      return { error: `Could not open the remote desktop of ${record.name}: ${err.message}` }
    }
    d.keepalive = setInterval(() => conn.send('nop'), 5000)
    d.keepalive.unref?.()
    desktops.set(record.id, d)
    sessions.opened(made.session.id)
    audit?.log('desktop-open', { device: record.name, protocol: prep.protocol, user: prep.computer[prep.protocol].user ?? undefined, unencrypted: prep.warning ? true : undefined })
    // Wait for the first picture, or for the remote side to say no.
    const until = Date.now() + config.limits.connectionTimeoutSeconds * 1000 + 10_000
    while (!d.ended && d.display.frames === 0 && Date.now() < until) await sleep(100)
    if (d.ended) {
      return {
        error:
          `${record.name} refused the remote desktop (guacd said: ${d.lastError ?? 'no reason given'}). ` +
          `The likeliest cause is the stored ${prep.protocol === 'rdp' ? `user or password` : 'password'}: the administrator can set it again with merv-core desktop-password ${prep.computer.name} ${prep.protocol}.`,
      }
    }
    if (d.display.frames === 0) {
      endDesktop(d, 'no picture')
      return { error: `${record.name}'s remote desktop opened but showed nothing within the timeout.` }
    }
    sessions.authOk?.(record.id)
    network?.markVerified(record.id, { platform: prep.computer.platform })
    return { desktop: d }
  }

  /** The screen as it is now, once drawing has paused. */
  async function capture(d, { maxWidth = 1600, quietMs = 400, maxWaitMs = 3000 } = {}) {
    const until = Date.now() + maxWaitMs
    while (Date.now() < until && Date.now() - d.display.lastFrameAt < quietMs) await sleep(50)
    const shot = await d.display.snapshot({ maxWidth })
    d.scale = shot.sourceWidth / shot.width
    sessions.touch(d.session.id)
    return shot
  }

  return {
    find: (record) => desktops.get(record?.id) ?? null,
    list: () => [...desktops.values()],
    start,
    prepare,

    /** @param {any} record @param {{ protocol?: string, identity?: string, maxWidth?: number }} [opts] */
    async screenshot(record, { protocol, identity, maxWidth } = {}) {
      const s = await start(record, { protocol, identity })
      if (s.error) return s
      const shot = await capture(s.desktop, { maxWidth })
      audit?.log('screenshot', { device: record.name, protocol: s.desktop.protocol, via: 'remote-desktop' })
      return { shot, desktop: s.desktop }
    },

    /**
     * Clicks, keys and text, in order. x/y are in the pixels of the last
     * screenshot MERV took of this desktop.
     */
    async input(record, actions, { identity = 'MERV' } = {}) {
      const d = desktops.get(record.id)
      if (!d || d.ended) return { error: `There is no remote desktop open with ${record.name}. Take a screenshot of it first.` }
      const conn = d.conn
      const at = (x, y) => [Math.round(Number(x) * d.scale), Math.round(Number(y) * d.scale)]
      let buttons = 0
      const mouse = (x, y, b = buttons) => conn.send('mouse', x, y, b)
      const key = (sym, down) => conn.send('key', sym, down ? 1 : 0)
      for (const a of actions) {
        switch (a.type) {
          case 'move': {
            const [x, y] = at(a.x, a.y)
            mouse(x, y)
            break
          }
          case 'click': {
            const [x, y] = at(a.x, a.y)
            const b = BUTTON[a.button ?? 'left'] ?? 1
            mouse(x, y, 0)
            for (let i = 0; i < (a.double ? 2 : 1); i++) {
              await sleep(30)
              mouse(x, y, b)
              await sleep(30)
              mouse(x, y, 0)
            }
            break
          }
          case 'drag': {
            const [x, y] = at(a.x, a.y)
            const [tx, ty] = at(a.to_x, a.to_y)
            mouse(x, y, 0)
            await sleep(30)
            mouse(x, y, 1)
            for (let i = 1; i <= 10; i++) {
              await sleep(20)
              mouse(Math.round(x + ((tx - x) * i) / 10), Math.round(y + ((ty - y) * i) / 10), 1)
            }
            mouse(tx, ty, 0)
            break
          }
          case 'scroll': {
            const [x, y] = a.x != null ? at(a.x, a.y) : [Math.round(d.display.width / 2), Math.round(d.display.height / 2)]
            const b = a.direction === 'up' ? 8 : 16
            for (let i = 0; i < Math.min(20, Number(a.amount) || 3); i++) {
              mouse(x, y, b)
              mouse(x, y, 0)
              await sleep(20)
            }
            break
          }
          case 'type': {
            for (const ch of [...String(a.text ?? '')].slice(0, 2000)) {
              const sym = charKeysym(ch)
              key(sym, true)
              key(sym, false)
              await sleep(8)
            }
            break
          }
          case 'key': {
            const c = parseChord(a.keys)
            if (c.error) return { error: c.error }
            for (const s of c.syms) key(s, true)
            await sleep(40)
            for (const s of [...c.syms].reverse()) key(s, false)
            break
          }
          case 'wait':
            await sleep(Math.min(5000, Math.max(0, Number(a.ms) || 500)))
            break
          default:
            return { error: `Unknown action "${a.type}".` }
        }
      }
      audit?.log('remote-input', { device: record.name, protocol: d.protocol, by: identity, actions: describeActions(actions) })
      sessions.touch(d.session.id)
      await sleep(600)
      const shot = await capture(d)
      return { shot, desktop: d }
    },

    stop(record, reason = 'disconnected by request') {
      const d = desktops.get(record.id)
      if (!d) return { error: `There is no remote desktop open with ${record.name}.` }
      endDesktop(d, reason)
      return { ok: true }
    },

    stopAll() {
      for (const d of [...desktops.values()]) endDesktop(d, 'MERV is shutting down')
    },

    /** A one-time pass for the user's browser to watch (and maybe drive) this desktop. */
    ticket(record, { control = false, by = null } = {}) {
      const d = desktops.get(record.id)
      if (!d) return null
      for (const [t, v] of tickets) if (v.exp < Date.now()) tickets.delete(t)
      const t = randomBytes(24).toString('base64url')
      // Bound to whoever asked: a ticket that leaks is no use to anyone else.
      tickets.set(t, { deviceId: record.id, control, by, exp: Date.now() + 60_000 })
      return t
    },

    /** Room for another viewer on this desktop? */
    viewerRoom(record) {
      const d = desktops.get(record?.id)
      return !d || d.viewers.size < maxViewers
    },

    /**
     * The browser end of a live view (guacamole-common-js's WebSocketTunnel).
     * A ticket joins the existing connection as a second user; guacd sends
     * it the screen and from then on every instruction is relayed as is.
     */
    async attachViewer(ws, ticket, { width = 1280, height = 800, by = null } = {}) {
      const close = (code, status) => {
        try {
          ws.close(code, String(status))
        } catch {}
      }
      const t = tickets.get(ticket)
      tickets.delete(ticket)
      if (!t || t.exp < Date.now() || (t.by ?? null) !== (by ?? null)) return close(4401, 769) // CLIENT_UNAUTHORIZED
      const d = desktops.get(t.deviceId)
      if (!d || d.ended) return close(4404, 516) // RESOURCE_NOT_FOUND
      if (d.viewers.size >= maxViewers) return close(4429, 797) // CLIENT_TOO_MANY
      const join = connection()
      const viewer = {
        close: (reason) => {
          join.close(reason)
          close(1000, 0)
        },
      }
      let out = []
      let flush = null
      join.on('instruction', (o, a) => {
        out.push(encode(o, ...a))
        flush ??= setImmediate(() => {
          flush = null
          if (ws.readyState === 1) ws.send(out.join(''))
          out = []
        })
      })
      join.on('close', () => {
        d.viewers.delete(viewer)
        close(1000, 0)
      })
      try {
        await join.open({
          select: d.conn.id,
          params: { 'read-only': t.control ? '' : 'true' },
          width: Math.min(4096, Math.max(320, width | 0)),
          height: Math.min(4096, Math.max(240, height | 0)),
        })
      } catch (err) {
        return close(4502, 515) // UPSTREAM_ERROR
      }
      d.viewers.add(viewer)
      audit?.log('live-view', { device: d.name, protocol: d.protocol, control: t.control, by: t.by ?? 'the Core itself' })
      ws.send(encode('', randomUUID()))
      const parser = makeParser((o, a) => {
        if (o === '') {
          if (a[0] === 'ping') ws.send(encode('', 'ping', a[1] ?? ''))
          return
        }
        if (!t.control && (o === 'mouse' || o === 'key' || o === 'clipboard' || o === 'file' || o === 'pipe' || o === 'blob')) return
        if (o === 'disconnect') return viewer.close('viewer left')
        // Someone using it is activity; a view left open on a screen is not,
        // so the session still closes after the idle timeout.
        if (o === 'mouse' || o === 'key') sessions.touch(d.session.id)
        join.send(o, ...a)
      })
      ws.on('message', (data) => {
        try {
          parser.push(String(data))
        } catch {
          viewer.close('bad data from the viewer')
        }
      })
      ws.on('close', () => {
        d.viewers.delete(viewer)
        join.close('viewer left')
      })
    },
  }
}
