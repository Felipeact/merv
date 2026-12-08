/**
 * MERV as a desktop app.
 *
 * The browser version is two processes you start by hand (`npm start`) and a
 * tab you have to keep open. This is the same two halves in one app that lives
 * in the tray:
 *
 *   - the bridge (bridge/server.mjs) runs as a child process, using this app's
 *     own binary as Node (ELECTRON_RUN_AS_NODE), so no Node install is needed
 *     to run the built app;
 *   - the interface (the Vite build in dist/) is served from 127.0.0.1 on a
 *     port in the range the bridge already trusts (4173-4199), so the page and
 *     the bridge talk exactly as they do in the browser, with nothing widened;
 *   - one window, which hides rather than quits, so MERV keeps listening for
 *     his name with the window closed;
 *   - a tray menu, a global hotkey to talk from anywhere, and an option to
 *     start with the computer.
 *
 * What the browser could not do and this can: start without a click. A page
 * gets no audio until the user touches it; this app lifts that rule for its
 * own page only (autoplayPolicy), which is what lets MERV come up at login
 * already listening.
 */

const {
  app,
  BrowserWindow,
  Menu,
  clipboard,
  Tray,
  Notification,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  net: webNet,
  powerSaveBlocker,
  session,
  shell,
  desktopCapturer,
  screen: displays,
  systemPreferences,
} = require('electron')
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { makeUpdates } = require('./updates.cjs')
const core = require('./core.cjs')
const { makeDevice } = require('./device.cjs')
const { makeTerminalHost } = require('./terminal.cjs')
const { makeOverlay } = require('./overlay.cjs')
const coreWatch = require('./core-watch.cjs')

const ROOT = app.getAppPath()
const DIST = path.join(ROOT, 'dist')
const ICON = path.join(ROOT, 'desktop', 'icon.png')
const HOTKEY = 'CommandOrControl+Shift+M'
const HOTKEY_LABEL = process.platform === 'darwin' ? '⌘⇧M' : 'Ctrl+Shift+M'

// One MERV at a time: two would fight over the bridge's port and both listen
// for the same name.
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

/* ------------------------------------------------------------- settings */

const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json')
const DEFAULTS = {
  writes: false,
  // Always on in the installed app (see alwaysStartAtLogin); kept as a record.
  startAtLogin: true,
  // You chose "Stop using MERV Core": don't join one again by yourself.
  coreDeclined: false,
  phone: false,
  quick: false,
  lockWindows: false,
  updateOffered: null,
  // MERV Core's address, when this computer is a terminal for it (desktop/core.cjs).
  core: '',
  // Let MERV open, list and close apps on this computer (desktop/device.cjs).
  device: true,
  // Let the Terminal app open a shell on this computer (desktop/terminal.cjs).
  // Off until you turn it on: a shell here can do anything you can.
  terminal: false,
  // Say so when MERV Core stops answering (desktop/core-watch.cjs).
  watchCore: true,
  // Its name on the home network (merv-core reachable sets it up), watched
  // when this computer is not its terminal.
  coreLanName: 'merv-core.local',
  // When and where it last answered.
  coreSeen: null,
}

function readSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }
  } catch {
    return { ...DEFAULTS }
  }
}
let settings = readSettings()
function saveSettings(patch) {
  settings = { ...settings, ...patch }
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true })
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2))
}

/** MERV Core this app is a terminal for, or null: then it is its own MERV. Fixed for a run. */
const CORE = core.normalizeCoreAddress(settings.core)

/* ------------------------------------------------------------- PATH */

/**
 * An app opened from the Dock, Start menu or at login does not get the PATH
 * your terminal has, so MCP servers configured as `npx …` or `uvx …` would
 * fail to start. Ask your login shell for its PATH once, the way the terminal
 * would have it.
 */
