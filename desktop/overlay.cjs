/**
 * MERV's pointer: so you can see him working on this computer.
 *
 * When the brain opens an app or a page here (desktop/device.cjs), a small
 * glowing pointer glides to where it is acting — Chrome's address bar, the
 * Start button — taps, and shows what it is doing ("Going to linkedin.com"),
 * then fades. It is drawn in a transparent window over the screen that takes
 * no clicks and never takes focus, so it cannot get between you and what you
 * are doing, or between the keys MERV types and Chrome.
 */

const { BrowserWindow, screen } = require('electron')

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI",system-ui,sans-serif}
#p{position:absolute;left:0;top:0;transform:translate(-100px,-100px);transition:transform .65s cubic-bezier(.2,.8,.2,1),opacity .4s;opacity:0;will-change:transform}
#p.on{opacity:1}
#p svg{filter:drop-shadow(0 0 6px #22e0ff) drop-shadow(0 0 14px rgba(34,224,255,.55))}
#r{position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:2px solid #22e0ff;opacity:0}
#r.go{animation:tap .7s ease-out}
@keyframes tap{0%{transform:scale(.3);opacity:1}100%{transform:scale(2.2);opacity:0}}
#l{position:absolute;left:24px;top:22px;white-space:nowrap;padding:5px 11px;border-radius:12px;font-size:13px;letter-spacing:.02em;
 color:#eafcff;background:rgba(4,22,30,.88);border:1px solid rgba(34,224,255,.6);box-shadow:0 0 14px rgba(34,224,255,.35)}
#l b{color:#22e0ff;font-weight:600;margin-right:6px}
</style></head><body><div id="p"><div id="r"></div>
<svg width="26" height="30" viewBox="0 0 26 30"><path d="M2 2 L2 24 L8 18.5 L12.5 28 L16.5 26 L12 16.8 L20 16.8 Z" fill="#0b2a33" stroke="#22e0ff" stroke-width="2" stroke-linejoin="round"/></svg>
<div id="l"><b>MERV</b><span id="t"></span></div></div>
<script>
const p=document.getElementById('p'),r=document.getElementById('r'),t=document.getElementById('t');let hide=0
window.point=(x,y,label)=>{t.textContent=label||'';if(!p.classList.contains('on')){p.style.transition='none';p.style.transform='translate('+(x-120)+'px,'+(y+90)+'px)';p.offsetWidth;p.style.transition=''}
p.classList.add('on');p.style.transform='translate('+x+'px,'+y+'px)';clearTimeout(hide)
setTimeout(()=>{r.classList.remove('go');r.offsetWidth;r.classList.add('go')},650)
hide=setTimeout(()=>p.classList.remove('on'),3200)}
</script></body></html>`

function makeOverlay() {
  let win = null
  let ready = null
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let closeTimer

  function windowFor(display) {
    const b = display.bounds
    if (win && !win.isDestroyed()) {
      win.setBounds(b)
      return ready
    }
    win = new BrowserWindow({
      ...b,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: { sandbox: true, contextIsolation: true, javascript: true },
    })
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces?.(true)
    win.on('closed', () => {
      win = null
      ready = null
    })
    ready = win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`).catch(() => {})
    return ready
  }

  /**
   * Show the pointer at (x, y) in screen coordinates, with a label. With no
   * point it goes to the middle of the screen the cursor is on.
   */
  async function point(at, label) {
    try {
      const display = at ? screen.getDisplayNearestPoint(at) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const b = display.bounds
      const x = Math.round((at?.x ?? b.x + b.width / 2) - b.x)
      const y = Math.round((at?.y ?? b.y + b.height / 3) - b.y)
      await windowFor(display)
      if (!win) return
      if (!win.isVisible()) win.showInactive()
      await win.webContents.executeJavaScript(`point(${x},${y},${JSON.stringify(String(label ?? '').slice(0, 80))})`)
      // Gone a little after the pointer has faded, so nothing sits over the
      // screen between actions.
      clearTimeout(closeTimer)
      closeTimer = setTimeout(() => win?.hide(), 3800)
    } catch {
      /* the pointer is a courtesy; an action never fails for want of it */
    }
  }

  /** Where the Start button is: the bottom-left of the primary work area,
   *  or the taskbar's centre on Windows 11's centred layout. Near enough. */
  function startButton() {
    const d = screen.getPrimaryDisplay()
    const taskbarBottom = d.bounds.y + d.bounds.height - 24
    const centred = process.platform === 'win32' && /^10\.0\.2[2-9]/.test(require('node:os').release())
    return { x: centred ? d.bounds.x + d.bounds.width / 2 - 200 : d.bounds.x + 24, y: taskbarBottom }
  }

  /** The top-right corner of the screen the mouse is on: for a notice that
   *  stays up (a live view) without covering what is being looked at. */
  function corner() {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    return { x: d.bounds.x + d.bounds.width - 300, y: d.bounds.y + 24 }
  }

  return { point, startButton, corner }
}

module.exports = { makeOverlay }
