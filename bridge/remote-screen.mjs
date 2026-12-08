import { createCanvas, loadImage } from '@napi-rs/canvas'

/**
 * A headless Guacamole display: it follows guacd's drawing instructions on
 * canvases in the Core, so MERV can take a screenshot of a remote desktop
 * without a browser. It draws what guacd sends, nothing more (no audio, no
 * video streams).
 *
 * Layers: 0 is the screen; positive numbers are visible layers on top of
 * it; negative numbers are off-screen buffers.
 */

// The channel mask of a drawing instruction, as a canvas composite operation.
const COMPOSITE = {
  0x1: 'destination-in',
  0x2: 'destination-out',
  0x4: 'source-in',
  0x6: 'source-atop',
  0x8: 'source-out',
  0x9: 'destination-atop',
  0xa: 'xor',
  0xb: 'destination-over',
  0xc: 'copy',
  0xe: 'source-over',
  0xf: 'lighter',
}
const op = (mask) => COMPOSITE[Number(mask)] ?? 'source-over'

/**
 * Draw with a composite operation, kept inside the rectangle being drawn:
 * several canvas operations ('copy', 'source-in', …) otherwise clear the
 * whole canvas outside what was drawn, where Guacamole means the rectangle.
 */
function within(ctx, mask, rects, draw) {
  ctx.save()
  ctx.beginPath()
  for (const [x, y, w, h] of rects) ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.globalCompositeOperation = op(mask)
  draw()
  ctx.restore()
}

const MAX_SIDE = 8192

export class HeadlessDisplay {
  /** @param {{ send: (opcode: string, ...args: any[]) => void, onFrame?: () => void, onClipboard?: (text: string) => void }} io */
  constructor({ send, onFrame = () => {}, onClipboard = () => {} }) {
    this.send = send
    this.onFrame = onFrame
    this.onClipboard = onClipboard
    /** @type {Map<number, { canvas: any, ctx: any, x: number, y: number, z: number, parent: number, alpha: number, path: number[][] }>} */
    this.layers = new Map()
    this.streams = new Map()
    this.queue = Promise.resolve()
    this.frames = 0
    this.lastFrameAt = 0
    this.errors = 0
    this.layer(0)
  }

  layer(i, { create = true } = {}) {
    i = Number(i)
    let l = this.layers.get(i)
    if (!l && create) {
      const canvas = createCanvas(i === 0 ? 1 : 64, i === 0 ? 1 : 64)
      l = { canvas, ctx: canvas.getContext('2d'), x: 0, y: 0, z: 0, parent: 0, alpha: 255, path: [] }
      this.layers.set(i, l)
    }
    return l
  }

  get width() {
    return this.layer(0).canvas.width
  }
  get height() {
    return this.layer(0).canvas.height
  }

  resize(i, w, h) {
    const l = this.layer(i)
    w = Math.max(1, Math.min(MAX_SIDE, Number(w) | 0))
    h = Math.max(1, Math.min(MAX_SIDE, Number(h) | 0))
    if (l.canvas.width === w && l.canvas.height === h) return
    const old = l.canvas
    const canvas = createCanvas(w, h)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(old, 0, 0)
    l.canvas = canvas
    l.ctx = ctx
  }

  /** Drawing happens in order, even when an image takes a moment to decode. */
  enqueue(fn) {
    this.queue = this.queue.then(fn).catch(() => {
      this.errors++
    })
    return this.queue
  }