function adoptShellPath() {
  if (process.platform === 'win32') return
  try {
    const shellBin = process.env.SHELL || '/bin/zsh'
    const out = execFileSync(shellBin, ['-ilc', 'printf "__MERV_PATH__%s" "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const found = out.split('__MERV_PATH__')[1]?.trim()
    if (found) process.env.PATH = found
  } catch {
    /* keep the PATH we were given */
  }
}

/* ------------------------------------------------------------- logs */

const LOG_DIR = path.join(app.getPath('userData'), 'logs')
fs.mkdirSync(LOG_DIR, { recursive: true })
const bridgeLog = fs.createWriteStream(path.join(LOG_DIR, 'bridge.log'), { flags: 'a' })

/* ------------------------------------------------------------- updates */

/** Offer a version out loud at most once a day; the tray always has it. */
const OFFER_AGAIN_MS = 24 * 60 * 60_000
let pageTakesOffers = false
let lastStatus = null

const updates = makeUpdates({
  log: (line) => bridgeLog.write(`${line}\n`),
  onChange(state) {
    refreshTray()
    if (state.status === 'available' && lastStatus !== 'available') offerUpdate()
    lastStatus = state.status
  },
})

/** Hand the page a version to offer, unless it was offered today. */
function offerUpdate() {
  const { status, latest, current } = updates.state
  if (status !== 'available' || !latest || !pageTakesOffers || !win) return
  const last = settings.updateOffered
  if (last?.version === latest && Date.now() - last.at < OFFER_AGAIN_MS) return
  win.webContents.send('update:offer', { version: latest, current })
}

/** Only MERV's own page may talk to this (desktop/preload.cjs). */
const fromOurPage = (event) => Boolean(origin) && String(event.senderFrame?.url ?? '').startsWith(origin)

ipcMain.on('update:ready', (event) => {
  if (!fromOurPage(event)) return
  pageTakesOffers = true
  offerUpdate()
})
ipcMain.on('update:offered', (event, version) => {
  if (!fromOurPage(event) || typeof version !== 'string') return
  saveSettings({ updateOffered: { version, at: Date.now() } })
})

/**
 * Asked by the page itself, after you said yes to its offer. Only as a
 * terminal: the brain is on MERV Core then, and can't reach this app.
 */
ipcMain.handle('update:install', async (event) => {
  if (!CORE || !fromOurPage(event)) return { ok: false, error: 'not available' }
  return updates.install({ beforeRestart: () => (quitting = true) })
})

/**
 * This computer's apps, for the brain wherever it runs (desktop/device.cjs,
 * bridge/devices.mjs). Checked by exact origin, not prefix: these open things.
 */
// The pointer needs the app ready (it opens a window), so it is made on
// first use, which is always after start-up.
let overlay = null
const device = makeDevice(
  shell,
  {
    point: (at, label) => (overlay ??= makeOverlay()).point(at, label),
    startButton: () => (overlay ??= makeOverlay()).startButton(),
    corner: () => (overlay ??= makeOverlay()).corner(),
  },
  captureScreen,
)

/** The screen the mouse is on, as a JPEG small enough to send and to read. */
async function captureScreen() {
  const display = displays.getDisplayNearestPoint(displays.getCursorScreenPoint())
  const scale = Math.min(1, 1600 / (display.size.width * display.scaleFactor))
  const size = {
    width: Math.round(display.size.width * display.scaleFactor * scale),
    height: Math.round(display.size.height * display.scaleFactor * scale),
  }
  // The pointer's "Screenshot taken" label may be in the picture. Left in on
  // purpose: it is what the person at this computer saw.
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
  const source = sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0]
  if (!source) throw new Error('no screen to capture')
  return { data: source.thumbnail.toJPEG(78).toString('base64'), mimeType: 'image/jpeg' }
}
const exactlyOurPage = (event) => {
  try {
    return Boolean(origin) && new URL(String(event.senderFrame?.url ?? '')).origin === new URL(origin).origin
  } catch {
    return false
  }
}
ipcMain.handle('device:info', (event) => {
  if (!exactlyOurPage(event) || !settings.device) return null
  return { ...device.info(), terminal: settings.terminal === true }
})

/** Terminals on this computer, relayed by the page (desktop/terminal.cjs). */
const terminalHost = makeTerminalHost(
  (channel, ...args) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  },
  (label) => void (overlay ??= makeOverlay()).point(null, label),
)
ipcMain.on('term:open', (event, tid, cols, rows) => {
  if (!exactlyOurPage(event)) return
  if (!settings.device || !settings.terminal) {
    event.sender.send('term:end', String(tid ?? ''), 'the Terminal is off on this computer (MERV tray menu)', 1)
    return
  }
  terminalHost.open(tid, cols, rows)
})
ipcMain.on('term:in', (event, tid, d) => {
  if (exactlyOurPage(event) && settings.terminal) terminalHost.write(tid, d)
})
ipcMain.on('term:close', (event, tid) => {
  if (exactlyOurPage(event)) terminalHost.close(tid)
})
ipcMain.handle('device:op', async (event, op, args) => {
  if (!exactlyOurPage(event)) return { error: 'not available' }
  if (!settings.device) return { error: 'App control is turned off on this computer (MERV tray menu).' }
  const result = await device.op(String(op ?? ''), args)
  console.log(`[merv] device ${op}: ${result.error ? `refused (${result.error})` : 'done'}`)
  return result
})

/** Asked by the brain (bridge/app.mjs), over the bridge's IPC channel. */
async function onBridgeMessage(child, msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string') return
  let result
  if (msg.type === 'update:check') result = await updates.check()
  else if (msg.type === 'update:install') result = await updates.install({ beforeRestart: () => (quitting = true) })
  else return
  if (child.connected) child.send({ type: 'reply', id: msg.id, result })
}

async function checkFromTray() {
  const s = await updates.check()
  if (s.status === 'available') {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Install and restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      message: `MERV ${s.latest} is available`,
      detail: `You have ${s.current}. It downloads, installs and restarts MERV on its own; it takes about a minute.`,
    })
    if (response === 0) void installFromTray()
  } else if (s.status === 'current') {
    void dialog.showMessageBox({ type: 'info', message: 'MERV is up to date', detail: `Version ${s.current}.` })
  } else if (s.status === 'error') {
    void dialog.showMessageBox({ type: 'warning', message: 'Could not check for updates', detail: s.error })
  }
}

async function installFromTray() {
  const r = await updates.install({ beforeRestart: () => (quitting = true), delayMs: 500 })
  if (!r.ok) void dialog.showMessageBox({ type: 'warning', message: 'MERV could not update', detail: r.error })
}

function updateMenuItem() {
  const s = updates.state
  switch (s.status) {
    case 'unsupported':
      return { label: `Version ${s.current}`, enabled: false }
    case 'checking':
      return { label: 'Checking for updates…', enabled: false }
    case 'available':
      return { label: `Install update ${s.latest} and restart`, click: () => void installFromTray() }
    case 'downloading':
      return { label: `Downloading update… ${s.progress}%`, enabled: false }
    case 'installing':
      return { label: 'Restarting to update…', enabled: false }
    default:
      return { label: 'Check for updates', click: () => void checkFromTray() }
  }
}

/* ------------------------------------------------------------- interface server */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  // Must be exact: the WebAssembly runtimes for the voice, hand tracking and
  // speech recognition refuse to stream-compile anything else.
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.task': 'application/octet-stream',
  '.binarypb': 'application/octet-stream',
}

function freePort(from, to) {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      if (port > to) return reject(new Error(`no free port in ${from}-${to}`))
      const s = net.createServer()
      s.once('error', () => tryPort(port + 1))
      s.listen(port, '127.0.0.1', () => s.close(() => resolve(port)))
    }
    tryPort(from)
  })
}

