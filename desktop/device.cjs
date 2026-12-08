/**
 * This computer's apps, for MERV wherever his brain runs.
 *
 * With the PC as a terminal for MERV Core, the brain is on another machine and
 * cannot start anything here. So the Core asks, over the page's own socket
 * (bridge/devices.mjs), and this file does it: find an installed app by name
 * and open it, open a web page (in Chrome if asked), list what is running,
 * close an app. It works the same when the bridge is local.
 *
 * Deliberately a short list of things, not a shell: an app is opened the way
 * the Start menu or the Dock would open it, by its shortcut, and nothing here
 * runs a command line the brain wrote.
 */

const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const PLATFORM = process.platform

/** Where installed apps are listed, per platform. */
function appDirs() {
  const home = os.homedir()
  if (PLATFORM === 'win32') {
    return [
      path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(home, 'Desktop'),
      path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
    ]
  }
  if (PLATFORM === 'darwin') {
    return ['/Applications', '/System/Applications', '/System/Applications/Utilities', path.join(home, 'Applications')]
  }
  return ['/usr/share/applications', '/usr/local/share/applications', path.join(home, '.local', 'share', 'applications'), '/var/lib/snapd/desktop/applications', '/var/lib/flatpak/exports/share/applications']
}

/** Uninstallers and help files are not apps anyone asks to open. */
const NOT_AN_APP = /\b(uninstall|uninst|readme|help|documentation|license|release notes|website|support)\b/i

/** Every installed app: [{ name, target }]. Cached for a minute. */
let cache = { at: 0, list: [] }
function installedApps() {
  if (Date.now() - cache.at < 60_000) return cache.list
  const found = new Map()
  const walk = (dir, depth) => {
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (PLATFORM === 'darwin' && e.name.endsWith('.app')) {
        add(e.name.slice(0, -4), full)
      } else if (e.isDirectory()) {
        if (depth < 3) walk(full, depth + 1)
      } else if (PLATFORM === 'win32' && /\.(lnk|url|appref-ms)$/i.test(e.name)) {
        add(e.name.replace(/\.(lnk|url|appref-ms)$/i, ''), full)
      } else if (PLATFORM === 'linux' && e.name.endsWith('.desktop')) {
        add(desktopEntryName(full) || e.name.slice(0, -8), full)
      }
    }
  }
  const add = (name, target) => {
    if (!name || NOT_AN_APP.test(name)) return
    const key = name.toLowerCase()
    if (!found.has(key)) found.set(key, { name, target })
  }
  for (const d of appDirs()) walk(d, 0)
  cache = { at: Date.now(), list: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)) }
  return cache.list
}

function desktopEntryName(file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    if (/^NoDisplay=true/m.test(text)) return ''
    return (/^Name=(.+)$/m.exec(text) || [])[1]?.trim() || ''
  } catch {
    return ''
  }
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * The installed app a spoken name means. Exact beats prefix beats every word
 * present; among equals the shortest name wins ("Chrome" is Google Chrome, not
 * Chrome Remote Desktop). Exported for tests.
 */
function bestMatch(apps, wanted) {
  const w = norm(wanted)
  if (!w) return null
  const words = w.split(' ')
  let best = null
  let bestScore = 0
  for (const app of apps) {
    const n = norm(app.name)
    let score = 0
    if (n === w) score = 100
    else if (n.split(' ').includes(w) && words.length === 1) score = 70
    else if (n.startsWith(w)) score = 60
    else if (words.every((x) => n.includes(x))) score = 40
    if (!score) continue
    score -= n.length / 100
    if (score > bestScore) {
      best = app
      bestScore = score
    }
  }
  return best
}

const run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? null : String(stdout)),
    )
  })

const detached = (cmd, args) => {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => {})
  child.unref()
}

/** Chrome's own executable on Windows, so a URL never passes through cmd. */
function windowsChrome() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
  for (const r of roots) {
    const exe = path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')
    if (fs.existsSync(exe)) return exe
  }
  return null
}

