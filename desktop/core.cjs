/**
 * Terminal mode: the desktop app as a window onto MERV Core.
 *
 * With a Core set (the tray's "Connect to MERV Core…"), the app runs no MERV
 * of its own: no bridge, no phone access. Its window loads the Core's own
 * page over Tailscale, so this computer has the same MERV, with the same
 * memory, as the phone. The microphone, the voice, the camera and face unlock
 * stay here; the thinking and the remembering happen on the Core.
 *
 * Kept free of Electron so the address handling, the search and the copy can
 * be tested.
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

/** A tailnet name for a Core, as `https://name.tailnet.ts.net`, or null. */
function normalizeCoreAddress(text) {
  let s = String(text ?? '').trim()
  if (!s) return null
  // `merv-core info` prints the app address; the Hello Merv URL works too.
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`
  let url
  try {
    url = new URL(s)
  } catch {
    return null
  }
  // Tailscale gives https only; plain http would put your voice on the wire.
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[')) return null
  return `https://${host}${url.port ? `:${url.port}` : ''}`
}

/**
 * Whether a MERV Core answers at this address.
 * @param {string} address  as normalizeCoreAddress returns it
 * @param {(url: string, init?: object) => Promise<Response>} fetchFn
 * @returns {Promise<boolean>}
 */
async function probeCore(address, fetchFn, timeoutMs = 4000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetchFn(`${address}/bridge/health`, { signal: ctl.signal })
    if (!r.ok) return false
    const body = /** @type {any} */ (await r.json())
    // A Core says so. An older Core, or the bridge behind any MERV page,
    // answers with ok and its voice flags; that is MERV too.
    return body?.ok === true && (body.core === true || 'tts' in body)
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The Cores among the other devices on your tailnet, asked all at once.
 * @param {string[]} names  tailnet names of the other online devices
 */
async function findCores(names, fetchFn, timeoutMs) {
  const addresses = [...new Set(names.map(normalizeCoreAddress).filter(Boolean))]
  const answers = await Promise.all(addresses.map((a) => probeCore(a, fetchFn, timeoutMs)))
  return addresses.filter((_, i) => answers[i])
}

/** The short name to show for an address: the machine's name on the tailnet. */
function coreLabel(address) {
  try {
    return new URL(address).hostname.split('.')[0]
  } catch {
    return String(address)
  }
}

/**
 * The page shown while the Core can't be reached, with the reason. The app
 * keeps trying and loads MERV the moment the Core answers.
 */
function offlinePage(address) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const html = `<!doctype html><meta charset="utf-8"><title>M.E.R.V.</title>
<style>
  body { margin: 0; height: 100vh; display: grid; place-items: center; background: #01060c;
         color: #9fe8ff; font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 34rem; padding: 2rem; }
  h1 { font-size: 1.1rem; letter-spacing: .2em; color: #e8fbff; }
  code { color: #e8fbff; }
  .dot { display: inline-block; width: .6rem; height: .6rem; border-radius: 50%; background: #2fd3ff;
         margin-right: .5rem; animation: p 1.4s ease-in-out infinite; }
  @keyframes p { 50% { opacity: .2 } }
</style>
<main>
  <h1><span class="dot"></span>WAITING FOR MERV CORE</h1>
  <p>This computer is a terminal for MERV Core at <code>${esc(address)}</code>, and it can't
  reach it right now. MERV comes up here on his own as soon as it answers.</p>
  <p>Check that the mini PC is on, and that Tailscale is running and signed in on this computer.
  To use MERV on this computer by itself instead, choose <b>Stop using MERV Core</b> in the tray menu.</p>
</main>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** What this computer's own MERV kept: the folder its bridge used (bridge/dashboard.mjs). */
function localHome(env = process.env) {
  return env.MERV_HOME?.trim() || path.join(os.homedir(), '.merv')
}

const STORE_NAMES = ['memory', 'tasks', 'schedule', 'workflows']

/**
 * This computer's memory, tasks, schedule and workflows, as its own MERV saved
 * them. Not the lock (it belongs to this computer) and not the phone's token
 * (the Core has its own).
 */
function readLocalStores(home = localHome()) {
  const out = {}
  for (const name of STORE_NAMES) {
    try {
      const items = JSON.parse(fs.readFileSync(path.join(home, `${name}.json`), 'utf8'))
      out[name] = Array.isArray(items) ? items : []
    } catch {
      out[name] = []
    }
  }
  return out
}

const countStores = (stores) => STORE_NAMES.reduce((n, k) => n + (stores[k]?.length ?? 0), 0)

/**
 * Send them to the Core, which adds what it doesn't have (bridge/server.mjs,
 * POST /import). Says what happened in words for a dialog.
 * @returns {Promise<{ ok: boolean, message: string, locked?: boolean, result?: object }>}
 */
async function copyToCore(address, stores, fetchFn) {
  if (!countStores(stores)) return { ok: true, message: 'There was nothing on this computer to copy.' }
  let r
  try {
    r = await fetchFn(`${address}/bridge/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: address, 'x-merv-terminal': 'desktop' },
      body: JSON.stringify(stores),
    })
  } catch (err) {
    return { ok: false, message: `MERV Core could not be reached (${err?.message ?? err}).` }
  }
  if (r.status === 423) {
    return { ok: false, locked: true, message: 'MERV is locked. Unlock him in the window, then try again.' }
  }
  if (r.status === 404) {
    return { ok: false, message: 'MERV Core needs updating first: on the mini PC run `merv-core update`, then try again.' }
  }
  let body = null
  try {
    body = await r.json()
  } catch {
    /* reported below */
  }
  if (!r.ok || !body?.ok) return { ok: false, message: `MERV Core refused it: ${body?.error ?? `error ${r.status}`}.` }
  const part = (k, word) => {
    const n = body[k]?.added ?? 0
    return `${n} ${n === 1 ? word[0] : word[1]}`
  }
  const skipped = STORE_NAMES.reduce((n, k) => n + (body[k]?.skipped ?? 0), 0)
  return {
    ok: true,
    result: body,
    message:
      `Copied ${part('memory', ['memory', 'memories'])}, ${part('tasks', ['task', 'tasks'])}, ` +
      `${part('schedule', ['event', 'events'])} and ${part('workflows', ['workflow', 'workflows'])}.` +
      (skipped ? ` ${skipped} skipped: already on the Core, or empty.` : '') +
      ' Nothing on this computer was changed.',
  }
}

module.exports = {
  normalizeCoreAddress,
  probeCore,
  findCores,
  coreLabel,
  offlinePage,
  localHome,
  readLocalStores,
  countStores,
  copyToCore,
}