/** Serves dist/ on loopback. Static files only; nothing here runs code. */
async function serveInterface() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error('The interface has not been built. Run `npm run desktop` from the project folder.')
  }
  // Inside the range the bridge accepts from localhost (bridge/server.mjs,
  // isDevPort), above the 4173 `vite preview` starts at, so the two can run
  // side by side.
  const port = await freePort(4180, 4199)
  const root = path.resolve(DIST)
  const server = http.createServer((req, res) => {
    if (!hostAllowed(req.headers.host)) {
      res.writeHead(403)
      return res.end()
    }
    const bridgePath = toBridgePath(req.url)
    if (bridgePath !== null) return proxyHttp(req, res, bridgePath)
    let rel
    try {
      rel = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    } catch {
      res.writeHead(400)
      return res.end()
    }
    let file = path.resolve(root, '.' + rel)
    // Never outside dist/, whatever the path says.
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403)
      return res.end()
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html')
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    })
    fs.createReadStream(file).pipe(res)
  })
  server.on('upgrade', (req, socket, head) => {
    const bridgePath = toBridgePath(req.url)
    if (!hostAllowed(req.headers.host) || bridgePath === null) return socket.destroy()
    proxyUpgrade(req, socket, head, bridgePath)
  })
  await new Promise((/** @type {(v?: unknown) => void} */ resolve) => server.listen(port, '127.0.0.1', () => resolve()))
  return { origin: `http://localhost:${port}`, port, server }
}

/* ------------------------------------------------------------- /bridge, for the phone */

/**
 * The phone reaches the bridge through this server, at /bridge, the same way
 * Vite does it for `npm run remote` (vite.config.ts): the bridge stays on
 * loopback, and the page and the bridge share one https:// address that
 * Tailscale provides. On this computer the page still talks to the bridge
 * directly; this route is only what the phone uses.
 */
const BRIDGE_PORT = Number(process.env.MERV_BRIDGE_PORT) || 8787
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]'])
/** This computer's tailnet name while Phone access is on; '' otherwise. */
let publicName = ''

/**
 * Which names this server answers to: loopback, and the tailnet name while
 * phone access is on. Not decoration. The /bridge route forwards requests
 * that carry no Origin (an image, a GET for a file) and the bridge serves
 * those; without this check, a web page that re-points its own domain at
 * 127.0.0.1 (DNS rebinding) could read through it.
 */
function hostAllowed(host) {
  let name
  try {
    name = new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return false
  }
  return LOCAL_NAMES.has(name) || (publicName !== '' && name === publicName)
}

/** '/bridge/health?x' -> '/health?x'; null for anything that isn't /bridge. */
function toBridgePath(url = '/') {
  const m = /^\/bridge(?=[/?]|$)(.*)$/.exec(url)
  if (!m) return null
  return m[1].startsWith('/') ? m[1] : `/${m[1]}`
}

/** Headers for the bridge: everything as sent, except Host, which it checks. */
function forwardHeaders(req) {
  const headers = { ...req.headers, host: `127.0.0.1:${BRIDGE_PORT}` }
  // The lock covers this computer, not the phone. What arrives here under the
  // tailnet name is the phone, and the bridge is told so; nobody else may say it.
  delete headers['x-merv-remote']
  if (!isLoopbackName(req.headers.host)) headers['x-merv-remote'] = '1'
  return headers
}

function isLoopbackName(host) {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

function proxyHttp(req, res, path) {
  const up = http.request(
    { host: '127.0.0.1', port: BRIDGE_PORT, method: req.method, path, headers: forwardHeaders(req) },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(res)
    },
  )
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502)
    res.end()
  })
  req.pipe(up)
}

function proxyUpgrade(req, socket, head, path) {
  const up = net.connect(BRIDGE_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${path} HTTP/1.1`]
    for (const [k, v] of Object.entries(forwardHeaders(req))) {
      for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`)
    }
    up.write(lines.join('\r\n') + '\r\n\r\n')
    if (head?.length) up.write(head)
    socket.pipe(up).pipe(socket)
  })
  up.on('error', () => socket.destroy())
  socket.on('error', () => up.destroy())
}

/* ------------------------------------------------------------- bridge */

let bridge = null
let bridgeStops = 0
let quitting = false

function startBridge(origin) {
  return new Promise((resolve) => {
    const args = [path.join(ROOT, 'bridge', 'server.mjs')]
    if (settings.writes) args.push('--writes')
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        // This binary, run as plain Node.
        ELECTRON_RUN_AS_NODE: '1',
        // "Quick answers" in the tray: a faster model thinking less, for when
        // pace matters more than depth. Your own MERV_MODEL/MERV_EFFORT win.
        ...(settings.quick
          ? { MERV_MODEL: process.env.MERV_MODEL ?? 'sonnet', MERV_EFFORT: process.env.MERV_EFFORT ?? 'low' }
          : {}),
        // The page is served on our own port; name it rather than relying on
        // the bridge's built-in range, so a changed range can't break this.
        MERV_ALLOWED_ORIGINS: [process.env.MERV_ALLOWED_ORIGINS, origin, phone?.addresses.origin]
          .filter(Boolean)
          .join(','),
        // The screen-off "Hello Merv" endpoint exists only while phone access
        // is on (bridge/ask.mjs).
        ...(phone ? { MERV_ASK_TOKEN: phone.token } : {}),
      },
      // The fourth is a message channel: the brain asks the app about updates.
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    bridge = child
    child.on('message', (msg) => void onBridgeMessage(child, msg))
    let settled = false
    let tail = ''
    const onData = (d) => {
      bridgeLog.write(d)
      tail = (tail + d).slice(-4000)
      if (!settled && /bridge listening on/.test(tail)) {
        settled = true
        bridgeStops = 0
        resolve(true)
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', (code) => {
      if (bridge === child) bridge = null
      if (!settled) {
        settled = true
        resolve(false)
      }
      if (quitting || /** @type {any} */ (child).restarting) return
      // The brain died under a running app. Say why if it is the usual reason,
      // otherwise bring it back, but not in a tight loop.
      if (/already in use/.test(tail)) {
        dialog.showErrorBox(
          'MERV could not start',
          'Port 8787 is already in use, probably by MERV running from a terminal (npm start or npm run remote). Stop that one and open the app again.',
        )
        return app.quit()
      }
      if (++bridgeStops <= 5) {
        bridgeLog.write(`\n[desktop] bridge exited (${code}); restarting\n`)
        setTimeout(() => startBridge(origin).then(() => win?.webContents.reload()), 1500 * bridgeStops)
      } else {
        dialog.showErrorBox('MERV stopped', `The bridge keeps exiting. The log is in ${LOG_DIR}.`)
      }
    })
    // A bridge that never reports in still lets the window open; the page
    // shows its own "cannot reach the bridge" message.
    setTimeout(() => {
      if (!settled) {
        settled = true
        resolve(false)
      }
    }, 15_000)
  })
}

