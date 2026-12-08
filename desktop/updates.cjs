/**
 * Updates: MERV keeps itself current from the same place you installed it.
 *
 * The Windows installer is published as the `desktop-latest` release on
 * GitHub (.github/workflows/desktop-windows.yml), next to a `latest.yml` that
 * names its version and checksum. electron-updater reads that file, and that
 * is the whole channel: no server of ours, no account.
 *
 * Nothing installs without you. A check only looks; when a newer version is
 * there, MERV offers it out loud (src/App.tsx) and in the tray, and downloads
 * and installs it only when you say yes there, pick it in the tray, or ask him
 * to (bridge/app.mjs). The download is checked against the SHA-512 in
 * latest.yml before it runs.
 *
 * Windows only: a Mac app has to be signed to update itself, and the Linux
 * build is not published. A build from source (version 0.0.0) never updates.
 */

const { app } = require('electron')

const CHECK_EVERY_MS = 6 * 60 * 60_000
const FIRST_CHECK_MS = 60_000

/** One short line out of whatever electron-updater threw. */
function short(err) {
  const text = String(err?.message ?? err ?? 'unknown error')
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|net::ERR_/i.test(text)) return 'no internet connection'
  if (/404/.test(text)) return 'no published update found'
  if (/sha512 checksum mismatch/i.test(text)) return 'the download was damaged; try again'
  return text.split('\n')[0].slice(0, 160)
}

/**
 * @param {{ log: (line: string) => void, onChange: (state: object) => void }} opts
 */
function makeUpdates({ log, onChange }) {
  const supported = app.isPackaged && process.platform === 'win32' && app.getVersion() !== '0.0.0'

  let state = {
    supported,
    status: supported ? 'idle' : 'unsupported', // idle | checking | current | available | downloading | installing | error
    current: app.getVersion(),
    latest: null,
    progress: 0,
    error: null,
    checkedAt: null,
  }
  const set = (patch) => {
    state = { ...state, ...patch }
    onChange(state)
  }

  /** @type {import('electron-updater').AppUpdater | null} */
  let updater = null
  if (supported) {
    updater = require('electron-updater').autoUpdater
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    updater.allowDowngrade = false
    updater.logger = {
      info: (m) => log(`[update] ${m}`),
      warn: (m) => log(`[update] ${m}`),
      error: (m) => log(`[update] ${m}`),
      debug: () => {},
    }
    let shown = 0
    updater.on('download-progress', (p) => {
      const pct = Math.floor(p.percent ?? 0)
      // The tray shows this; every tenth is plenty.
      if (pct >= shown + 10 || pct === 100) {
        shown = pct
        set({ progress: pct })
      }
    })
  }

  const busy = () => ['checking', 'downloading', 'installing'].includes(state.status)

  async function check() {
    if (!updater || busy()) return state
    set({ status: 'checking', error: null })
    try {
      const r = await updater.checkForUpdates()
      const latest = r?.updateInfo?.version ?? null
      const newer = r?.isUpdateAvailable ?? Boolean(latest && latest !== state.current)
      set({ status: newer ? 'available' : 'current', latest, checkedAt: Date.now() })
    } catch (err) {
      log(`[update] check failed: ${err?.stack ?? err}`)
      set({ status: 'error', error: short(err), checkedAt: Date.now() })
    }
    return state
  }

  /**
   * Download, then restart into the installer. Resolves once the download is
   * done and the restart is booked, so whoever asked can say so first.
   * @param {{ beforeRestart?: () => void, delayMs?: number }} [opts]
   */
  async function install({ beforeRestart = () => {}, delayMs = 5000 } = {}) {
    if (!updater) {
      return { ok: false, error: 'Updates only work in the installed Windows app.' }
    }
    if (busy()) {
      return state.status === 'checking'
        ? { ok: false, error: 'Still checking for updates; ask again in a moment.' }
        : { ok: true, version: state.latest, already: true }
    }
    if (state.status !== 'available') await check()
    if (state.status === 'current') return { ok: false, error: `MERV is already up to date (version ${state.current}).` }
    if (state.status !== 'available') return { ok: false, error: `Could not check for updates: ${state.error}.` }

    set({ status: 'downloading', progress: 0, error: null })
    try {
      try {
        await updater.downloadUpdate()
      } catch (err) {
        // A release replaced mid-download leaves a file that does not match the
        // checksum. Read latest.yml again and fetch once more before giving up.
        if (!/sha512 checksum mismatch/i.test(String(err?.message ?? err))) throw err
        log('[update] checksum mismatch; checking again and retrying once')
        const r = await updater.checkForUpdates()
        if (r?.updateInfo?.version) set({ latest: r.updateInfo.version })
        set({ progress: 0 })
        await updater.downloadUpdate()
      }
    } catch (err) {
      log(`[update] download failed: ${err?.stack ?? err}`)
      set({ status: 'available', error: short(err) })
      return { ok: false, error: `The download failed: ${short(err)}.` }
    }
    set({ status: 'installing', progress: 100 })
    setTimeout(() => {
      beforeRestart()
      // Silent install over the top, then start MERV again.
      updater.quitAndInstall(true, true)
    }, delayMs)
    return { ok: true, version: state.latest }
  }

  function start() {
    if (!updater) return
    setTimeout(() => void check(), FIRST_CHECK_MS).unref?.()
    setInterval(() => void check(), CHECK_EVERY_MS).unref?.()
  }

  return { get state() { return state }, check, install, start }
}

module.exports = { makeUpdates }
