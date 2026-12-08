import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import { proxyError, requestOnce, vetTarget, PROXY_UA } from './net.mjs'

/**
 * MervWeb's script-running view: a real Chromium, for the pages that are
 * nothing without their JavaScript (maps, GitHub, sign-ins). Off unless
 * `merv-core browser setup` was run, which starts it in a container and sets
 * MERV_WEB_BROWSER to its address.
 *
 * What the screen gets is a picture of the page, and what it sends back is
 * where you clicked and what you typed. The page itself never reaches the
 * screen's own browser, so nothing on it can touch MERV's interface.
 *
 * The container has no network of its own (a Docker network marked internal).
 * Every request the page makes is handed to this file instead, and fetched
 * here through the same guard as every other fetch of the bridge's: public
 * http(s) addresses only, checked again after DNS, so a page cannot reach the
 * bridge, the router or anything else on the home network. What cannot be
 * handed over this way (WebSockets, WebRTC) simply has nowhere to go.
 *
 * Nothing typed is logged. A session is its own throwaway browser profile,
 * closed after ten idle minutes.
 */

const IDLE_MS = 10 * 60_000
const MAX_SESSIONS = 2
const MAX_BODY = 25 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 20_000
const SETTLE_MS = 700
const KEYS = new Set([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown',
])
// Hop-by-hop, and what we undo ourselves (the body arrives decoded).
const DROP_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'upgrade', 'proxy-connection'])

/** The Playwright client: the one merv-core installed next to MERV's data, or one on this machine. */
async function loadClient(home) {
  const installed = join(home, 'browser-client', 'node_modules', 'playwright-core')
  if (existsSync(installed)) return createRequire(join(home, 'browser-client', 'package.json'))('playwright-core')
  const here = createRequire(import.meta.url)
  for (const name of ['playwright-core', 'playwright']) {
    try {
      return here(name)
    } catch {
      /* next */
    }
  }
  throw proxyError(503, 'the browser client is not installed (merv-core browser setup)')
}

function decode(body, encoding) {
  const e = String(encoding ?? '').toLowerCase().trim()
  try {
    if (e === 'gzip' || e === 'x-gzip') return gunzipSync(body)
    if (e === 'br') return brotliDecompressSync(body)
    if (e === 'deflate') return inflateSync(body)
  } catch {
    /* sent as-is */
  }
  return body
}

/**
 * One request of the page's, made here: vetted, guarded, size-capped. Never
 * follows a redirect itself; the browser does, and each hop comes back here.
 */
export async function fetchForPage({ url, method, headers, body }) {
  const target = vetTarget(url)
  const out = {}
  for (const [k, v] of Object.entries(headers ?? {})) {
    const key = k.toLowerCase()
    if (key === 'host' || key.startsWith(':') || DROP_HEADERS.has(key)) continue
    out[key] = v
  }
  out['user-agent'] ??= PROXY_UA
  out['accept-encoding'] = 'gzip, deflate, br'
  const res = await requestOnce(target, out, REQUEST_TIMEOUT_MS, { method, body })
  const chunks = []
  let size = 0
  for await (const chunk of res) {
    size += chunk.length
    if (size > MAX_BODY) {
      res.destroy()
      throw proxyError(502, 'response too large')
    }
    chunks.push(chunk)
  }
  const plain = decode(Buffer.concat(chunks), res.headers['content-encoding'])
  const keep = {}
  for (const [k, v] of Object.entries(res.headers)) {
    if (DROP_HEADERS.has(k)) continue
    keep[k] = Array.isArray(v) ? (k === 'set-cookie' ? v.join('\n') : v.join(', ')) : String(v)
  }
  return { status: res.statusCode ?? 502, headers: keep, body: plain }
}

/**
 * @param {{ endpoint: string | null, home: string, fetcher?: typeof fetchForPage, connect?: (endpoint: string) => Promise<any>, log?: (line: string) => void }} opts
 */