function stopBridge() {
  if (!bridge) return
  /** @type {any} */ (bridge).restarting = true
  bridge.kill()
  bridge = null
}

/* ------------------------------------------------------------- window */

let win = null
let tray = null
let origin = ''

function createWindow(hidden) {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 420,
    minHeight: 640,
    show: !hidden,
    title: 'M.E.R.V.',
    backgroundColor: '#01060c',
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(ROOT, 'desktop', 'preload.cjs'),
      // The one rule lifted for MERV's own page: audio without a click, so he
      // can power up at login.
      autoplayPolicy: 'no-user-gesture-required',
      // Keep listening with the window hidden. Without this Chromium throttles
      // a hidden page's timers, and the voice loop runs on timers.
      backgroundThrottling: false,
    },
  })

  // Closing hides: MERV keeps listening in the tray. Quit from the tray menu.
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
  })

  // The page only ever navigates within itself. Anything else leaves the app:
  // a web link opens in your browser, and a Shortcut (MERV running one of
  // your Apple Shortcuts) goes to the Shortcuts app on a Mac.
  const leave = (url) => {
    if (/^https:\/\//i.test(url) || (process.platform === 'darwin' && /^shortcuts:\/\//i.test(url))) {
      void shell.openExternal(url)
    }
  }
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(origin)) return
    e.preventDefault()
    leave(url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    leave(url)
    return { action: 'deny' }
  })

  // The page draws MERV's 3D core; it stops while nobody can see it.
  const shown = (on) => () => win?.webContents.send('window:shown', on)
  win.on('hide', shown(false))
  win.on('minimize', shown(false))
  win.on('show', shown(true))
  win.on('restore', shown(true))
  win.webContents.on('did-finish-load', () => win?.webContents.send('window:shown', win.isVisible() && !win.isMinimized()))

  // A reload (the lock does one) starts a new page, which says when it listens.
  win.webContents.on('did-start-loading', () => (pageTakesOffers = false))

  if (CORE) {
    // The Core is out of reach (switched off, or Tailscale down here): say so
    // in the window, and come back by ourselves when it answers.
    win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 /* aborted: a reload or our own navigation */) return
      if (!String(url).startsWith(CORE)) return
      bridgeLog.write(`[desktop] could not load MERV Core (${code})\n`)
      void win?.loadURL(core.offlinePage(CORE))
      waitForCore()
    })
  }

  // Opened by you: the full start-up show. Started hidden at login: quiet, so
  // nothing plays from a window nobody opened.
  void win.loadURL(`${origin}/?autostart${hidden ? '&quiet' : ''}`)
}

/** Look for the Core every 15 seconds until it answers, then load MERV. */
let waitingForCore = null
function waitForCore() {
  if (waitingForCore) return
  waitingForCore = setInterval(async () => {
    if (!(await core.probeCore(CORE, webNet.fetch))) return
    clearInterval(waitingForCore)
    waitingForCore = null
    // A reconnection, not a start: no show.
    void win?.loadURL(`${origin}/?autostart&quiet`)
  }, 15_000)
}

