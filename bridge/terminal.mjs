import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'

/**
 * The Terminal app: a shell on an enrolled computer, typed into by the person
 * at the screen.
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

export function makeTerminals({ access, sessions, audit, allowWrites = false, spawnFn = spawn, bin = 'ssh' }) {
  const tickets = new Map()
  const open = new Set()

  return {
    get count() {
      return open.size
    },

    /** A one-time pass for the page's terminal. */
    async ticket(record, { by = null, cols = 100, rows = 30, who = 'the Terminal app' } = {}) {
      if (!allowWrites) {
        return { error: 'The Terminal needs actions on. Turn them on on the Core with: merv-core actions on' }
      }
      if (open.size >= MAX_TERMINALS) return { error: `There are already ${MAX_TERMINALS} terminals open. Close one first.` }
      const s = await access.shellArgs(record, { cols, rows, identity: who })
      if (s.error) return s
      for (const [t, v] of tickets) if (v.exp < Date.now()) tickets.delete(t)
      const t = randomBytes(24).toString('base64url')
      tickets.set(t, { record, args: s.args, session: s.session, by, exp: Date.now() + TICKET_MS })
      return { ticket: t, device: record.name, user: s.computer.ssh.user, platform: s.computer.platform ?? null }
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
      const child = spawnFn(bin, t.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      const term = { child }
      open.add(term)
      audit?.log('terminal-open', { device: t.record.name, by: by ?? undefined })
      const out = new StringDecoder('utf8')
      const err = new StringDecoder('utf8')
      const send = (text) => {
        if (text && ws.readyState === 1) ws.send(text)
      }
      child.stdout.on('data', (b) => {
        send(out.write(b))
        sessions.touch?.(t.session.id)
      })
      child.stderr.on('data', (b) => send(err.write(b)))
      let ended = false
      const end = (why) => {
        if (ended) return
        ended = true
        open.delete(term)
        audit?.log('terminal-close', { device: t.record.name, ms: Date.now() - started, why })
        try {
          child.kill()
        } catch {}
        try {
          if (ws.readyState === 1) ws.close(1000, why.slice(0, 120))
        } catch {}
      }
      child.on('error', (e) => {
        send(`\r\n[MERV] Could not start ssh: ${e.message}\r\n`)
        end('ssh failed to start')
      })
      child.on('close', (code) => {
        send(`\r\n[MERV] The session on ${t.record.name} ended${code ? ` (exit ${code})` : ''}.\r\n`)
        end('shell exited')
      })
      ws.on('message', (data, isBinary) => {
        let msg
        try {
          msg = JSON.parse(isBinary ? Buffer.from(data).toString('utf8') : String(data))
        } catch {
          return
        }
        if (typeof msg?.d === 'string' && msg.d.length <= MAX_INPUT && child.stdin.writable) {
          child.stdin.write(msg.d)
          sessions.touch?.(t.session.id)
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
