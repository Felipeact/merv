import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { userInfo } from 'node:os'

const whoami = () => {
  try {
    return userInfo().username
  } catch {
    return process.env.USER || process.env.USERNAME || 'merv'
  }
}

/**
 * The Terminal app: a shell, typed into by the person at the screen. Three
 * kinds of computer:
 *
 *   - an enrolled computer, over SSH (below);
 *   - MERV Core itself: a login shell on the Core, as the user the service
 *     runs as (`localShell`);
 *   - a computer with the MERV desktop app open, relayed over that app's own
 *     socket, and only when its owner turned "Terminal" on in the app's tray
 *     menu (off by default; desktop/terminal.cjs).
 *
 * All three need actions on, the same ticket and the same manager check on
 * the socket, and are audited the same way.
 *
 * It is the same SSH that MERV's own commands use (remote-access.mjs): MERV
 * Core's key, the host key pinned at enrollment, and the session's control
 * connection, so it is listed with the other sessions and closes with them.
 * Only for computers enrolled with command access, and only while the Core
 * allows actions (`merv-core actions on`).
 *
 * The page asks for a one-time ticket (POST /net/terminal) and opens the
 * socket with it; the ticket is bound to whoever asked and lasts a minute.
 * The audit log records who opened a terminal on which computer and when it
 * closed, never what was typed or shown: a terminal is where passwords get
 * typed.
 */

const MAX_TERMINALS = 4
const TICKET_MS = 60_000
const MAX_INPUT = 64 * 1024

/**
 * A login shell on this machine, with a terminal of its own.
 *
 * Node has no pseudo-terminal without a native module, so `script` (part of
 * every Linux and macOS install) provides one: without it, interactive
 * programs (sudo's prompt, top, vim) refuse to run. Windows has no `script`;
 * PowerShell over plain pipes works for ordinary commands.
 */
export function localShell({ cols = 100, rows = 30, platform = process.platform, env = process.env } = {}) {
  const c = Math.max(20, Math.min(400, Math.floor(cols)))
  const r = Math.max(5, Math.min(200, Math.floor(rows)))
  const shellEnv = { ...env, TERM: 'xterm-256color', COLUMNS: String(c), LINES: String(r) }
  if (platform === 'win32') return { bin: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], env: shellEnv }
  const sh = /^\/[\w/.-]+$/.test(env.SHELL ?? '') ? env.SHELL : '/bin/bash'
  if (platform === 'darwin') return { bin: 'script', args: ['-q', '/dev/null', sh, '-l'], env: shellEnv }
  return { bin: 'script', args: ['-qfec', `stty cols ${c} rows ${r} 2>/dev/null; exec ${sh} -l`, '/dev/null'], env: shellEnv }
}

/** A child process as a terminal: text out, text in, an end. */
function pipeChild(child) {
  const out = new StringDecoder('utf8')
  const err = new StringDecoder('utf8')
  /** @type {(text: string) => void} */
  let data = () => {}
  /** @type {(why: string, code?: number) => void} */
  let done = () => {}
  child.stdout.on('data', (b) => data(out.write(b)))
  child.stderr.on('data', (b) => data(err.write(b)))
  child.on('error', () => done('failed to start'))
  child.on('close', (code) => done('shell exited', code))
  return {
    onData: (fn) => (data = fn),
    onEnd: (fn) => (done = fn),
    write: (d) => child.stdin.writable && child.stdin.write(d),
    kill: () => child.kill(),
  }
}