/** Hand the page one of its lock events (src/ui/useLockGate.ts). */
function pageEvent(name, bringForward) {
  if (!win) return
  if (bringForward) show()
  void win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}))`)
}

function show() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** Bring MERV up and start a turn, as Space does in the page. */
function talk() {
  show()
  void win?.webContents.executeJavaScript(
    "window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))",
  )
}

/* ------------------------------------------------------------- permissions */

function grantMediaToOurPage() {
  const ours = (url) => typeof url === 'string' && url.startsWith(origin)
  // The microphone (and the camera, for gestures and "look at this"). Nothing
  // else, and only for MERV's own page.
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
    done(permission === 'media' && ours(details.requestingUrl ?? wc.getURL()))
  })
  session.defaultSession.setPermissionCheckHandler((wc, /** @type {string} */ permission, requestingOrigin) => {
    return (permission === 'media' || permission === 'microphone' || permission === 'camera') &&
      ours(requestingOrigin)
  })
}

/* ------------------------------------------------------------- start at login */

function linuxAutostartFile() {
  return path.join(os.homedir(), '.config', 'autostart', 'merv.desktop')
}

function setStartAtLogin(on) {
  saveSettings({ startAtLogin: on })
  if (process.platform === 'linux') {
    // Electron's login-item API covers macOS and Windows only.
    const file = linuxAutostartFile()
    if (on) {
      const exe = process.env.APPIMAGE || process.execPath
      const args = app.isPackaged ? '--hidden' : `"${ROOT}" --hidden`
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        `[Desktop Entry]\nType=Application\nName=MERV\nExec="${exe}" ${args}\nX-GNOME-Autostart-enabled=true\n`,
      )
    } else {
      fs.rmSync(file, { force: true })
    }
    return
  }
  app.setLoginItemSettings({
    openAtLogin: on,
    // Windows passes these; macOS reports wasOpenedAtLogin instead.
    args: app.isPackaged ? ['--hidden'] : [ROOT, '--hidden'],
  })
}

/**
 * MERV starts with the computer, always: he is the thing that answers "Hey
 * Merv", and a terminal for MERV Core that is not running is no terminal. The
 * tray no longer offers to turn it off. Only in the installed app, so a dev
 * run does not register itself as a login item.
 */
function alwaysStartAtLogin() {
  if (!app.isPackaged) return
  try {
    setStartAtLogin(true)
  } catch (err) {
    bridgeLog.write(`[desktop] could not set start at login: ${err?.message ?? err}\n`)
  }
}

/**
 * MERV Core by default: on a computer that is not yet a terminal, look for a
 * Core on the tailnet, and if there is one, use it. Quick and silent; with no
 * Tailscale or no Core this computer runs its own MERV as before. Not after
 * you chose "Stop using MERV Core".
 */
async function joinCoreIfThere() {
  if (CORE || settings.coreDeclined) return false
  try {
    const { tailnetPeers, tailnetName } = await phoneModule()
    if (tailnetName().problem) return false
    const found = await core.findCores(tailnetPeers(), coreFetch, 4000)
    if (!found.length) return false
    bridgeLog.write(`[desktop] MERV Core found at ${found[0]}; using it\n`)
    saveSettings({ core: found[0], phone: false })
    relaunch()
    return true
  } catch (err) {
    bridgeLog.write(`[desktop] looking for MERV Core failed: ${err?.message ?? err}\n`)
    return false
  }
}

function openedHidden() {
  if (process.argv.includes('--hidden')) return true
  return process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin === true
}

/* ------------------------------------------------------------- phone access */

/**
 * Phone access: what `npm run remote` does, from the tray. Tailscale gives this
 * app's interface an https:// address that only your own devices can reach;
 * the bridge is told to trust that address, and the screen-off "Hello Merv"
 * endpoint (/ask) is switched on with the phone's token.
 *
 * `tailscale serve` runs as a child of this app, in the foreground, so it ends
 * when phone access is switched off or MERV quits, and leaves nothing behind in
 * your Tailscale configuration. Never `funnel`: that would be the internet.
 *
 * @type {{ bin: string, name: string, token: string,
 *          addresses: { origin: string, app: string, tapToTalk: string, ask: string } } | null}
 */
let phone = null
let serving = null
let servePort = 0

/* ------------------------------------------------------------- always on */

/**
 * While the phone can reach MERV, the computer must not fall asleep under it.
 * This holds off idle sleep only: the screen still turns off, and closing a
 * laptop's lid or choosing Sleep still sleeps (the setup guide covers the
 * lid). Released the moment phone access goes off.
 */
let awakeBlock = null
function keepAwakeForPhone() {
  const want = Boolean(phone)
  if (want && awakeBlock === null) {
    awakeBlock = powerSaveBlocker.start('prevent-app-suspension')
    bridgeLog.write('[desktop] keeping the computer awake for phone access\n')
  } else if (!want && awakeBlock !== null) {
    powerSaveBlocker.stop(awakeBlock)
    awakeBlock = null
  }
}

/**
 * For a computer that signs itself in after a restart (so MERV is back for
 * the phone without anyone at the keyboard): lock Windows as soon as MERV has
 * started at sign-in, so the desktop isn't left open to whoever walks past.
 * MERV keeps running and listening behind the Windows lock screen.
 */
function lockWindowsIfAsked() {
  if (process.platform !== 'win32' || !settings.lockWindows || !openedHidden()) return
  setTimeout(() => {
    bridgeLog.write('[desktop] locking Windows after sign-in, as set in the tray\n')
    const child = spawn('rundll32.exe', ['user32.dll,LockWorkStation'], { stdio: 'ignore', detached: true })
    child.on('error', (err) => bridgeLog.write(`[desktop] could not lock Windows: ${err.message}\n`))
    child.unref()
  }, 8000)
}

async function phoneModule() {
  return import(require('node:url').pathToFileURL(path.join(__dirname, 'phone.mjs')).href)
}

async function setPhoneAccess(on, { quiet = false } = {}) {
  if (on) {
    const { tailnetName, askToken, phoneAddresses } = await phoneModule()
    const found = tailnetName()
    if (found.problem) {
      saveSettings({ phone: false })
      refreshTray()
      if (!quiet) {
        await dialog.showMessageBox({
          type: 'warning',
          message: 'Phone access needs Tailscale',
          detail: found.problem.join('\n'),
        })
      }
      return
    }
    phone = {
      bin: found.bin,
      name: found.name,
      token: askToken(),
      addresses: phoneAddresses(found.name),
    }
    publicName = found.name.toLowerCase()
    saveSettings({ phone: true })
    startServe()
  } else {
    saveSettings({ phone: false })
    stopServe()
    phone = null
    publicName = ''
  }
  // The bridge reads its allowed origins and the /ask token at start.
  stopBridge()
  await startBridge(origin)
  win?.webContents.reload()
  keepAwakeForPhone()
  refreshTray()
  if (on && phone && !quiet) void showPhoneSetup()
}

function startServe() {
  if (!phone || serving) return
  const child = spawn(phone.bin, ['serve', `http://127.0.0.1:${servePort}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serving = child
  let tail = ''
  const note = (d) => {
    bridgeLog.write(`[tailscale] ${d}`)
    tail = (tail + d).slice(-2000)
  }
  child.stdout.on('data', note)
  child.stderr.on('data', note)
  child.on('error', (err) => note(String(err)))
  child.on('exit', (code) => {
    if (serving !== child) return
    serving = null
    if (quitting || !phone) return
    // Most often: HTTPS certificates are not switched on for the tailnet, or
    // on Linux serve needs `tailscale set --operator=$USER` once.
    void setPhoneAccess(false, { quiet: true })
    dialog.showErrorBox(
      'Phone access stopped',
      `Tailscale could not share MERV (exit ${code}).\n\n${tail.trim().slice(-800)}\n\n` +
        'Check that HTTPS certificates are on in the Tailscale admin console (DNS page).' +
        (process.platform === 'linux' ? ' On Linux, run `sudo tailscale set --operator=$USER` once.' : ''),
    )
  })
}

