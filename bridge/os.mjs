import { execFile } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, copyFileSync, createWriteStream, renameSync } from 'node:fs'
import { readdir, stat, rm, mkdir, rename, writeFile, readFile, statfs } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute, extname, basename, dirname, sep } from 'node:path'
import { ensureKey, seal, unseal } from './desktop-secrets.mjs'
import { fetchText, openRemote, vetTarget } from './net.mjs'
import { CATALOG, catalogEntry } from './connector-catalog.mjs'
import { ADDRESS, cleanPassword } from './mail.mjs'

/**
 * The bridge side of MERV's apps (src/ui/nexus/apps): the things a window
 * needs that a web page cannot do for itself.
 *
 *   /os/files     MERV's own folders: list, preview, download, upload, rename,
 *                 delete. Never the whole disk: only the roots MERV already
 *                 reads (his workspace and MERV_FILE_ROOTS).
 *   /os/storage   how full the disk is, and what MERV keeps.
 *   /os/vault     API keys, sealed with AES-256-GCM under MERV's secret key.
 *                 Write-only: a saved key is never sent back, only whether
 *                 there is one. Loaded into the bridge's environment at start.
 *   /os/ai        the model and effort chosen in Settings.
 *   /os/profile   the user's name and what they call the assistant.
 *   /os/weather   Open-Meteo, or OpenWeather when there is a key.
 *   /os/search    web results: Google Programmable Search with a key and an
 *                 engine id, DuckDuckGo otherwise.
 *   /os/videos    YouTube results, played in the youtube-nocookie player.
 *   /os/geo       place search (OpenStreetMap Nominatim).
 *   /os/tile      map tiles (OpenStreetMap), cached on disk.
 *   /os/sync      backup of tasks, schedule, memory and workflows to a git
 *                 repository the user names in the vault.
 *   /os/device    music and power on the user's computers, through the MERV
 *                 desktop app on them (desktop/device.cjs).
 *   /os/ask       a question answered in text, for the apps that show MERV's
 *                 answer rather than speak it (Code AI, Mail, Analyzer).
 *
 * Every outbound request goes through net.mjs, so none of it can be pointed
 * at the LAN. Everything here is behind the screen lock (server.mjs), and
 * anything that changes something needs an Origin MERV trusts.
 */

export const VAULT_KEYS = Object.freeze({
  GEMINI_API_KEY: 'Gemini API key',
  OPENAI_API_KEY: 'OpenAI API key',
  GROQ_API_KEY: 'Groq API key',
  OPENROUTER_API_KEY: 'OpenRouter API key',
  ELEVENLABS_API_KEY: 'ElevenLabs API key (voice)',
  OPENWEATHER_API_KEY: 'OpenWeather API key',
  GOOGLE_CSE_KEY: 'Google Programmable Search API key',
  GOOGLE_CSE_ID: 'Custom Search Engine ID',
  MERV_SYNC_GIT_URL: 'Git URL for memory backup',
  MERV_SECRET_NOTE: 'Secret key (your own, for your tools)',
})

const MAX_UPLOAD = 200 * 1024 * 1024
const MAX_TEXT_SAVE = 2 * 1024 * 1024
const TILE_UA = 'MERV-personal-assistant/1.0 (self-hosted)'

/** JSON from a public map service, under MERV's own name (their usage policies ask for one). */
async function mapJson(url) {
  const r = await fetchBytes(url, { maxBytes: 1024 * 1024, headers: { accept: 'application/json', 'user-agent': TILE_UA } })
  return JSON.parse(r.body.toString('utf8'))
}

/**
 * Places matching some words, for the map.
 *
 * Nominatim alone made the map look broken whenever it turned this address
 * away (it rate-limits and refuses many servers): "Vancouver" found nothing.
 * Photon and Open-Meteo search the same kind of data and answer without a
 * key, so they are tried next.
 */
export async function places(words) {
  const q = encodeURIComponent(words)
  const tries = [
    async () =>
      (await mapJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&q=${q}`)).map((h) => ({
        name: h.display_name, lat: Number(h.lat), lon: Number(h.lon), type: h.type, bbox: h.boundingbox?.map(Number) ?? null,
      })),
    async () =>
      ((await mapJson(`https://photon.komoot.io/api/?limit=8&q=${q}`)).features ?? []).map((f) => {
        const p = f.properties ?? {}
        const e = p.extent // [west, north, east, south]
        return {
          name: [p.name, p.city !== p.name ? p.city : null, p.state, p.country].filter(Boolean).join(', '),
          lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], type: p.osm_value ?? p.type ?? 'place',
          bbox: e ? [e[3], e[1], e[0], e[2]] : null,
        }
      }),
    async () =>
      ((await mapJson(`https://geocoding-api.open-meteo.com/v1/search?count=8&language=en&name=${q}`)).results ?? []).map((g) => ({
        name: [g.name, g.admin1, g.country].filter(Boolean).join(', '), lat: g.latitude, lon: g.longitude, type: g.feature_code === 'PPLC' ? 'capital' : 'city', bbox: null,
      })),
  ]
  let failed = null
  for (const t of tries) {
    try {
      const hits = (await t()).filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon) && h.name)
      if (hits.length) return hits
    } catch (err) {
      failed ??= err
    }
  }
  if (failed) throw failed
  return []
}

/* ------------------------------------------------------------------ vault */

