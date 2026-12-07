/**
 * The few things the desktop app tells MERV's page, and the one thing the page
 * tells it back. Everything else the page does goes through the bridge, as in
 * the browser.
 *
 *   onUpdateOffer(fn)      — a newer version is ready to offer (desktop/updates.cjs)
 *   updateOffered(version) — MERV has asked you about it; don't ask again today
 *   installUpdate()        — you said yes to the offer; install it. Only as a
 *                            terminal for MERV Core, whose brain can't reach
 *                            this app (desktop/main.cjs refuses it otherwise)
 *   deviceInfo()           — this computer's name and platform, or null when
 *                            app control is off (desktop/device.cjs)
 *   deviceOp(op, args)     — open, list or close apps here, asked by the brain
 *                            over the page's socket (bridge/devices.mjs)
 *   onWindowShown(fn)      — the window was shown or hidden. The page can't
 *                            tell by itself: with background throttling off
 *                            (so MERV hears his name from the tray) Chromium
 *                            reports the page as visible all the time.
 */

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('mervDesktop', {
  onUpdateOffer(fn) {
    if (typeof fn !== 'function') return
    ipcRenderer.on('update:offer', (_event, info) => {
      fn({ version: String(info?.version ?? ''), current: String(info?.current ?? '') })
    })
    ipcRenderer.send('update:ready')
  },
  onWindowShown(fn) {
    if (typeof fn !== 'function') return
    ipcRenderer.on('window:shown', (_event, shown) => fn(Boolean(shown)))
  },
  deviceInfo() {
    return ipcRenderer.invoke('device:info')
  },
  deviceOp(op, args) {
    return ipcRenderer.invoke('device:op', String(op ?? ''), args ?? {})
  },
  installUpdate() {
    return ipcRenderer.invoke('update:install')
  },
  updateOffered(version) {
    ipcRenderer.send('update:offered', String(version ?? ''))
  },
})