function stopServe() {
  const child = serving
  serving = null
  child?.kill()
}

/** What to put in the phone, with buttons to copy each piece. */
async function showPhoneSetup() {
  if (!phone) return
  const a = phone.addresses
  const choices = [
    ['Copy app link', a.app],
    ['Copy tap-to-talk link', a.tapToTalk],
    ['Copy "Hello Merv" URL', a.ask],
    ['Copy token', phone.token],
  ]
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      title: 'MERV on your phone',
      message: 'MERV is reachable from your phone',
      detail:
        `Your phone must be signed in to the same Tailscale account.\n\n` +
        `App (open in Safari, then Share → Add to Home Screen):\n${a.app}\n\n` +
        `Tap to talk (for Back Tap or a Lock Screen button):\n${a.tapToTalk}\n\n` +
        `"Hello Merv" with the screen off. In the Shortcut's Get Contents of URL:\n` +
        `URL: ${a.ask}\nHeader: Authorization = Bearer <token>\n\n` +
        `The README's "Hello Merv with the screen off" section has the steps.`,
      buttons: [...choices.map(([label]) => label), 'Done'],
      defaultId: choices.length,
      cancelId: choices.length,
      noLink: true,
    })
    if (response >= choices.length) return
    clipboard.writeText(choices[response][1])
  }
}

/* ------------------------------------------------------------- MERV Core */

/**
 * Tell MERV Core that what this window sends comes from a desktop terminal,
 * so the Core puts it behind the lock (bridge/server.mjs, fromPhone). Only on
 * requests to the Core, and only from this app's own session.
 */
function markAsTerminal() {
  const host = new URL(CORE).host
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`https://${host}/*`, `wss://${host}/*`] },
    (details, done) => {
      done({ requestHeaders: { ...details.requestHeaders, 'x-merv-terminal': 'desktop' } })
    },
  )
}

/**
 * The Core's dialogs, in front of MERV's window. Opened from the tray with no
 * window behind them, Windows can put a dialog under everything else, which
 * looks as if the menu item did nothing.
 */
function ask(options) {
  show()
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
}

/** Chromium's network stack (it resolves tailnet names as the system does), bound. */
const coreFetch = (url, init) => webNet.fetch(url, init)

/** Run a tray action; say so, rather than nothing, if it fails. */
function guarded(name, fn) {
  return async () => {
    try {
      await fn()
    } catch (err) {
      bridgeLog.write(`[desktop] ${name} failed: ${err?.stack ?? err}\n`)
      dialog.showErrorBox(`MERV: ${name} failed`, `${err?.message ?? err}\n\nThe details are in ${LOG_DIR}.`)
    } finally {
      tray?.setToolTip('MERV')
    }
  }
}

/** Start again with new settings: which MERV this app is is fixed for a run. */
function relaunch() {
  app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--hidden') })
  app.quit()
}

/**
 * Find MERV Core on your tailnet (or take its address from the clipboard),
 * and make this computer a terminal for it.
 */
async function connectToCore() {
  bridgeLog.write('[desktop] looking for MERV Core\n')
  tray?.setToolTip('MERV: looking for MERV Core…')
  const { tailnetPeers, tailnetName } = await phoneModule()
  const here = tailnetName()
  if (here.problem) {
    await ask({
      type: 'warning',
      message: 'Connecting to MERV Core needs Tailscale on this computer',
      detail: here.problem.join('\n'),
    })
    return
  }
  const peers = tailnetPeers()
  const found = await core.findCores(peers, coreFetch)
  bridgeLog.write(`[desktop] asked ${peers.length} tailnet devices; MERV Core at: ${found.join(', ') || 'none'}\n`)
  // A promise in this Electron, a string in older ones; await takes either.
  const pasted = core.normalizeCoreAddress(String((await clipboard.readText()) ?? "").split(/\s+/)[0])

  let address = null
  if (found.length) {
    const buttons = [...found.slice(0, 3).map((a) => `Connect to ${core.coreLabel(a)}`), 'Cancel']
    const { response } = await ask({
      type: 'question',
      message: found.length === 1 ? `Found MERV Core: ${core.coreLabel(found[0])}` : 'Found MERV Core on more than one device',
      detail: found.map((a) => a).join('\n'),
      buttons,
      cancelId: buttons.length - 1,
      defaultId: 0,
      noLink: true,
    })
    if (response < buttons.length - 1) address = found[response]
    else return
  } else {
    const buttons = pasted ? [`Use ${core.coreLabel(pasted)} (from the clipboard)`, 'Cancel'] : ['OK']
    const { response } = await ask({
      type: 'info',
      message: 'MERV Core was not found on your tailnet',
      detail:
        'Check that the mini PC is on and that Tailscale shows it online.\n\n' +
        'Or give its address: on the mini PC run `merv-core info`, copy the App address ' +
        '(https://…ts.net), then choose Connect to MERV Core again.' +
        (pasted ? `\n\nThe clipboard holds ${pasted}.` : ''),
      buttons,
      cancelId: buttons.length - 1,
      defaultId: 0,
      noLink: true,
    })
    if (!pasted || response !== 0) return
    if (!(await core.probeCore(pasted, coreFetch, 8000))) {
      await ask({
        type: 'warning',
        message: `MERV Core did not answer at ${pasted}`,
        detail: 'Check the address, that the mini PC is on, and that this computer is signed in to Tailscale.',
      })
      return
    }
    address = pasted
  }

  const local = core.readLocalStores()
  const localCount = core.countStores(local)
  const { response, checkboxChecked } = await ask({
    type: 'question',
    message: `Use MERV Core on ${core.coreLabel(address)}?`,
    detail:
      'This computer stops running its own MERV and becomes a terminal for the Core: the same ' +
      'MERV, with the same memory, as on your phone. You keep the window, the voice, the camera ' +
      'and the lock here.\n\n' +
      '• Phone access on this computer turns off: your phone uses the Core from now on.\n' +
      '• Actions run on the mini PC, not on this computer.\n' +
      '• Set up the lock again here (code, face, voice): it now lives on the Core.\n\n' +
      'MERV restarts. You can go back from the tray at any time.',
    buttons: ['Connect and restart', 'Cancel'],
    cancelId: 1,
    defaultId: 0,
    noLink: true,
    ...(localCount
      ? { checkboxLabel: `Copy this computer's memory, tasks and schedule to the Core (${localCount} items)`, checkboxChecked: true }
      : {}),
  })
  if (response !== 0) return
  if (localCount && checkboxChecked) {
    const r = await core.copyToCore(address, local, fetch)
    bridgeLog.write(`[desktop] copy to MERV Core: ${r.message}\n`)
    await ask({
      type: r.ok ? 'info' : 'warning',
      message: r.ok ? 'Copied to MERV Core' : 'Not copied yet',
      detail: r.ok
        ? r.message
        : `${r.message}\n\nYou can do it later: tray → Copy this computer's memory to the Core…`,
    })
  }
  saveSettings({ core: address, phone: false, coreDeclined: false })
  relaunch()
}