export function makeVault({ file, keyPath }) {
  const aad = (name) => `vault:${name}`
  function read() {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      return raw && typeof raw === 'object' && raw.secrets ? raw : { secrets: {} }
    } catch {
      return { secrets: {} }
    }
  }
  function write(data) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
    try {
      chmodSync(file, 0o600)
    } catch {}
  }
  return {
    /** Which keys are saved, and when. Never the keys. */
    list() {
      const s = read().secrets
      return Object.entries(VAULT_KEYS).map(([name, label]) => ({
        name,
        label,
        saved: Boolean(s[name]),
        at: s[name]?.at ?? null,
        // Set outside the vault (the service's environment): in use, not ours to change.
        fromEnv: !s[name] && Boolean(process.env[name]?.trim()),
      }))
    },
    set(name, value) {
      if (!Object.hasOwn(VAULT_KEYS, name)) throw new Error('unknown key')
      const data = read()
      if (value === null || value === '') {
        delete data.secrets[name]
        write(data)
        if (process.env[name] !== undefined && !this.envOwned?.has(name)) delete process.env[name]
        return
      }
      const v = String(value).trim()
      if (v.length > 4096 || /[\r\n\0]/.test(v)) throw new Error('That does not look like a key.')
      const key = ensureKey(keyPath)
      data.secrets[name] = { ...seal(key, aad(name), v), at: new Date().toISOString() }
      write(data)
      process.env[name] = v
    },
    get(name) {
      const box = read().secrets[name]
      if (!box) return process.env[name]?.trim() || null
      try {
        return unseal(ensureKey(keyPath), aad(name), box)
      } catch {
        return null
      }
    },
    /** At start: saved keys into the environment, unless the service set its own. */
    load() {
      const owned = new Set()
      for (const name of Object.keys(VAULT_KEYS)) {
        if (process.env[name]?.trim()) {
          owned.add(name)
          continue
        }
        const v = this.get(name)
        if (v) process.env[name] = v
      }
      this.envOwned = owned
    },
  }
}

/* ------------------------------------------------------------------ helpers */

const run = (cmd, args, opts = {}) =>
  new Promise((res) => {
    execFile(cmd, args, { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) =>
      res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }),
    )
  })

async function fetchJson(url, { timeoutMs = 10_000, maxBytes = 2 * 1024 * 1024 } = {}) {
  const r = await fetchText(url, { timeoutMs, maxBytes, accept: 'application/json' })
  return JSON.parse(r.text)
}

async function fetchBytes(url, { timeoutMs = 10_000, maxBytes = 2 * 1024 * 1024, headers = {} } = {}) {
  const { res } = await openRemote(vetTarget(url), { accept: 'image/*', 'accept-encoding': 'identity', ...headers }, timeoutMs)
  if (res.statusCode !== 200) {
    res.resume()
    throw Object.assign(new Error(`upstream said ${res.statusCode}`), { status: 502 })
  }
  const chunks = []
  let size = 0
  for await (const c of res) {
    size += c.length
    if (size > maxBytes) {
      res.destroy()
      throw Object.assign(new Error('too large'), { status: 413 })
    }
    chunks.push(c)
  }
  return { body: Buffer.concat(chunks), type: String(res.headers['content-type'] ?? '') }
}

const decodeEntities = (s) =>
  String(s)
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\s+/g, ' ')
    .trim()

/** Credentials out of anything git says, before it reaches a page or a log. */
export const scrubUrl = (s) => String(s).replace(/(\w+:\/\/)[^/@\s]+@/g, '$1***@')

const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.pdf': 'application/pdf', '.json': 'application/json',
}
const TEXTY = /\.(txt|md|markdown|json|csv|tsv|log|ya?ml|toml|ini|cfg|conf|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|h|cpp|hpp|cs|sh|bash|zsh|ps1|sql|env\.example)$/i

/* ------------------------------------------------------------------- files */

/**
 * A path the page named, inside one of the roots, with symlinks resolved and
 * checked again so a link can't lead out.
 */
async function within(roots, rootIndex, rel) {
  const root = roots[Number(rootIndex)]
  if (!root) throw Object.assign(new Error('No such folder.'), { status: 404 })
  const clean = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (clean.split('/').some((p) => p === '..')) throw Object.assign(new Error('Not allowed.'), { status: 403 })
  const full = resolve(root, clean)
  const rr = relative(root, full)
  if (rr.startsWith('..') || isAbsolute(rr)) throw Object.assign(new Error('Not allowed.'), { status: 403 })
  // The real path, where it exists, must still be under the root's real path.
  const { realpath } = await import('node:fs/promises')
  let realRoot = root
  try {
    realRoot = await realpath(root)
  } catch {}
  try {
    const real = await realpath(full)
    const r2 = relative(realRoot, real)
    if (r2.startsWith('..') || isAbsolute(r2)) throw Object.assign(new Error('Not allowed.'), { status: 403 })
  } catch (e) {
    if (e.status) throw e
  }
  return { root, full, rel: rr.split(sep).join('/') }
}

/* -------------------------------------------------------------------- the API */

/** Result links from a DuckDuckGo HTML or Lite page; one block per result. */
function ddgResults(html, linkClass, snippetClass) {
  const results = []
  const linkRe = new RegExp(`<a[^>]+class=["']${linkClass}["']`)
  for (const block of html.split(new RegExp(`(?=<a[^>]+class=["']${linkClass}["'])`)).slice(1)) {
    if (results.length >= 12) break
    if (!linkRe.test(block)) continue
    const a = /^<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!a) continue
    let href = a[1].replace(/&amp;/g, '&')
    const uddg = /[?&]uddg=([^&]+)/.exec(href)
    if (uddg) href = decodeURIComponent(uddg[1])
    if (href.startsWith('//')) href = `https:${href}`
    if (!/^https?:\/\//.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue
    const sn = new RegExp(`class=["']${snippetClass}["'][^>]*>([\\s\\S]*?)<\\/(?:a|td)>`).exec(block)
    results.push({ title: decodeEntities(a[2]), url: href, snippet: decodeEntities(sn?.[1] ?? '').trim(), image: null })
  }
  return results
}