  /** Feed one instruction from guacd. Returns true if the display used it. */
  handle(opcode, a) {
    switch (opcode) {
      case 'size':
        this.enqueue(() => this.resize(a[0], a[1], a[2]))
        return true
      case 'img': {
        const [stream, mask, layer, mimetype, x, y] = a
        this.streams.set(stream, { kind: 'img', chunks: [], mask, layer, mimetype, x: Number(x), y: Number(y) })
        return true
      }
      case 'png': {
        // Guacamole 0.9-style one-shot image.
        const [mask, layer, x, y, data] = a
        const buf = Buffer.from(data, 'base64')
        this.enqueue(() => this.drawImage(buf, { mask, layer, x: Number(x), y: Number(y) }))
        return true
      }
      case 'clipboard':
        this.streams.set(a[0], { kind: 'clipboard', chunks: [], mimetype: a[1] })
        return true
      case 'blob': {
        const s = this.streams.get(a[0])
        if (s) s.chunks.push(Buffer.from(a[1] ?? '', 'base64'))
        // Ask for more whatever the stream is, or guacd waits for us.
        this.send('ack', a[0], 'OK', 0)
        return true
      }
      case 'end': {
        const s = this.streams.get(a[0])
        this.streams.delete(a[0])
        if (!s) return true
        const buf = Buffer.concat(s.chunks)
        if (s.kind === 'img') this.enqueue(() => this.drawImage(buf, s))
        else if (s.kind === 'clipboard' && /^text\//.test(s.mimetype)) this.onClipboard(buf.toString('utf8'))
        return true
      }
      case 'copy': {
        const [src, sx, sy, w, h, mask, dst, dx, dy] = a
        this.enqueue(() => this.copy(src, +sx, +sy, +w, +h, mask, dst, +dx, +dy))
        return true
      }
      case 'transfer': {
        const [src, fn, sx, sy, w, h, dst, dx, dy] = a
        // 0x3 is plain copy, all VNC and RDP really use; others are rare raster ops.
        if (Number(fn) === 0x3) this.enqueue(() => this.copy(src, +sx, +sy, +w, +h, 0xc, dst, +dx, +dy))
        return true
      }
      case 'rect': {
        const [layer, x, y, w, h] = a.map(Number)
        this.enqueue(() => this.layer(layer).path.push([x, y, w, h]))
        return true
      }
      case 'cfill': {
        const [mask, layer, r, g, b, alpha] = a
        this.enqueue(() => this.fill(layer, mask, `rgba(${+r},${+g},${+b},${+alpha / 255})`))
        return true
      }
      case 'reset':
      case 'clip':
      case 'push':
      case 'pop':
      case 'identity':
      case 'transform':
        return true
      case 'move': {
        const [layer, parent, x, y, z] = a.map(Number)
        this.enqueue(() => Object.assign(this.layer(layer), { parent, x, y, z }))
        return true
      }
      case 'shade': {
        const [layer, alpha] = a.map(Number)
        this.enqueue(() => (this.layer(layer).alpha = alpha))
        return true
      }
      case 'dispose':
        this.enqueue(() => {
          if (Number(a[0]) !== 0) this.layers.delete(Number(a[0]))
        })
        return true
      case 'sync':
        // Answer once everything before it is drawn: that's guacd's flow control.
        this.enqueue(() => {
          this.frames++
          this.lastFrameAt = Date.now()
          this.send('sync', a[0])
          this.onFrame()
        })
        return true
      case 'cursor':
      case 'nop':
      case 'mouse':
      case 'name':
        return true
      default:
        return false
    }
  }

  async drawImage(buf, { mask, layer, x, y }) {
    if (!buf.length) return
    const img = await loadImage(buf)
    const l = this.layer(layer)
    within(l.ctx, mask, [[x, y, img.width, img.height]], () => l.ctx.drawImage(img, x, y))
  }

  copy(src, sx, sy, w, h, mask, dst, dx, dy) {
    if (w <= 0 || h <= 0) return
    const from = this.layer(src)
    const to = this.layer(dst)
    let image = from.canvas
    if (from === to) {
      // Overlapping copy inside one layer (scrolling): go through a scratch canvas.
      image = createCanvas(w, h)
      image.getContext('2d').drawImage(from.canvas, sx, sy, w, h, 0, 0, w, h)
      sx = 0
      sy = 0
    }
    within(to.ctx, mask, [[dx, dy, w, h]], () => to.ctx.drawImage(image, sx, sy, w, h, dx, dy, w, h))
  }

  fill(layer, mask, color) {
    const l = this.layer(layer)
    within(l.ctx, mask, l.path, () => {
      l.ctx.fillStyle = color
      l.ctx.fillRect(0, 0, l.canvas.width, l.canvas.height)
    })
    l.path = []
  }

  /** Wait for everything received so far to be drawn. */
  settle() {
    return this.queue
  }

  /**
   * The screen as an image: layer 0 with the visible layers on top.
   * @returns {Promise<{ data: Buffer, mimeType: string, width: number, height: number, sourceWidth: number, sourceHeight: number }>}
   */
  async snapshot({ maxWidth = 1600, format = 'jpeg', quality = 80 } = {}) {
    await this.settle()
    const base = this.layer(0).canvas
    const scale = Math.min(1, maxWidth / base.width)
    const w = Math.max(1, Math.round(base.width * scale))
    const h = Math.max(1, Math.round(base.height * scale))
    const out = createCanvas(w, h)
    const ctx = out.getContext('2d')
    ctx.scale(scale, scale)
    const draw = (id, ox, oy, depth) => {
      const l = this.layers.get(id)
      if (!l || depth > 16) return
      ctx.globalAlpha = l.alpha / 255
      ctx.drawImage(l.canvas, ox, oy)
      const kids = [...this.layers.entries()].filter(([k, c]) => k > 0 && k !== id && c.parent === id).sort((p, q) => p[1].z - q[1].z)
      for (const [k, c] of kids) draw(k, ox + c.x, oy + c.y, depth + 1)
    }
    draw(0, 0, 0, 0)
    const data = format === 'png' ? await out.encode('png') : await out.encode('jpeg', quality)
    return { data, mimeType: format === 'png' ? 'image/png' : 'image/jpeg', width: w, height: h, sourceWidth: base.width, sourceHeight: base.height }
  }
}