/** As a terminal: bring this computer's own MERV's memory to the Core, again or later. */
async function copyMemoryToCore() {
  const local = core.readLocalStores()
  const n = core.countStores(local)
  if (!n) {
    await ask({
      type: 'info',
      message: 'Nothing to copy',
      detail: `This computer's own MERV has no memory, tasks or schedule saved (${core.localHome()}).`,
    })
    return
  }
  const counts = `${local.memory.length} memories, ${local.tasks.length} tasks, ${local.schedule.length} events, ${local.workflows.length} workflows`
  const { response } = await ask({
    type: 'question',
    message: `Copy this computer's memory to MERV Core?`,
    detail:
      `${counts}.\n\nThe Core only adds what it doesn't already have; nothing there is removed, ` +
      'and it keeps a backup of how it was. Nothing on this computer changes.',
    buttons: ['Copy', 'Cancel'],
    cancelId: 1,
    defaultId: 0,
    noLink: true,
  })
  if (response !== 0) return
  const r = await core.copyToCore(CORE, local, fetch)
  bridgeLog.write(`[desktop] copy to MERV Core: ${r.message}\n`)
  await ask({ type: r.ok ? 'info' : 'warning', message: r.ok ? 'Copied to MERV Core' : 'Not copied', detail: r.message })
}

async function leaveCore() {
  const { response } = await ask({
    type: 'question',
    message: 'Stop using MERV Core?',
    detail:
      'This computer runs its own MERV again, with its own memory, as before. MERV Core keeps ' +
      'running for your phone. MERV restarts.',
    buttons: ['Stop using MERV Core', 'Cancel'],
    cancelId: 1,
    defaultId: 1,
    noLink: true,
  })
  if (response !== 0) return
  saveSettings({ core: '', coreDeclined: true })
  relaunch()
}

/* ------------------------------------------------------------- tray */

/**
 * MERV Core's pulse: a notification when it stops answering for five minutes,
 * and when it is back. As a terminal it asks the Core itself; otherwise its
 * name on the home network, once this computer has seen it there.
 */
let watch = null
let watchLine = null
function startCoreWatch() {
  if (watch || !settings.watchCore) return
  const probe = CORE ? coreWatch.healthProbe(CORE, (u, i) => webNet.fetch(u, i)) : coreWatch.lanProbe(settings.coreLanName || 'merv-core.local')
  watch = coreWatch.makeCoreWatch({
    probe,
    load: () => settings.coreSeen ?? {},
    save: (seen) => saveSettings({ coreSeen: seen }),
    notify: (title, body) => {
      bridgeLog.write(`[desktop] ${title}\n`)
      if (Notification.isSupported()) new Notification({ title, body, icon: ICON }).show()
    },
    onChange: (s) => {
      const line = coreWatch.describe(s)
      if (line !== watchLine) {
        watchLine = line
        refreshTray()
      }
    },
  })
  watch.start()
}
function stopCoreWatch() {
  watch?.stop()
  watch = null
  watchLine = null
  refreshTray()
}

function buildTray() {
  const image = nativeImage.createFromPath(ICON).resize({ width: 18, height: 18 })
  tray = new Tray(image)
  tray.setToolTip('MERV')
  refreshTray()
  // On Windows and Linux a left click on the tray icon opens the window.
  tray.on('click', show)
}

