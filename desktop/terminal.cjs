/**
 * A terminal on this computer, for the Terminal app on any of your MERV
 * screens (the phone included), relayed through MERV Core over this app's own
 * socket (bridge/server.mjs, bridge/terminal.mjs).
 *
 * Off unless you turn it on here: tray menu, "Let MERV open a terminal here".
 * MERV Core also has to allow actions, and the person opening it has to be
 * allowed to manage computers. The shell runs as you, so whoever opens it can
 * do what you can; the pointer says so on this screen whenever one opens.
 * Nothing typed or shown is written down here.
 */

const { spawn } = require('node:child_process')
const os = require('node:os')
const { StringDecoder } = require('node:string_decoder')

const MAX_OPEN = 3
const MAX_INPUT = 64 * 1024

/** A login shell. `script` gives it a real terminal on Linux and macOS. */
function shellCommand(cols, rows, platform = process.platform, env = process.env) {
  const c = Math.max(20, Math.min(400, Math.floor(Number(cols) || 100)))
  const r = Math.max(5, Math.min(200, Math.floor(Number(rows) || 30)))
  const shellEnv = { ...env, TERM: 'xterm-256color', COLUMNS: String(c), LINES: String(r) }
  if (platform === 'win32') return { bin: 'powershell.exe', args: ['-NoLogo'], env: shellEnv }
  const sh = /^\/[\w/.-]+$/.test(env.SHELL ?? '') ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
  if (platform === 'darwin') return { bin: 'script', args: ['-q', '/dev/null', sh, '-l'], env: shellEnv }
  return { bin: 'script', args: ['-qfec', `stty cols ${c} rows ${r} 2>/dev/null; exec ${sh} -l`, '/dev/null'], env: shellEnv }
}

/**
 * @param send   (channel, ...args) => void, to the page
 * @param notice (label) => void, a line on this screen
 */
function makeTerminalHost(send, notice = /** @type {(label: string) => void} */ (() => {})) {
  const open = new Map()

  return {
    open(tid, cols, rows) {
      if (typeof tid !== 'string' || !/^[\w-]{8,64}$/.test(tid)) return
      if (open.size >= MAX_OPEN) {
        send('term:end', tid, 'too many terminals open on this computer', 1)
        return
      }
      const cmd = shellCommand(cols, rows)
      let child
      try {
        child = spawn(cmd.bin, cmd.args, { env: cmd.env, cwd: os.homedir(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      } catch {
        send('term:end', tid, 'failed to start', 1)
        return
      }
      open.set(tid, child)
      notice('Terminal opened by MERV')
      console.log('[merv] terminal opened')
      const out = new StringDecoder('utf8')
      const err = new StringDecoder('utf8')
      child.stdout.on('data', (b) => send('term:data', tid, out.write(b)))
      child.stderr.on('data', (b) => send('term:data', tid, err.write(b)))
      const end = (why, code) => {
        if (!open.delete(tid)) return
        console.log('[merv] terminal closed')
        send('term:end', tid, why, code ?? 0)
      }
      child.on('error', () => end('failed to start', 1))
      child.on('close', (code) => end('shell exited', code))
    },
    write(tid, d) {
      const child = open.get(tid)
      if (child && typeof d === 'string' && d.length <= MAX_INPUT && child.stdin.writable) child.stdin.write(d)
    },
    close(tid) {
      const child = open.get(tid)
      if (!child) return
      open.delete(tid)
      try {
        child.kill()
      } catch {}
    },
    closeAll() {
      for (const child of open.values()) {
        try {
          child.kill()
        } catch {}
      }
      open.clear()
    },
  }
}

module.exports = { makeTerminalHost, shellCommand }