export function makeTerminals({ access, sessions, audit, allowWrites = false, spawnFn = spawn, bin = 'ssh', coreName = 'MERV Core' }) {
  const tickets = new Map()
  const open = new Set()

  const refuse = () => {
    if (!allowWrites) return { error: 'The Terminal needs actions on. Turn them on on the Core with: merv-core actions on' }
    if (open.size >= MAX_TERMINALS) return { error: `There are already ${MAX_TERMINALS} terminals open. Close one first.` }
    return null
  }
  const issue = (v) => {
    for (const [t, x] of tickets) if (x.exp < Date.now()) tickets.delete(t)
    const t = randomBytes(24).toString('base64url')
    tickets.set(t, { ...v, exp: Date.now() + TICKET_MS })
    return t
  }

  return {
    get count() {
      return open.size
    },

    /** A one-time pass for the page's terminal. */
    async ticket(record, { by = null, cols = 100, rows = 30, who = 'the Terminal app' } = {}) {
      const no = refuse()
      if (no) return no
      const s = await access.shellArgs(record, { cols, rows, identity: who })
      if (s.error) return s
      const t = issue({ name: record.name, by, session: s.session, start: () => pipeChild(spawnFn(bin, s.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })) })
      return { ticket: t, device: record.name, user: s.computer.ssh.user, platform: s.computer.platform ?? null }
    },

    /** A shell on MERV Core itself. */
    coreTicket({ by = null, cols = 100, rows = 30 } = {}) {
      const no = refuse()
      if (no) return no
      const sh = localShell({ cols, rows })
      const t = issue({ name: coreName, by, session: null, start: () => pipeChild(spawnFn(sh.bin, sh.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: sh.env, cwd: process.env.HOME || undefined })) })
      return { ticket: t, device: coreName, user: whoami(), platform: process.platform }
    },

    /**
     * A shell on a computer with the MERV app open, through that app.
     * `device` is from devices.mjs, with its socket's `term` relay.
     */
    deviceTicket(device, { by = null, cols = 100, rows = 30 } = {}) {
      const no = refuse()
      if (no) return no
      if (!device?.term) return { error: `${device?.name ?? 'That computer'} has a MERV app too old for the Terminal. Update it.` }
      if (!device.terminal) return { error: `The Terminal is off on ${device.name}. Turn it on there, in the MERV tray menu (Let MERV open a terminal here).` }
      const t = issue({ name: device.name, by, session: null, start: () => device.term.open({ cols, rows }) })
      return { ticket: t, device: device.name, user: 'you', platform: device.platform || null }
    },

    /** The page's end: what it types goes in, what the shell prints comes back. */
    attach(ws, ticket, { by = null } = {}) {
      const t = tickets.get(ticket)
      tickets.delete(ticket)
      if (!t || t.exp < Date.now() || (t.by ?? null) !== (by ?? null)) {
        try {
          ws.close(4401, 'This terminal pass has expired. Open the terminal again.')
        } catch {}
        return
      }
      const started = Date.now()
      const child = t.start()
      const term = { child }
      open.add(term)
      audit?.log('terminal-open', { device: t.name, by: by ?? undefined })
      const send = (text) => {
        if (text && ws.readyState === 1) ws.send(text)
      }
      const touch = () => t.session && sessions.touch?.(t.session.id)
      child.onData((text) => {
        send(text)
        touch()
      })
      let ended = false
      const end = (why) => {
        if (ended) return
        ended = true
        open.delete(term)
        audit?.log('terminal-close', { device: t.name, ms: Date.now() - started, why })
        try {
          child.kill()
        } catch {}
        try {
          if (ws.readyState === 1) ws.close(1000, why.slice(0, 120))
        } catch {}
      }
      child.onEnd((why, code) => {
        send(`\r\n[MERV] The session on ${t.name} ended${code ? ` (exit ${code})` : ''}${why === 'failed to start' ? ' (it could not start)' : ''}.\r\n`)
        end(why)
      })
      ws.on('message', (data, isBinary) => {
        let msg
        try {
          msg = JSON.parse(isBinary ? Buffer.from(data).toString('utf8') : String(data))
        } catch {
          return
        }
        if (typeof msg?.d === 'string' && msg.d.length <= MAX_INPUT) {
          child.write(msg.d)
          touch()
        }
      })
      ws.on('close', () => end('closed by the page'))
    },

    stopAll() {
      for (const term of [...open]) {
        try {
          term.child.kill()
        } catch {}
      }
      open.clear()
    },
  }
}
