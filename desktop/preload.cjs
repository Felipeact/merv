/**
 * The few things the desktop app tells MERV's page, and the one thing the page
 * tells it back. Everything else the page does goes through the bridge, as in
 * the browser.
 *
 *   onUpdateOffer(fn)      — a newer version is ready to offer (desktop/updates.cjs)
 *   updateOffered(version) — MERV has asked you about it; don't ask again today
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
  updateOffered(version) {
    ipcRenderer.send('update:offered', String(version ?? ''))
  },
})