/**
 * Result links from a Bing results page. Bing wraps each link in a click
 * tracker whose `u` parameter is the real address, base64url after "a1".
 */
export function bingResults(html) {
  const results = []
  for (const block of html.split(/(?=<li class="b_algo")/)) {
    if (!block.startsWith('<li class="b_algo"')) continue
    if (results.length >= 12) break
    const a = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!a) continue
    let href = a[1].replace(/&amp;/g, '&')
    const u = /[?&]u=a1([^&]+)/.exec(href)
    if (u) {
      try {
        href = Buffer.from(u[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
      } catch {
        continue
      }
    }
    if (!/^https?:\/\//.test(href) || /^https?:\/\/(www\.)?bing\.com\//.test(href)) continue
    const sn = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block)
    results.push({
      title: decodeEntities(a[2].replace(/<[^>]+>/g, '')),
      url: href,
      // A date or age ("4 days ago ·") leads some snippets; the result list
      // has no use for it.
      snippet: decodeEntities(sn?.[1] ?? '').replace(/^[^·]{1,24}·\s*/, '').replace(/\s*Read more$/, '').trim(),
      image: null,
    })
  }
  return results
}

export function makeOs({ home, roots, devices, vault, ai = null, ask = null, connectors = null, connectorAuth = null, accountSeen = () => null, mailTest = null, mayManage = async (/** @type {any} */ _req) => ({ ok: true }), lessons = null, webview = null, writes = false, audit = null, originOk = (/** @type {any} */ _req) => true }) {
  const rootList = () => roots.filter((r) => existsSync(r))
  const profileFile = join(home, 'profile.json')
  const tileDir = join(home, 'cache', 'tiles')
  const syncDir = join(home, 'sync')
  let syncing = null
  let lastSync = null

  function profile() {
    try {
      return JSON.parse(readFileSync(profileFile, 'utf8'))
    } catch {
      return { username: '', fullName: '', assistantName: 'MERV', city: '' }
    }
  }

  async function weather(q, lat, lon) {
    let place = null
    if ((lat === null || lon === null) && q) {
      const g = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(q)}`)
      const hit = g.results?.[0]
      if (!hit) throw Object.assign(new Error(`No place called "${q}".`), { status: 404 })
      lat = hit.latitude
      lon = hit.longitude
      place = [hit.name, hit.admin1, hit.country_code].filter(Boolean).join(', ')
    }
    if (lat === null || lon === null) throw Object.assign(new Error('Which city?'), { status: 400 })
    const key = vault.get('OPENWEATHER_API_KEY')
    if (key) {
      const w = await fetchJson(`https://api.openweathermap.org/data/2.5/weather?units=metric&lat=${lat}&lon=${lon}&appid=${encodeURIComponent(key)}`)
      const f = await fetchJson(`https://api.openweathermap.org/data/2.5/forecast?units=metric&cnt=40&lat=${lat}&lon=${lon}&appid=${encodeURIComponent(key)}`).catch(() => null)
      const days = new Map()
      for (const it of f?.list ?? []) {
        const d = it.dt_txt.slice(0, 10)
        const cur = days.get(d) ?? { date: d, max: -99, min: 99, text: it.weather?.[0]?.description ?? '' }
        cur.max = Math.max(cur.max, it.main.temp_max)
        cur.min = Math.min(cur.min, it.main.temp_min)
        if (it.dt_txt.endsWith('12:00:00')) cur.text = it.weather?.[0]?.description ?? cur.text
        days.set(d, cur)
      }
      return {
        source: 'OpenWeather',
        place: place ?? [w.name, w.sys?.country].filter(Boolean).join(', '),
        now: { temp: w.main?.temp, feels: w.main?.feels_like, humidity: w.main?.humidity, wind: w.wind?.speed * 3.6, text: w.weather?.[0]?.description ?? '', code: w.weather?.[0]?.id },
        days: [...days.values()].slice(0, 5),
      }
    }
    const w = await fetchJson(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=5`,
    )
    return {
      source: 'Open-Meteo',
      place: place ?? `${Number(lat).toFixed(2)}, ${Number(lon).toFixed(2)}`,
      now: {
        temp: w.current?.temperature_2m,
        feels: w.current?.apparent_temperature,
        humidity: w.current?.relative_humidity_2m,
        wind: w.current?.wind_speed_10m,
        text: WMO[w.current?.weather_code] ?? '',
        code: w.current?.weather_code,
      },
      days: (w.daily?.time ?? []).map((d, i) => ({ date: d, max: w.daily.temperature_2m_max[i], min: w.daily.temperature_2m_min[i], text: WMO[w.daily.weather_code[i]] ?? '' })),
    }
  }

  async function search(q) {
    const key = vault.get('GOOGLE_CSE_KEY')
    const cx = vault.get('GOOGLE_CSE_ID')
    if (key && cx) {
      const r = await fetchJson(`https://www.googleapis.com/customsearch/v1?num=10&key=${encodeURIComponent(key)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(q)}`)
      return {
        source: 'Google',
        results: (r.items ?? []).map((i) => ({ title: i.title, url: i.link, snippet: i.snippet ?? '', image: i.pagemap?.cse_thumbnail?.[0]?.src ?? null })),
      }
    }
    // DuckDuckGo's HTML page answers 202 (its rate limit) after a few quick
    // searches, and some networks are turned away from it altogether. Its Lite
    // page is a separate endpoint, and Bing's results page a third; the first
    // that returns results wins, and only when all fail is that reported.
    let first
    for (const [source, url, parse] of /** @type {[string, string, (h: string) => any[]][]} */ ([
      ['DuckDuckGo', `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, (h) => ddgResults(h, 'result__a', 'result__snippet')],
      ['DuckDuckGo', `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`, (h) => ddgResults(h, 'result-link', 'result-snippet')],
      ['Bing', `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`, bingResults],
    ])) {
      try {
        const page = await fetchText(url, { timeoutMs: 12_000, maxBytes: 3 * 1024 * 1024 })
        const results = parse(page.text)
        if (results.length) return { source, results }
      } catch (err) {
        first ??= err
      }
    }
    if (first) throw first
    return { source: 'DuckDuckGo', results: [] }
  }

  async function videos(q) {
    const page = await fetchText(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=en`, { timeoutMs: 12_000, maxBytes: 6 * 1024 * 1024 })
    const m = /var ytInitialData = (\{[\s\S]*?\});<\/script>/.exec(page.text)
    if (!m) return { results: [] }
    const data = JSON.parse(m[1])
    const out = []
    const walk = (o) => {
      if (!o || typeof o !== 'object' || out.length >= 18) return
      if (o.videoRenderer?.videoId) {
        const v = o.videoRenderer
        out.push({
          id: v.videoId,
          title: v.title?.runs?.map((r) => r.text).join('') ?? '',
          channel: v.ownerText?.runs?.[0]?.text ?? '',
          length: v.lengthText?.simpleText ?? '',
          views: v.shortViewCountText?.simpleText ?? '',
          thumb: `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
        })
        return
      }
      for (const k of Object.keys(o)) walk(o[k])
    }
    walk(data)
    return { results: out }
  }

  async function sync({ dry = false } = {}) {
    const url = vault.get('MERV_SYNC_GIT_URL')
    if (!url) return { error: 'Add a Git URL in the Vault first (Git URL for memory backup).' }
    if (!/^(https:\/\/|git@|ssh:\/\/)/.test(url)) return { error: 'The Git URL must start with https://, ssh:// or git@.' }
    if (dry) return { ok: true }
    if (syncing) return syncing
    syncing = (async () => {
      mkdirSync(syncDir, { recursive: true, mode: 0o700 })
      const git = (...a) => run('git', a, { cwd: syncDir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
      if (!existsSync(join(syncDir, '.git'))) {
        const i = await git('init', '-q', '-b', 'main')
        if (i.code) return { error: `git is not available: ${i.stderr.trim().slice(0, 200)}` }
        await git('config', 'user.name', 'MERV')
        await git('config', 'user.email', 'merv@localhost')
      }
      // Only what MERV remembers: never keys, the lock, the audit log or tokens.
      const copied = []
      for (const f of ['tasks.json', 'schedule.json', 'memory.json', 'workflows.json', 'profile.json']) {
        const src = join(home, f)
        if (existsSync(src)) {
          copyFileSync(src, join(syncDir, f))
          copied.push(f)
        }
      }
      writeFileSync(join(syncDir, 'README.md'), '# MERV backup\n\nTasks, schedule, memory and workflows, as MERV keeps them. Written by MERV; no keys or passwords are in here.\n')
      await git('add', '-A')
      const c = await git('commit', '-q', '-m', `MERV backup ${new Date().toISOString()}`)
      const nothing = c.code !== 0 && /nothing to commit/.test(c.stdout + c.stderr)
      const p = await git('push', '-q', url, 'HEAD:main')
      if (p.code) return { error: `The push failed: ${scrubUrl(p.stderr.trim()).slice(-300)}` }
      const head = await git('rev-parse', '--short', 'HEAD')
      lastSync = { at: new Date().toISOString(), commit: head.stdout.trim(), files: copied, changed: !nothing }
      writeFileSync(join(home, 'sync-state.json'), JSON.stringify(lastSync))
      return { ok: true, ...lastSync }
    })().finally(() => {
      syncing = null
    })
    return syncing
  }

  function syncState() {
    const url = vault.get('MERV_SYNC_GIT_URL')
    let last = lastSync
    if (!last) {
      try {
        last = JSON.parse(readFileSync(join(home, 'sync-state.json'), 'utf8'))
      } catch {}
    }
    let remote = null
    if (url) {
      remote = scrubUrl(url).replace(/^https:\/\//, '')
    }
    return { configured: Boolean(url), remote, last, running: Boolean(syncing) }
  }

  async function dirSize(dir, depth = 0) {
    let total = 0
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return 0
    }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) total += depth < 6 ? await dirSize(p, depth + 1) : 0
      else {
        try {
          total += (await stat(p)).size
        } catch {}
      }
    }
    return total
  }

  /**
   * Where a service sends the browser back after signing in: this bridge's
   * /os/connectors/callback as the page reaches it, either on the page's own
   * origin (through its /bridge path) or the bridge on this machine itself.
   * Anything else is refused, so a sign-in can't be sent somewhere else.
   */
  function callbackFor(req, wanted) {
    const origin = String(req.headers.origin ?? '').replace(/\/+$/, '')
    if (!origin || !originOk(req)) throw new Error('Origin required')
    let u
    try {
      u = new URL(String(wanted ?? ''))
    } catch {
      throw new Error('The page gave no address to come back to.')
    }
    const loopback = u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)
    if (u.origin !== origin && !loopback) throw new Error('The sign-in can only come back to this page or this machine.')
    if (!['/os/connectors/callback', '/bridge/os/connectors/callback'].includes(u.pathname) || u.search || u.hash || u.username || u.password) {
      throw new Error('That is not MERV\'s sign-in address.')
    }
    return u.href
  }

  async function body(req, max = 64 * 1024) {
    let text = ''
    for await (const chunk of req) {
      text += chunk
      if (text.length > max) throw Object.assign(new Error('too large'), { status: 413 })
    }
    return text ? JSON.parse(text) : {}
  }

  return async function handle(req, res, cors) {
    const url = new URL(req.url ?? '/', 'http://bridge')
    if (!url.pathname.startsWith('/os/')) return false
    const p = url.pathname
    const q = url.searchParams
    const json = (code, data) => {
      res.writeHead(code, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(data))
      return true
    }
    const writing = req.method !== 'GET'
    if (writing && !originOk(req)) return json(403, { error: 'Origin required' })
    try {
      /* ---------- files */
      if (p === '/os/files' && req.method === 'GET') {
        const list = rootList()
        if (!q.has('root')) return json(200, { roots: list.map((r, i) => ({ i, name: basename(r) || r, path: r })) })
        const { full, rel } = await within(list, q.get('root'), q.get('path'))
        const entries = await readdir(full, { withFileTypes: true })
        const items = []
        for (const e of entries.slice(0, 2000)) {
          if (e.name.startsWith('.') && q.get('hidden') !== '1') continue
          try {
            const s = await stat(join(full, e.name))
            items.push({ name: e.name, dir: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, modified: s.mtime.toISOString() })
          } catch {}
        }
        items.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
        return json(200, { path: rel === '' ? '' : rel, items })
      }
      if (p === '/os/files/raw' && req.method === 'GET') {
        const { full } = await within(rootList(), q.get('root'), q.get('path'))
        const s = await stat(full)
        if (!s.isFile()) return json(400, { error: 'Not a file.' })
        const ext = extname(full).toLowerCase()
        const download = q.get('download') === '1'
        // Shown as the page asks, but never as a page of its own: anything
        // that could script runs as text, in a sandbox, on its own.
        const type = TYPES[ext] ?? (TEXTY.test(full) || s.size < 1 ? 'text/plain; charset=utf-8' : 'application/octet-stream')
        res.writeHead(200, {
          ...cors,
          'content-type': type,
          'content-length': s.size,
          'x-content-type-options': 'nosniff',
          'content-security-policy': "sandbox; default-src 'none'",
          'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(basename(full))}`,
          'cache-control': 'no-store',
        })
        createReadStream(full).pipe(res)
        return true
      }
      if (p === '/os/files/text' && req.method === 'GET') {
        const { full } = await within(rootList(), q.get('root'), q.get('path'))
        const s = await stat(full)
        if (s.size > MAX_TEXT_SAVE) return json(413, { error: 'Too big to open as text.' })
        return json(200, { text: await readFile(full, 'utf8'), size: s.size })
      }
      if (p === '/os/files/upload' && req.method === 'PUT') {
        const { full } = await within(rootList(), q.get('root'), q.get('path'))
        const len = Number(req.headers['content-length'] ?? 0)
        if (len > MAX_UPLOAD) return json(413, { error: 'Files up to 200 MB.' })
        if (existsSync(full) && q.get('replace') !== '1') return json(409, { error: 'A file with that name is already there.' })
        await mkdir(dirname(full), { recursive: true })
        const tmp = `${full}.uploading`
        await new Promise((/** @type {(v?: unknown) => void} */ ok, bad) => {
          let n = 0
          const out = createWriteStream(tmp, { mode: 0o640 })
          req.on('data', (c) => {
            n += c.length
            if (n > MAX_UPLOAD) {
              req.destroy()
              out.destroy()
              bad(Object.assign(new Error('Files up to 200 MB.'), { status: 413 }))
            }
          })
          req.pipe(out)
          out.on('finish', ok)
          out.on('error', bad)
          req.on('error', bad)
        }).catch(async (e) => {
          await rm(tmp, { force: true })
          throw e
        })
        await rename(tmp, full)
        return json(200, { ok: true })
      }
      if (p === '/os/files' && req.method === 'POST') {
        const b = await body(req, MAX_TEXT_SAVE + 4096)
        const list = rootList()
        const { full, rel } = await within(list, b.root, b.path)
        if (rel === '') return json(400, { error: 'Not the folder itself.' })
        switch (b.op) {
          case 'mkdir':
            await mkdir(full, { recursive: true })
            return json(200, { ok: true })
          case 'delete':
            await rm(full, { recursive: true, force: false })
            return json(200, { ok: true })
          case 'rename': {
            const to = await within(list, b.root, join(dirname(rel), String(b.to ?? '')))
            if (basename(to.full) !== String(b.to ?? '').trim() || !String(b.to ?? '').trim()) return json(400, { error: 'A plain name, please.' })
            if (existsSync(to.full)) return json(409, { error: 'Something is already called that.' })
            await rename(full, to.full)
            return json(200, { ok: true })
          }
          case 'write':
            if (typeof b.text !== 'string' || b.text.length > MAX_TEXT_SAVE) return json(400, { error: 'Text up to 2 MB.' })
            await mkdir(dirname(full), { recursive: true })
            await writeFile(full, b.text, 'utf8')
            return json(200, { ok: true })
          default:
            return json(400, { error: 'unknown op' })
        }
      }

      /* ---------- storage */
      if (p === '/os/storage') {
        let disk = null
        try {
          const s = await statfs(home)
          disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }
        } catch {}
        const parts = []
        for (const [name, dir] of [['Memory & tasks', null], ['Workspace', roots[0]], ['Map cache', tileDir], ['Backups', join(home, 'backups')], ['Sync copy', syncDir]]) {
          if (dir === null) {
            let n = 0
            for (const f of ['tasks.json', 'schedule.json', 'memory.json', 'workflows.json', 'profile.json']) {
              try {
                n += (await stat(join(home, f))).size
              } catch {}
            }
            parts.push({ name, bytes: n })
          } else if (dir) parts.push({ name, bytes: await dirSize(dir) })
        }
        return json(200, { disk, parts, home })
      }

      /* ---------- vault */
      if (p === '/os/vault') {
        if (req.method === 'GET') return json(200, { keys: vault.list() })
        const b = await body(req)
        vault.set(String(b.name ?? ''), b.value === null ? null : String(b.value ?? ''))
        return json(200, { keys: vault.list() })
      }

      /* ---------- profile */
      /* ---------- which model MERV thinks with */
      if (p === '/os/ai' && ai) {
        if (req.method === 'GET') return json(200, ai.get())
        const b = await body(req)
        try {
          return json(200, ai.set({ model: b.model, effort: b.effort }))
        } catch (err) {
          return json(400, { error: err.message })
        }
      }

      /* ---------- connectors (MCP servers), see connectors.mjs */
      if (p.startsWith('/os/connectors') && connectors) {
        const listed = () => ({ ...connectors.list(), writes, accountSeen: accountSeen() })
        // A catalog entry the claude.ai account brings: whether the last conversation saw it.
        const viaClaude = (c) => {
          if (!c.viaClaude) return undefined
          const hit = (accountSeen()?.servers ?? []).find((s) => s.name.toLowerCase().includes(c.name.toLowerCase()))
          return { seen: Boolean(hit), status: hit?.status ?? null }
        }

        // Back from a service's sign-in page: a page for the browser, not JSON.
        if (p === '/os/connectors/callback' && req.method === 'GET') {
          const page = (code, title, text) => {
            res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' })
            const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
            res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:16px system-ui;background:#05080f;color:#d8f3ff;display:grid;place-items:center;height:90vh;text-align:center"><div><h2>${esc(title)}</h2><p>${esc(text)}</p></div>`)
            return true
          }
          if (!connectorAuth) return page(404, 'Not available', 'Signing in to connectors is not set up here.')
          try {
            const { name } = await connectorAuth.callback({ state: q.get('state'), code: q.get('code'), error: q.get('error') })
            audit?.log?.('connector-change', { action: 'signed-in', name })
            return page(200, `${name} is connected`, 'MERV can use it from the next conversation. You can close this tab.')
          } catch (err) {
            return page(400, 'Not connected', err.message)
          }
        }

        if (p === '/os/connectors/catalog' && req.method === 'GET') {
          const mine = connectors.list().servers
          return json(200, {
            catalog: CATALOG.map((c) => ({ ...c, added: mine.find((s) => s.catalogId === c.id)?.name ?? null, ...(c.viaClaude ? { viaClaude: viaClaude(c) } : {}) })),
            account: connectors.account(),
            accountSeen: accountSeen(),
            mail: connectors.mailStatus?.() ?? null,
          })
        }

        // The official MCP Registry: anyone can publish there, so the page says these are not checked.
        if (p === '/os/connectors/registry' && req.method === 'GET') {
          const term = String(q.get('q') ?? '').trim().slice(0, 60)
          if (term.length < 2) return json(200, { results: [] })
          const r = await fetchJson(`https://registry.modelcontextprotocol.io/v0.1/servers?version=latest&limit=50&search=${encodeURIComponent(term)}`, { timeoutMs: 6000 })
          const results = []
          for (const it of Array.isArray(r?.servers) ? r.servers : []) {
            const sv = it?.server ?? {}
            const remote = (sv.remotes ?? []).find((x) => /^https:\/\//.test(String(x?.url ?? '')) && !/[{}]/.test(String(x.url)))
            if (!remote) continue
            const header = (remote.headers ?? []).find((h) => h?.isRequired && h?.name)
            results.push({
              name: String(sv.name ?? '').slice(0, 120),
              title: String(sv.title ?? '').slice(0, 80) || null,
              description: String(sv.description ?? '').slice(0, 300),
              url: String(remote.url),
              type: remote.type === 'sse' ? 'sse' : 'http',
              header: header ? { name: String(header.name).slice(0, 64), description: String(header.description ?? '').slice(0, 200) } : null,
              repository: typeof sv.repository?.url === 'string' && /^https:\/\//.test(sv.repository.url) ? sv.repository.url : null,
            })
          }
          return json(200, { results })
        }

        if (p !== '/os/connectors') return json(404, { error: 'Not found' })
        if (req.method === 'GET') return json(200, listed())
        const b = await body(req)
        const action = String(b.action ?? '')
        const name = String(b.name ?? '').slice(0, 40)
        // More reach for MERV waits for actions on, and for someone allowed to
        // manage the Core; less never does.
        const grows = ['add', 'add-catalog', 'signin', 'mail-set'].includes(action) || (action === 'toggle' && b.enabled) || (['account', 'mail-toggle'].includes(action) && b.on)
        if (grows && !writes) return json(403, { error: 'Adding or switching on a connector needs actions on. On the Core: merv-core actions on (on a computer: MERV tray menu → allow actions).' })
        if (grows) {
          const may = await mayManage(req)
          if (!may.ok) return json(403, { error: may.error })
        }
        let extra = {}
        try {
          if (action === 'add') {
            connectors.add({ name, type: b.type, url: b.url, command: b.command, args: b.args, secrets: b.secrets, auth: b.auth === 'oauth' ? 'oauth' : 'none', client: b.client })
          } else if (action === 'add-catalog') {
            const c = catalogEntry(String(b.id ?? ''))
            if (!c) return json(400, { error: 'MERV does not know that connector.' })
            const token = String(b.token ?? '').trim()
            if (c.auth === 'token' && !token) return json(400, { error: `${c.name} needs a key to connect.` })
            const secrets = token && c.tokenHeader ? { [c.tokenHeader]: `${c.tokenPrefix ?? ''}${token}` } : {}
            const client = c.auth === 'oauth-own-client' ? { client_id: b.clientId, client_secret: b.clientSecret } : undefined
            if (c.auth === 'oauth-own-client' && !String(b.clientId ?? '').trim()) return json(400, { error: `${c.name} needs your own OAuth client: its ID and secret.` })
            connectors.add({ name: name || c.id, type: 'http', url: c.url, secrets, auth: c.auth.startsWith('oauth') ? 'oauth' : 'none', client, catalogId: c.id })
          } else if (action === 'signin') {
            if (!connectorAuth) return json(400, { error: 'Signing in to connectors is not set up here.' })
            extra = await connectorAuth.start(name, callbackFor(req, b.callback))
          } else if (action === 'remove') {
            const before = connectors.oauthGet?.(name) ?? null
            connectors.remove(name)
            if (before && connectorAuth) void connectorAuth.revoke(before).catch(() => {})
          } else if (action === 'toggle') connectors.toggle(name, Boolean(b.enabled))
          else if (action === 'account') connectors.setAccount(Boolean(b.on))
          else if (action === 'mail-set') {
            // Gmail with an app password: checked against Google before it is kept.
            const address = String(b.address ?? '').trim().slice(0, 254)
            const password = cleanPassword(b.password)
            if (!ADDRESS.test(address)) return json(400, { error: 'That is not an email address.' })
            if (!password) return json(400, { error: 'An app password is 16 letters, as Google shows it (spaces are fine).' })
            if (!mailTest) return json(400, { error: 'Mail is not available here.' })
            try {
              await mailTest({ address, password })
            } catch (err) {
              return json(400, { error: err.message })
            }
            connectors.mailSet(address, password)
          } else if (action === 'mail-test') {
            const creds = connectors.mailGet()
            if (!creds) return json(400, { error: 'Gmail with an app password is not set up, or is switched off.' })
            if (!mailTest) return json(400, { error: 'Mail is not available here.' })
            try {
              await mailTest(creds)
            } catch (err) {
              return json(400, { error: err.message })
            }
            extra = { tested: true }
          } else if (action === 'mail-toggle') connectors.mailToggle(Boolean(b.on))
          else if (action === 'mail-remove') connectors.mailRemove()
          else return json(400, { error: 'unknown action' })
        } catch (err) {
          return json(400, { error: err.message })
        }
        if (action !== 'mail-test') {
          // Which connector changed and how, never an address or a password.
          const what = action.startsWith('mail-') ? 'gmail-app-password' : name || (action === 'add-catalog' ? String(b.id ?? '') : undefined)
          audit?.log?.('connector-change', { action, name: what, on: ['account', 'mail-toggle'].includes(action) ? Boolean(b.on) : action === 'toggle' ? Boolean(b.enabled) : undefined })
        }
        return json(200, { ...listed(), ...extra })
      }

      /* ---------- what MERV has learned, see lessons.mjs */
      if (p === '/os/lessons' && lessons) {
        if (req.method === 'GET') return json(200, lessons.list())
        const b = await body(req)
        if (b.action === 'forget') {
          const r = lessons.forget(String(b.id ?? ''))
          if (r.error) return json(400, r)
        } else if (b.action === 'learning') lessons.setOn(Boolean(b.on))
        else if (b.action === 'teach') {
          // Taught from Settings by the user themselves.
          const r = lessons.learn({ lesson: b.lesson, from: 'preference', why: 'taught in Settings' })
          if (r.error) return json(400, r)
        } else return json(400, { error: 'unknown action' })
        return json(200, lessons.list())
      }

      if (p === '/os/profile') {
        if (req.method === 'GET') return json(200, profile())
        const b = await body(req)
        const clip = (s, n) => String(s ?? '').replace(/[\r\n\0]/g, ' ').trim().slice(0, n)
        const next = { username: clip(b.username, 40), fullName: clip(b.fullName, 80), assistantName: clip(b.assistantName, 30) || 'MERV', city: clip(b.city, 80) }
        writeFileSync(profileFile, JSON.stringify(next, null, 2), { mode: 0o600 })
        return json(200, next)
      }

      /* ---------- the web */
      // The script-running view (bridge/webview.mjs). Pictures out, clicks
      // and keys in; what is typed is never logged.
      if (p === '/os/webview') {
        if (req.method === 'GET') return json(200, webview?.status() ?? { enabled: false, open: 0 })
        if (!webview?.enabled()) return json(404, { error: 'The script-running browser is off. On MERV Core: merv-core browser setup' })
        const b = await body(req)
        if (b.action === 'open') return json(200, await webview.open({ url: String(b.url ?? ''), width: b.width, height: b.height }))
        if (b.action === 'act') return json(200, await webview.act(String(b.id ?? ''), b.act))
        if (b.action === 'close') {
          await webview.close(String(b.id ?? ''))
          return json(200, { ok: true })
        }
        return json(400, { error: 'unknown action' })
      }

      if (p === '/os/weather') {
        const lat = q.has('lat') ? Number(q.get('lat')) : null
        const lon = q.has('lon') ? Number(q.get('lon')) : null
        return json(200, await weather((q.get('q') ?? profile().city ?? '').trim(), Number.isFinite(lat) ? lat : null, Number.isFinite(lon) ? lon : null))
      }
      if (p === '/os/search') {
        const s = (q.get('q') ?? '').trim().slice(0, 300)
        if (!s) return json(400, { error: 'Search for what?' })
        return json(200, { q: s, ...(await search(s)) })
      }
      if (p === '/os/videos') {
        const s = (q.get('q') ?? '').trim().slice(0, 200)
        if (!s) return json(400, { error: 'Search for what?' })
        return json(200, { q: s, ...(await videos(s)) })
      }
      if (p === '/os/geo') {
        const s = (q.get('q') ?? '').trim().slice(0, 200)
        if (!s) return json(400, { error: 'Search for where?' })
        return json(200, { results: await places(s) })
      }
      {
        const t = /^\/os\/tile\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/.exec(p)
        if (t) {
          const [z, x, y] = t.slice(1).map(Number)
          if (z > 19 || x >= 2 ** z || y >= 2 ** z) return json(400, { error: 'bad tile' })
          const file = join(tileDir, String(z), String(x), `${y}.png`)
          let png = null
          try {
            const s = await stat(file)
            if (Date.now() - s.mtimeMs < 14 * 86400_000) png = await readFile(file)
          } catch {}
          if (!png) {
            // OpenStreetMap's own tiles, then CARTO's (same map data) when
            // OSM turns this address away, then a cached tile however old:
            // an old street beats a grey square.
            for (const url of [`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, `https://basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}.png`]) {
              try {
                png = (await fetchBytes(url, { headers: { 'user-agent': TILE_UA } })).body
                break
              } catch {}
            }
            if (png) {
              await mkdir(dirname(file), { recursive: true })
              await writeFile(file, png)
            } else png = await readFile(file).catch(() => null)
            if (!png) return json(502, { error: 'map tiles unavailable' })
          }
          res.writeHead(200, { ...cors, 'content-type': 'image/png', 'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff' })
          res.end(png)
          return true
        }
      }

      /* ---------- backup */
      if (p === '/os/sync') {
        if (req.method === 'GET') return json(200, syncState())
        const r = await sync()
        return json(r.error ? 400 : 200, { ...syncState(), ...r })
      }

      /* ---------- the user's computers */
      if (p === '/os/device') {
        if (req.method === 'GET') return json(200, { devices: devices.list().map((d) => ({ name: d.name, platform: d.platform })) })
        const b = await body(req)
        const op = String(b.op ?? '')
        if (op !== 'media' && op !== 'power' && op !== 'open_app') return json(400, { error: 'unknown op' })
        if (op === 'open_app' && !/^spotify$/i.test(String(b.args?.name ?? ''))) return json(400, { error: 'Only Spotify, from here.' })
        const d = devices.pick(String(b.device ?? ''), null)
        if (!d) return json(404, { error: 'No computer is connected. The MERV desktop app has to be open on it, with "Let MERV open and close apps here" on.' })
        const r = await d.ask('device-op', { op, args: b.args ?? {} }, 15_000)
        return json(r?.error ? 400 : 200, { device: d.name, ...(r ?? {}) })
      }

      /* ---------- MERV, in text */
      if (p === '/os/ask' && req.method === 'POST') {
        if (!ask) return json(503, { error: 'Not available.' })
        const b = await body(req, 6 * 1024 * 1024)
        const question = String(b.q ?? '').trim()
        if (!question) return json(400, { error: 'Ask what?' })
        const mode = ['code', 'mail', 'comms', 'analyze', 'page', 'vision', 'general'].includes(b.mode) ? b.mode : 'general'
        // A camera frame, from AI Vision: one JPEG or PNG, as base64.
        let image = null
        if (b.image && typeof b.image.data === 'string') {
          if (!/^image\/(jpeg|png|webp)$/.test(b.image.mimeType) || b.image.data.length > 5 * 1024 * 1024 || !/^[A-Za-z0-9+/=]+$/.test(b.image.data)) {
            return json(400, { error: 'That picture could not be read.' })
          }
          image = { data: b.image.data, mimeType: b.image.mimeType }
        }
        return json(200, { text: await ask(question.slice(0, 40_000), { mode, image }) })
      }
      return json(404, { error: 'not found' })
    } catch (err) {
      const status = err?.status ?? (err?.code === 'ENOENT' ? 404 : err?.code === 'EEXIST' ? 409 : 400)
      return json(status, { error: status === 404 && err?.code === 'ENOENT' ? 'Not found.' : scrubUrl(String(err?.message ?? err)) })
    }
  }
}

/** WMO weather codes, as Open-Meteo reports them. */
const WMO = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'icy fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'showers', 81: 'showers', 82: 'violent showers',
  85: 'snow showers', 86: 'snow showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail',
}