/**
 * Send Chrome's open window to a page in the tab it is already showing.
 *
 * Starting chrome.exe with an address always opens a new tab, so "go to
 * LinkedIn" after "open Chrome" piled up a tab per request. There is no
 * command line for "this tab", so on Windows this does what a person would:
 * bring Chrome to the front, Ctrl+L, type the address, Enter. It checks that
 * Chrome really is the window in front before typing a single key, so the
 * keys can never land in another app; if it is not, it reports so and the
 * caller opens a new tab instead. The address reaches PowerShell in an
 * environment variable, never inside the script.
 */
const WIN_SAME_TAB = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class MervWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@
$p = Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { exit 2 }
$h = $p.MainWindowHandle
if ([MervWin]::IsIconic($h)) { [void][MervWin]::ShowWindow($h, 9) }
$sh = New-Object -ComObject WScript.Shell
[void]$sh.AppActivate($p.Id)
[void][MervWin]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 250
$fg = [MervWin]::GetForegroundWindow()
$fp = 0
[void][MervWin]::GetWindowThreadProcessId($fg, [ref]$fp)
if ((Get-Process -Id $fp).ProcessName -ne 'chrome') { exit 3 }
# Where Chrome is, so MERV's pointer can go to its address bar first.
$r = New-Object MervWin+RECT
[void][MervWin]::GetWindowRect($h, [ref]$r)
[Console]::Out.WriteLine("RECT $($r.Left) $($r.Top) $($r.Right) $($r.Bottom)")
[Console]::Out.Flush()
Start-Sleep -Milliseconds 700
$keys = [regex]::Replace($env:MERV_URL, '[+^%~(){}\[\]]', '{$0}')
$sh.SendKeys('^l'); Start-Sleep -Milliseconds 120
$sh.SendKeys($keys); Start-Sleep -Milliseconds 60
$sh.SendKeys('{ENTER}')
exit 0
`

/** Same tab in the Chrome that is open. Resolves true if it did it.
 *  `onWindow` gets Chrome's window rectangle just before the typing. */
function chromeSameTab(href, onWindow = /** @type {(r: { left: number, top: number, right: number, bottom: number }) => void} */ (() => {})) {
  return new Promise((resolve) => {
    if (PLATFORM === 'win32') {
      const child = spawn(
        'powershell.exe',
        // Encoded, so the script's own quotes survive the command line intact.
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WIN_SAME_TAB, 'utf16le').toString('base64')],
        { windowsHide: true, env: { ...process.env, MERV_URL: href } },
      )
      const timer = setTimeout(() => child.kill(), 10_000)
      let out = ''
      child.stdout.on('data', (d) => {
        out += d
        const m = /RECT (-?\d+) (-?\d+) (-?\d+) (-?\d+)/.exec(out)
        if (m) {
          onWindow({ left: +m[1], top: +m[2], right: +m[3], bottom: +m[4] })
          out = ''
        }
      })
      child.on('error', () => resolve(false))
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code === 0)
      })
    } else if (PLATFORM === 'darwin') {
      // Chrome's own scripting: no keystrokes. The address is passed as an
      // argument, not written into the script.
      execFile(
        'osascript',
        [
          '-e', 'on run argv',
          '-e', 'if application "Google Chrome" is not running then error "not running"',
          '-e', 'tell application "Google Chrome"',
          '-e', 'if (count of windows) = 0 then error "no window"',
          '-e', 'set URL of active tab of front window to item 1 of argv',
          '-e', 'activate',
          '-e', 'end tell',
          '-e', 'end run',
          href,
        ],
        { timeout: 10_000 },
        (err) => resolve(!err),
      )
    } else {
      resolve(false)
    }
  })
}

/** `start` for a bare registered name (chrome, notepad). The name is checked
 *  to be plain word characters before it gets here. */
const winStart = (name) =>
  spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${name}"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  })
    .on('error', () => {})
    .unref()

/** The ops the Core may ask for. `shell` is Electron's, passed in. */
/**
 * Power, per platform. Shut down and restart wait a minute on Windows, with
 * Windows' own warning on screen, so whoever is at the computer can save their
 * work or stop it ("cancel" here, or `shutdown /a`).
 */
const POWER = {
  win32: {
    shutdown: ['shutdown.exe', ['/s', '/t', '60', '/c', 'MERV: this computer shuts down in one minute. Ask MERV to cancel, or run shutdown /a.']],
    restart: ['shutdown.exe', ['/r', '/t', '60', '/c', 'MERV: this computer restarts in one minute. Ask MERV to cancel, or run shutdown /a.']],
    cancel: ['shutdown.exe', ['/a']],
    sleep: ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']],
    lock: ['rundll32.exe', ['user32.dll,LockWorkStation']],
  },
  darwin: {
    shutdown: ['osascript', ['-e', 'tell application "System Events" to shut down']],
    restart: ['osascript', ['-e', 'tell application "System Events" to restart']],
    sleep: ['pmset', ['sleepnow']],
    lock: ['pmset', ['displaysleepnow']],
  },
  linux: {
    shutdown: ['systemctl', ['poweroff']],
    restart: ['systemctl', ['reboot']],
    sleep: ['systemctl', ['suspend']],
    lock: ['loginctl', ['lock-session']],
  },
}
/**
 * Music: the keys on a keyboard's media row, pressed for the user, so it is
 * whatever player has the media session (Spotify, a browser tab). Windows
 * takes them as virtual-key codes through WScript.Shell; the Mac and Linux
 * ask the player directly.
 */
const MEDIA_KEYS = { play_pause: 179, next: 176, previous: 177, volume_up: 175, volume_down: 174, mute: 173 }
const MAC_SPOTIFY = {
  play_pause: 'playpause',
  next: 'next track',
  previous: 'previous track',
  volume_up: 'set sound volume to (sound volume + 10)',
  volume_down: 'set sound volume to (sound volume - 10)',
}
const LINUX_MEDIA = { play_pause: ['play-pause'], next: ['next'], previous: ['previous'], volume_up: ['volume', '0.1+'], volume_down: ['volume', '0.1-'] }

const POWER_SAYS = {
  shutdown: PLATFORM === 'win32' ? 'Shutting down in one minute' : 'Shutting down',
  restart: PLATFORM === 'win32' ? 'Restarting in one minute' : 'Restarting',
  cancel: 'Shutdown cancelled',
  sleep: 'Going to sleep',
  lock: 'Locked',
}

/**
 * @param shell     Electron's shell
 * @param overlay   MERV's pointer (desktop/overlay.cjs), or null
 * @param capture   () => Promise<{ data, mimeType }>: the screen, as a JPEG
 */
function makeDevice(shell, overlay = null, capture = null) {
  const show = (at, label) => void overlay?.point(at, label)
  const atStart = () => overlay?.startButton() ?? null

  async function openApp({ name }) {
    const wanted = String(name ?? '').trim().slice(0, 120)
    if (!wanted) return { error: 'Say which app.' }
    const app = bestMatch(installedApps(), wanted)
    show(atStart(), `Opening ${app?.name ?? wanted}`)
    if (app) {
      if (PLATFORM === 'linux') detached('gtk-launch', [path.basename(app.target, '.desktop')])
      else {
        const err = await shell.openPath(app.target)
        if (err) return { error: `${app.name} would not open: ${err}` }
      }
      return { text: `Opened ${app.name}.` }
    }
    // Not in the Start menu: Windows still knows apps registered by name
    // (chrome, msedge, notepad, calc), which `start` resolves.
    if (PLATFORM === 'win32' && /^[\w .-]+$/.test(wanted)) {
      winStart(wanted.replace(/ /g, ''))
      return { text: `Asked Windows to start "${wanted}". If nothing opens, it is not installed under that name.` }
    }
    return { error: `No app called "${wanted}" is installed here.` }
  }

  async function openUrl({ url, browser, tab }) {
    let u
    try {
      u = new URL(String(url ?? '').trim())
    } catch {
      try {
        u = new URL(`https://${String(url ?? '').trim()}`)
      } catch {
        return { error: 'That is not a web address.' }
      }
    }
    if (!/^https?:$/.test(u.protocol)) return { error: 'Only http and https pages can be opened.' }
    const href = u.href
    if (String(browser ?? '').toLowerCase().includes('chrome')) {
      // In the tab already showing, unless a new one was asked for. Falls
      // through to a new tab when Chrome is not open or would not come forward.
      const label = `Going to ${u.host.replace(/^www\./, '')}`
      if (PLATFORM !== 'win32') show(null, label)
      const sameTab =
        tab !== 'new' &&
        (await chromeSameTab(href, (w) => show({ x: w.left + Math.min(320, (w.right - w.left) / 3), y: w.top + 52 }, label)))
      if (sameTab) return { text: `Went to ${u.host} in Chrome.` }
      if (PLATFORM === 'win32') show(null, `Opening ${u.host.replace(/^www\./, '')} in a new tab`)
      if (PLATFORM === 'win32') {
        const exe = windowsChrome()
        if (!exe) return { error: 'Google Chrome is not installed on this computer.' }
        detached(exe, [href])
      } else if (PLATFORM === 'darwin') detached('open', ['-a', 'Google Chrome', href])
      else detached('google-chrome', [href])
      return { text: `Opened ${u.host} in Chrome.` }
    }
    show(null, `Opening ${u.host.replace(/^www\./, '')}`)
    await shell.openExternal(href)
    return { text: `Opened ${u.host} in the default browser.` }
  }

  async function listApps({ query }) {
    const q = norm(query ?? '')
    const all = installedApps().map((a) => a.name)
    const list = q ? all.filter((n) => q.split(' ').every((w) => norm(n).includes(w))) : all
    return { text: list.length ? list.slice(0, 200).join('\n') : 'No installed app matches that.' }
  }

  async function runningApps() {
    let names = []
    if (PLATFORM === 'win32') {
      const out = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + "`t" + $_.MainWindowTitle }',
      ])
      names = (out ?? '').split(/\r?\n/).filter(Boolean).map((l) => l.replace('\t', ' — '))
    } else if (PLATFORM === 'darwin') {
      const out = await run('osascript', ['-e', 'tell application "System Events" to get name of every process whose background only is false'])
      names = (out ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    } else {
      const out = await run('ps', ['-eo', 'comm='])
      names = [...new Set((out ?? '').split('\n').map((s) => s.trim()).filter(Boolean))]
    }
    return { text: names.length ? names.join('\n') : 'Could not list the running apps.' }
  }

  async function closeApp({ name }) {
    const wanted = String(name ?? '').trim()
    if (!/^[\w .+-]{1,80}$/.test(wanted)) return { error: 'Say the app by its name.' }
    show(null, `Closing ${wanted}`)
    if (PLATFORM === 'win32') {
      // Politely: the same as clicking its close button, so unsaved work asks.
      const proc = wanted.replace(/\.exe$/i, '').replace(/ /g, '')
      const out = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `$p = Get-Process | Where-Object { $_.MainWindowTitle -and ($_.ProcessName -like '*${proc}*' -or $_.MainWindowTitle -like '*${wanted}*') }; ` +
          `$p | ForEach-Object { [void]$_.CloseMainWindow() }; $p.Count`,
      ])
      const n = Number(String(out ?? '').trim()) || 0
      return n ? { text: `Closed ${wanted}.` } : { error: `${wanted} does not seem to be open.` }
    }
    if (PLATFORM === 'darwin') {
      const out = await run('osascript', ['-e', `tell application "${wanted}" to quit`])
      return out === null ? { error: `${wanted} does not seem to be open.` } : { text: `Closed ${wanted}.` }
    }
    const out = await run('pkill', ['-x', wanted])
    return out === null ? { error: `${wanted} does not seem to be open.` } : { text: `Closed ${wanted}.` }
  }

  /**
   * What is on the screen. Never silent: whoever is at the computer sees MERV
   * say he took it, the same as the camera's light.
   */
  async function screenshot({ from, live }) {
    if (!capture) return { error: 'This MERV app cannot take screenshots. Update it.' }
    // A live view says so on every frame, in a corner, so it stays up for as
    // long as the watching does and covers nothing being watched.
    if (live) show(overlay?.corner?.() ?? null, `Live view${from ? ` for ${from}` : ''}`)
    else show(null, `Screenshot taken${from ? ` for ${from}` : ''}`)
    const shot = await capture()
    return { text: 'Screenshot of the screen.', data: shot.data, mimeType: shot.mimeType }
  }

  async function power({ action }) {
    const cmd = POWER[PLATFORM]?.[action]
    if (!cmd) return { error: `"${action}" is not something MERV can do to this computer.` }
    show(null, POWER_SAYS[action] ?? action)
    // A beat for the pointer to be seen before the screen goes.
    if (action === 'sleep' || action === 'lock') await new Promise((r) => setTimeout(r, 1200))
    const ok = await run(cmd[0], cmd[1])
    if (ok === null && action === 'cancel') return { error: 'There was no shutdown to cancel.' }
    if (ok === null) return { error: `Could not ${action} this computer.` }
    return { text: `${POWER_SAYS[action]}.` }
  }

  /**
   * Spotify, through the app on this computer: the media keys, what is
   * playing, and opening a Spotify link or search in the app.
   */
  async function media({ action, uri }) {
    const a = String(action ?? '')
    if (a === 'open') {
      // spotify:search:..., spotify:playlist:..., or an open.spotify.com link.
      const u = String(uri ?? '').trim()
      const ok = /^spotify:(search|track|album|playlist|artist|show|episode):[\w%.:+ -]{1,200}$/.test(u) || /^https:\/\/open\.spotify\.com\/[\w/?=&.-]{1,200}$/.test(u)
      if (!ok) return { error: 'That is not a Spotify link.' }
      await shell.openExternal(u.replace(/ /g, '%20'))
      return { text: 'Opened in Spotify.' }
    }
    if (a === 'now_playing') {
      if (PLATFORM === 'win32') {
        const out = await run('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          "(Get-Process Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object -First 1).MainWindowTitle",
        ])
        const t = String(out ?? '').trim()
        if (!t) return { text: JSON.stringify({ running: false }) }
        // "Spotify", "Spotify Premium" or "Spotify Free" when paused; "Artist - Song" when playing.
        if (/^Spotify( (Premium|Free))?$/i.test(t)) return { text: JSON.stringify({ running: true, playing: false }) }
        const [artist, ...rest] = t.split(' - ')
        return { text: JSON.stringify({ running: true, playing: true, artist, title: rest.join(' - ') || t }) }
      }
      if (PLATFORM === 'darwin') {
        const out = await run('osascript', ['-e', 'if application "Spotify" is running then tell application "Spotify" to return (player state as string) & "\t" & (artist of current track) & "\t" & (name of current track) & "\t" & (album of current track)'])
        const [state, artist, title, album] = String(out ?? '').trim().split('\t')
        if (!state) return { text: JSON.stringify({ running: false }) }
        return { text: JSON.stringify({ running: true, playing: state === 'playing', artist, title, album }) }
      }
      const out = await run('playerctl', ['-p', 'spotify', 'metadata', '--format', '{{status}}\t{{artist}}\t{{title}}\t{{album}}'])
      const [state, artist, title, album] = String(out ?? '').trim().split('\t')
      if (!state) return { text: JSON.stringify({ running: false }) }
      return { text: JSON.stringify({ running: true, playing: state === 'Playing', artist, title, album }) }
    }
    if (!(a in MEDIA_KEYS)) return { error: `"${a}" is not a music control.` }
    let ok
    if (PLATFORM === 'win32') {
      ok = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject WScript.Shell).SendKeys([char]${MEDIA_KEYS[a]})`])
    } else if (PLATFORM === 'darwin') {
      ok = MAC_SPOTIFY[a] ? await run('osascript', ['-e', `tell application "Spotify" to ${MAC_SPOTIFY[a]}`]) : null
    } else {
      ok = LINUX_MEDIA[a] ? await run('playerctl', ['-p', 'spotify', ...LINUX_MEDIA[a]]) : null
    }
    return ok === null ? { error: 'The music control did not work. Is Spotify open?' } : { text: 'Done.' }
  }

  /** A line on this screen, for things the page does itself (the camera). */
  async function notice({ label }) {
    show(null, String(label ?? '').slice(0, 80))
    return { text: 'shown' }
  }

  const OPS = {
    open_app: openApp,
    open_url: openUrl,
    list_apps: listApps,
    running_apps: runningApps,
    close_app: closeApp,
    screenshot,
    power,
    notice,
    media,
  }

  return {
    info: () => ({ name: os.hostname(), platform: PLATFORM }),
    async op(name, args) {
      const fn = OPS[name]
      if (!fn) return { error: `This MERV app cannot "${name}". Update it.` }
      try {
        return await fn(args && typeof args === 'object' ? args : {})
      } catch (err) {
        return { error: String(err?.message ?? err) }
      }
    },
  }
}

module.exports = { makeDevice, bestMatch }
