import { Socket } from 'node:net'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'

/**
 * The Guacamole protocol, for talking to guacd: Apache Guacamole's proxy
 * daemon, which speaks RDP and VNC to the remote computer and the Guacamole
 * protocol to us. MERV does not implement RDP or VNC; guacd does.
 *
 * An instruction is a list of elements, each "<length>.<value>", joined by
 * commas and ended by a semicolon: `4.size,1.0,4.1024,3.768;`. Lengths count
 * Unicode code points, not bytes and not UTF-16 units.
 */

const cpLength = (s) => {
  let n = 0
  for (const _ of s) n++
  return n
}

export function encode(opcode, ...args) {
  return [opcode, ...args].map((v) => {
    const s = String(v ?? '')
    return `${cpLength(s)}.${s}`
  }).join(',') + ';'
}

/**
 * A streaming parser: feed it text as it arrives, in any pieces, and it
 * calls `onInstruction(opcode, args)` for each whole instruction.
 */
export function makeParser(onInstruction, { maxElement = 8 * 1024 * 1024 } = {}) {
  let buf = ''
  let elements = []
  return {
    push(text) {
      buf += text
      let i = 0
      for (;;) {
        const dot = buf.indexOf('.', i)
        if (dot === -1) break
        const lenText = buf.slice(i, dot)
        if (!/^\d{1,10}$/.test(lenText)) throw new Error(`Bad Guacamole element length "${lenText.slice(0, 20)}"`)
        const len = Number(lenText)
        if (len > maxElement) throw new Error('Guacamole element too long')
        // Walk `len` code points from after the dot.
        let j = dot + 1
        let n = 0
        while (n < len && j < buf.length) {
          const c = buf.charCodeAt(j)
          j += c >= 0xd800 && c <= 0xdbff && j + 1 < buf.length ? 2 : 1
          n++
        }
        if (n < len || j >= buf.length) break // need more text (and the terminator)
        const value = buf.slice(dot + 1, j)
        const term = buf[j]
        if (term !== ',' && term !== ';') throw new Error('Bad Guacamole terminator')
        elements.push(value)
        i = j + 1
        if (term === ';') {
          const [opcode, ...args] = elements
          elements = []
          onInstruction(opcode, args)
        }
      }
      buf = buf.slice(i)
    },
  }
}

const GUACD_HOST = process.env.MERV_GUACD_HOST?.trim() || '127.0.0.1'
const GUACD_PORT = Number(process.env.MERV_GUACD_PORT) || 4822

/**
 * One connection to guacd. `open()` does the handshake: select the protocol
 * (or an existing connection id, to join it), answer its argument list with
 * our values, and wait for `ready`. After that it emits 'instruction'
 * (opcode, args) and 'close' (reason).
 */
export class GuacdConnection extends EventEmitter {
  constructor({ host = GUACD_HOST, port = GUACD_PORT, socketFactory = () => new Socket() } = {}) {
    super()
    this.host = host
    this.port = port
    this.socketFactory = socketFactory
    this.id = null
    this.closed = false
    this.lastReceived = Date.now()
  }