function refreshTray() {
  if (!tray) return
  tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open MERV', click: show },
        { label: `Talk to MERV  (${HOTKEY_LABEL})`, click: talk },
        { type: 'separator' },
        { label: 'Lock now', click: () => pageEvent('merv:lock-now', false) },
        { label: 'Lock settings…', click: () => pageEvent('merv:lock-settings', true) },
        { type: 'separator' },
        // As a terminal these are the Core's to set (merv-core actions, /etc/merv/core.env).
        ...(CORE ? [] : [
          {
            label: 'Allow actions (send, click, run Shortcuts)',
            type: /** @type {const} */ ('checkbox'),
            checked: settings.writes,
            click: async (item) => {
              saveSettings({ writes: item.checked })
              stopBridge()
              await startBridge(origin)
              win?.webContents.reload()
            },
          },
          {
            label: 'Quick answers (faster, less thorough)',
            type: /** @type {const} */ ('checkbox'),
            checked: settings.quick,
            click: async (item) => {
              saveSettings({ quick: item.checked })
              stopBridge()
              await startBridge(origin)
              win?.webContents.reload()
            },
          },
        ]),
        {
          label: 'Let MERV open and close apps here',
          type: /** @type {const} */ ('checkbox'),
          checked: settings.device,
          click: (item) => {
            saveSettings({ device: item.checked })
            // The page re-announces itself, or stops, on its next connection.
            win?.webContents.reload()
          },
        },
        {
          label: 'Let MERV open a terminal here',
          type: /** @type {const} */ ('checkbox'),
          checked: settings.terminal,
          click: async (item) => {
            if (item.checked) {
              const { response } = await dialog.showMessageBox({
                type: 'warning',
                buttons: ['Turn on', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
                message: 'Let MERV open a terminal on this computer?',
                detail:
                  'The Terminal app on your MERV screens (your phone too) will be able to open a shell here, ' +
                  'running as you. Only people allowed to manage computers on MERV Core can, only while it allows actions, ' +
                  'and a notice shows here each time. Turn it off here at any time.',
              })
              if (response !== 0) {
                item.checked = false
                return
              }
            } else terminalHost.closeAll()
            saveSettings({ terminal: item.checked })
            win?.webContents.reload()
          },
        },
        ...(process.platform === 'win32'
          ? [
              {
                label: 'Lock Windows after it starts',
                type: /** @type {const} */ ('checkbox'),
                checked: settings.lockWindows,
                click: (item) => saveSettings({ lockWindows: item.checked }),
              },
            ]
          : []),
        { type: 'separator' },
        ...(watchLine ? [{ label: watchLine, enabled: false }] : []),
        {
          label: "Warn me when MERV Core stops answering",
          type: /** @type {const} */ ('checkbox'),
          checked: settings.watchCore,
          click: (item) => {
            saveSettings({ watchCore: item.checked })
            if (item.checked) startCoreWatch()
            else stopCoreWatch()
          },
        },
        ...(CORE
          ? [
              { label: `Using MERV Core on ${core.coreLabel(CORE)}`, enabled: false },
              { label: "Copy this computer's memory to the Core…", click: guarded('Copy to MERV Core', copyMemoryToCore) },
              { label: 'Stop using MERV Core…', click: guarded('Stop using MERV Core', leaveCore) },
            ]
          : [
              {
                label: 'Phone access (Tailscale)',
                type: /** @type {const} */ ('checkbox'),
                checked: Boolean(phone),
                click: (item) => void setPhoneAccess(item.checked),
              },
              { label: 'Phone setup…', enabled: Boolean(phone), click: () => void showPhoneSetup() },
              { label: 'Connect to MERV Core…', click: guarded('Connect to MERV Core', connectToCore) },
            ]),
        { type: 'separator' },
        updateMenuItem(),
        { label: 'Open logs folder', click: () => void shell.openPath(LOG_DIR) },
        { label: 'Quit MERV', click: () => app.quit() },
      ]),
  )
}

/* ------------------------------------------------------------- lifecycle */

app.on('second-instance', show)
app.on('activate', show)
app.on('before-quit', () => {
  quitting = true
  stopServe()
  stopBridge()
})
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  terminalHost.closeAll()
})
// Hidden windows count as open; MERV quits only from the tray.
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  adoptShellPath()
  if (process.platform === 'darwin') {
    // macOS asks once, with the reason from Info.plist (package.json build.mac).
    await systemPreferences.askForMediaAccess('microphone').catch(() => false)
  }
  alwaysStartAtLogin()
  if (await joinCoreIfThere()) return

  if (CORE) {
    // A terminal: MERV is the Core's page, over Tailscale. Nothing of MERV's
    // own runs here (no bridge, no phone access, no local server).
    origin = CORE
    bridgeLog.write(`[desktop] terminal for MERV Core at ${CORE}\n`)
    grantMediaToOurPage()
    markAsTerminal()
    createWindow(openedHidden())
    buildTray()
    updates.start()
    startCoreWatch()
    lockWindowsIfAsked()
    if (!globalShortcut.register(HOTKEY, talk)) {
      bridgeLog.write(`\n[desktop] could not register ${HOTKEY}; another app holds it\n`)
    }
    return
  }

  let served
  try {
    served = await serveInterface()
  } catch (err) {
    dialog.showErrorBox('MERV could not start', String(err?.message ?? err))
    return app.quit()
  }
  origin = served.origin
  servePort = served.port
  grantMediaToOurPage()

  // Phone access was on last time: bring it back quietly. Tailscale often
  // starts after MERV at login, so if it isn't up yet, keep the setting and
  // look again every half minute for ten minutes, without any dialog.
  if (settings.phone) {
    const { tailnetName, askToken, phoneAddresses } = await phoneModule()
    const found = tailnetName()
    if (found.problem) {
      let tries = 0
      const retry = setInterval(() => {
        if (phone || !settings.phone || ++tries > 20) return clearInterval(retry)
        if (!tailnetName().problem) {
          clearInterval(retry)
          void setPhoneAccess(true, { quiet: true })
        }
      }, 30_000)
    } else {
      phone = { bin: found.bin, name: found.name, token: askToken(), addresses: phoneAddresses(found.name) }
      publicName = found.name.toLowerCase()
      startServe()
      keepAwakeForPhone()
    }
  }

  await startBridge(origin)
  createWindow(openedHidden())
  buildTray()
  updates.start()
  startCoreWatch()
  lockWindowsIfAsked()

  if (!globalShortcut.register(HOTKEY, talk)) {
    bridgeLog.write(`\n[desktop] could not register ${HOTKEY}; another app holds it\n`)
  }
})