export function makeWebView({ endpoint, home, fetcher = fetchForPage, connect = null, log = () => {} }) {
  /** @type {Map<string, { context: any, page: any, last: number }>} */
  const sessions = new Map()
  let browser = null
  let connecting = null

  const enabled = () => Boolean(endpoint)

  async function getBrowser() {
    if (browser?.isConnected()) return browser
    connecting ??= (async () => {
      const b = connect ? await connect(endpoint) : await (await loadClient(home)).chromium.connect(endpoint, { timeout: 15_000 })
      b.on('disconnected', () => {
        if (browser === b) browser = null
        sessions.clear()
      })
      browser = b
      return b
    })().finally(() => (connecting = null))
    return connecting
  }

  async function route(r) {
    const req = r.request()
    const url = req.url()
    if (!/^https?:/i.test(url)) return r.continue().catch(() => {})
    try {
      const got = await fetcher({ url, method: req.method(), headers: await req.allHeaders(), body: req.postDataBuffer() })
      await r.fulfill({ status: got.status, headers: got.headers, body: got.body })
    } catch (err) {
      await r.abort(err?.status === 403 ? 'accessdenied' : 'failed').catch(() => {})
    }
  }

  function sweep() {
    const now = Date.now()
    for (const [id, s] of sessions) {
      if (now - s.last > IDLE_MS) void close(id)
    }
  }
  const sweeper = setInterval(sweep, 60_000)
  sweeper.unref?.()

  async function shot(s) {
    await s.page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {})
    await s.page.waitForTimeout(SETTLE_MS)
    const jpeg = await s.page.screenshot({ type: 'jpeg', quality: 70, timeout: 15_000 })
    return {
      url: s.page.url(),
      title: await s.page.title().catch(() => ''),
      shot: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
      width: s.page.viewportSize()?.width,
      height: s.page.viewportSize()?.height,
    }
  }

  async function open({ url, width, height }) {
    if (!enabled()) throw proxyError(404, 'the script-running browser is off (merv-core browser setup)')
    vetTarget(url)
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].last - b[1].last)[0]
      await close(oldest[0])
    }
    const b = await getBrowser()
    const w = Math.max(360, Math.min(1600, Math.round(Number(width) || 1200)))
    const h = Math.max(300, Math.min(1200, Math.round(Number(height) || 800)))
    const context = await b.newContext({ viewport: { width: w, height: h }, locale: 'en-US', serviceWorkers: 'block', acceptDownloads: false })
    await context.route('**/*', route)
    const page = await context.newPage()
    // A page asking for a new window gets this one instead.
    context.on('page', (p) => {
      if (p === page) return
      const target = p.url()
      void p.close().catch(() => {})
      if (/^https?:/i.test(target)) void page.goto(target).catch(() => {})
    })
    page.on('dialog', (d) => void d.dismiss().catch(() => {}))
    const id = randomUUID()
    const s = { context, page, last: Date.now() }
    sessions.set(id, s)
    log(`[webview] opened a session (${sessions.size} open)`)
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch((err) => log(`[webview] load: ${err?.message?.split('\n')[0]}`))
    return { id, ...(await shot(s)) }
  }

  async function act(id, a) {
    const s = sessions.get(id)
    if (!s) throw proxyError(404, 'that page was closed; open it again')
    s.last = Date.now()
    const p = s.page
    switch (a?.type) {
      case 'click': {
        const x = Number(a.x)
        const y = Number(a.y)
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw proxyError(400, 'where?')
        await p.mouse.click(x, y)
        break
      }
      case 'scroll':
        await p.mouse.wheel(0, Math.max(-5000, Math.min(5000, Number(a.dy) || 0)))
        break
      case 'type':
        await p.keyboard.type(String(a.text ?? '').slice(0, 2000))
        break
      case 'key':
        if (!KEYS.has(a.key)) throw proxyError(400, 'that key is not sent')
        await p.keyboard.press(a.key)
        break
      case 'back':
        await p.goBack({ timeout: 15_000 }).catch(() => {})
        break
      case 'forward':
        await p.goForward({ timeout: 15_000 }).catch(() => {})
        break
      case 'reload':
        await p.reload({ timeout: 30_000 }).catch(() => {})
        break
      case 'goto':
        vetTarget(a.url)
        await p.goto(a.url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
        break
      case 'look':
        break
      default:
        throw proxyError(400, 'unknown action')
    }
    return shot(s)
  }

  async function close(id) {
    const s = sessions.get(id)
    if (!s) return
    sessions.delete(id)
    await s.context.close().catch(() => {})
  }

  async function closeAll() {
    clearInterval(sweeper)
    await Promise.all([...sessions.keys()].map(close))
    await browser?.close().catch(() => {})
  }

  return { enabled, open, act, close, closeAll, status: () => ({ enabled: enabled(), open: sessions.size }) }
}
