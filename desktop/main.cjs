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
  Tray,
  dialog,
  globalShortcut,
  nativeImage,
  session,
  shell,
  systemPreferences,
} = require('electron')
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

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
const DEFAULTS = { writes: false, startAtLogin: false }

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
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return { origin: `http://localhost:${port}`, server }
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
        // The page is served on our own port; name it rather than relying on
        // the bridge's built-in range, so a changed range can't break this.
        MERV_ALLOWED_ORIGINS: [process.env.MERV_ALLOWED_ORIGINS, origin].filter(Boolean).join(','),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    bridge = child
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
      if (quitting || child.restarting) return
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
  bridge.restarting = true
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

  void win.loadURL(`${origin}/?autostart`)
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
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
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

function openedHidden() {
  if (process.argv.includes('--hidden')) return true
  return process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin === true
}

/* ------------------------------------------------------------- tray */

function buildTray() {
  const image = nativeImage.createFromPath(ICON).resize({ width: 18, height: 18 })
  tray = new Tray(image)
  tray.setToolTip('MERV')
  const refresh = () =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open MERV', click: show },
        { label: `Talk to MERV  (${HOTKEY_LABEL})`, click: talk },
        { type: 'separator' },
        {
          label: 'Allow actions (send, click, run Shortcuts)',
          type: 'checkbox',
          checked: settings.writes,
          click: async (item) => {
            saveSettings({ writes: item.checked })
            stopBridge()
            await startBridge(origin)
            win?.webContents.reload()
          },
        },
        {
          label: 'Start with this computer',
          type: 'checkbox',
          checked: settings.startAtLogin,
          click: (item) => setStartAtLogin(item.checked),
        },
        { type: 'separator' },
        { label: 'Open logs folder', click: () => void shell.openPath(LOG_DIR) },
        { label: 'Quit MERV', click: () => app.quit() },
      ]),
    )
  refresh()
  // On Windows and Linux a left click on the tray icon opens the window.
  tray.on('click', show)
}

/* ------------------------------------------------------------- lifecycle */

app.on('second-instance', show)
app.on('activate', show)
app.on('before-quit', () => {
  quitting = true
  stopBridge()
})
app.on('will-quit', () => globalShortcut.unregisterAll())
// Hidden windows count as open; MERV quits only from the tray.
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  adoptShellPath()
  if (process.platform === 'darwin') {
    // macOS asks once, with the reason from Info.plist (package.json build.mac).
    await systemPreferences.askForMediaAccess('microphone').catch(() => false)
  }

  let served
  try {
    served = await serveInterface()
  } catch (err) {
    dialog.showErrorBox('MERV could not start', String(err?.message ?? err))
    return app.quit()
  }
  origin = served.origin
  grantMediaToOurPage()

  await startBridge(origin)
  createWindow(openedHidden())
  buildTray()

  if (!globalShortcut.register(HOTKEY, talk)) {
    bridgeLog.write(`\n[desktop] could not register ${HOTKEY}; another app holds it\n`)
  }
})