  /**
   * @param {{ select: string, params: Record<string, string>, width?: number, height?: number, dpi?: number,
   *   images?: string[], timezone?: string, timeoutMs?: number }} opts
   */
  open({ select, params, width = 1280, height = 800, dpi = 96, images = ['image/png', 'image/jpeg', 'image/webp'], timezone, timeoutMs = 15_000 }) {
    return new Promise((resolve, reject) => {
      const sock = this.socketFactory()
      this.sock = sock
      const decoder = new StringDecoder('utf8')
      let stage = 'args'
      const fail = (err) => {
        if (stage === 'done') return
        stage = 'done'
        clearTimeout(timer)
        sock.destroy()
        reject(err)
      }
      const timer = setTimeout(() => fail(new Error('guacd did not finish the handshake in time')), timeoutMs)
      const parser = makeParser((opcode, args) => {
        this.lastReceived = Date.now()
        if (stage === 'args') {
          if (opcode === 'error') return fail(new Error(args[0] || 'guacd refused the connection'))
          if (opcode !== 'args') return fail(new Error(`guacd sent ${opcode} instead of args`))
          // The first "argument" of a versioned guacd is its protocol version.
          // MERV answers 1.1.0, the version whose instructions it handles, so a
          // newer guacd keeps to those (no credential prompts mid-session).
          const values = args.map((a) => (/^VERSION_\d+_\d+_\d+$/.test(a) ? 'VERSION_1_1_0' : params[a] ?? ''))
          this.send('size', width, height, dpi)
          this.send('audio')
          this.send('video')
          this.send('image', ...images)
          if (args[0]?.startsWith('VERSION_')) this.send('timezone', timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC')
          this.send('connect', ...values)
          stage = 'ready'
          return
        }
        if (stage === 'ready') {
          if (opcode === 'error') return fail(new Error(args[0] || 'The remote desktop refused the connection'))
          if (opcode === 'ready') {
            this.id = args[0]
            stage = 'done'
            clearTimeout(timer)
            resolve(this)
            return
          }
          // Anything else before ready is unexpected but harmless.
          return
        }
        this.emit('instruction', opcode, args)
      })
      sock.on('data', (d) => {
        try {
          parser.push(decoder.write(d))
        } catch (err) {
          this.close(`protocol error: ${err.message}`)
          fail(err)
        }
      })
      sock.on('error', (/** @type {NodeJS.ErrnoException} */ err) => {
        if (stage !== 'done') fail(new Error(err.code === 'ECONNREFUSED' ? 'guacd is not running on the Core (merv-core desktop setup)' : err.message))
        else this.close(err.message)
      })
      sock.on('close', () => {
        if (stage !== 'done') fail(new Error('guacd closed the connection during the handshake'))
        else this.close('closed')
      })
      sock.connect(this.port, this.host, () => this.send('select', select))
    })
  }

  send(opcode, ...args) {
    if (this.closed || !this.sock || this.sock.destroyed) return false
    return this.sock.write(encode(opcode, ...args))
  }

  /** Raw, already-encoded instructions (from a relay). */
  sendRaw(text) {
    if (this.closed || !this.sock || this.sock.destroyed) return false
    return this.sock.write(text)
  }

  close(reason = 'closed') {
    if (this.closed) return
    this.closed = true
    try {
      this.sock?.write(encode('disconnect'))
    } catch {}
    this.sock?.end()
    setTimeout(() => this.sock?.destroy(), 500).unref?.()
    this.emit('close', reason)
  }
}

/** X11 keysyms for the names people (and models) use. */
export const KEYSYM = Object.freeze({
  backspace: 0xff08, tab: 0xff09, enter: 0xff0d, return: 0xff0d, escape: 0xff1b, esc: 0xff1b, delete: 0xffff, del: 0xffff,
  home: 0xff50, left: 0xff51, up: 0xff52, right: 0xff53, down: 0xff54, pageup: 0xff55, pagedown: 0xff56, end: 0xff57,
  insert: 0xff63, space: 0x20,
  shift: 0xffe1, ctrl: 0xffe3, control: 0xffe3, alt: 0xffe9, option: 0xffe9, meta: 0xffe7,
  win: 0xffeb, windows: 0xffeb, super: 0xffeb, cmd: 0xffeb, command: 0xffeb, altgr: 0xfe03,
  f1: 0xffbe, f2: 0xffbf, f3: 0xffc0, f4: 0xffc1, f5: 0xffc2, f6: 0xffc3, f7: 0xffc4, f8: 0xffc5, f9: 0xffc6, f10: 0xffc7, f11: 0xffc8, f12: 0xffc9,
  printscreen: 0xff61, menu: 0xff67,
})

/** The keysym that types one character. */
export function charKeysym(ch) {
  const cp = ch.codePointAt(0)
  if (ch === '\n' || ch === '\r') return KEYSYM.enter
  if (ch === '\t') return KEYSYM.tab
  if (ch === '\b') return KEYSYM.backspace
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp
  return 0x01000000 | cp
}

/** "ctrl+alt+delete" → keysyms, or an error naming the key it didn't know. */
export function parseChord(chord) {
  const parts = String(chord ?? '')
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
  if (!parts.length) return { error: 'No keys given.' }
  const syms = []
  for (const p of parts) {
    if (KEYSYM[p] !== undefined) syms.push(KEYSYM[p])
    else if ([...p].length === 1) syms.push(charKeysym(p))
    else return { error: `Unknown key "${p}".` }
  }
  return { syms }
}
