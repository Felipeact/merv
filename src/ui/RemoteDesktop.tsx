import { memo, useEffect, useRef, useState } from 'react'
import { BRIDGE_WS_URL } from '../config'

/**
 * A remote desktop (RDP or VNC) on a blade: the user's browser joins the
 * connection MERV Core holds to an enrolled computer (bridge/remote-desktop.mjs)
 * through guacd, using Apache Guacamole's own browser client. A real
 * remote-desktop stream, not refreshed screenshots.
 *
 * The blade carries a one-time ticket (60 seconds, one use) the bridge minted
 * for this view; the socket goes to /desktop next to the agent socket. With
 * MERV's actions on, the view also takes the user's mouse, touch and keyboard
 * (keys only while it has focus: click it first); otherwise it only watches,
 * and the Core enforces that, not this page.
 */

const desktopUrl = () => `${BRIDGE_WS_URL.replace(/\/+$/, '')}/desktop`

type Phase = 'connecting' | 'live' | 'ended'

export const RemoteDesktop = memo(function RemoteDesktop({ ticket, control }: { ticket: string; control: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('connecting')
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let gone = false
    const undo: Array<() => void> = []
    // Loaded on first use: most sessions never open a remote desktop.
    import('guacamole-common-js').then(({ default: Guacamole }) => {
      const box = host.current
      if (gone || !box) return
      const tunnel = new Guacamole.WebSocketTunnel(desktopUrl())
      const client = new Guacamole.Client(tunnel)
      const display = client.getDisplay()
      const screen: HTMLElement = display.getElement()
      box.appendChild(screen)
      undo.push(() => screen.remove())

      const fit = () => {
        const w = display.getWidth()
        const h = display.getHeight()
        if (!w || !h) return
        const r = box.getBoundingClientRect()
        display.scale(Math.min(r.width / w, r.height / h))
      }
      display.onresize = fit
      const ro = new ResizeObserver(fit)
      ro.observe(box)
      undo.push(() => ro.disconnect())

      client.onstatechange = (s: number) => {
        if (s === Guacamole.Client.State.CONNECTED) setPhase('live')
        if (s === Guacamole.Client.State.DISCONNECTED) setPhase('ended')
      }
      const failed = (status: { message?: string; code?: number }) => {
        setPhase('ended')
        setNote(
          status?.code === 769
            ? 'This view has expired. Ask MERV to show it again.'
            : status?.code === 516
              ? 'The remote desktop is no longer open.'
              : status?.message && !/^\d+$/.test(status.message)
                ? status.message
                : 'The connection to the remote desktop closed.',
        )
      }
      client.onerror = failed
      tunnel.onerror = failed

      if (control) {
        const send = (e: { state: unknown }) => client.sendMouseState(e.state, true)
        const mouse = new Guacamole.Mouse(screen)
        mouse.onEach(['mousedown', 'mouseup', 'mousemove'], send)
        const touch = new Guacamole.Mouse.Touchscreen(screen)
        touch.onEach(['mousedown', 'mouseup', 'mousemove'], send)
        const keyboard = new Guacamole.Keyboard(box)
        keyboard.onkeydown = (keysym: number) => {
          client.sendKeyEvent(1, keysym)
          return false
        }
        keyboard.onkeyup = (keysym: number) => client.sendKeyEvent(0, keysym)
        undo.push(() => keyboard.reset())
        // Keys typed here are for the remote computer, not for MERV's own
        // shortcuts (F, D, X, … are window listeners): keep them in here.
        const keep = (e: KeyboardEvent) => e.stopPropagation()
        for (const t of ['keydown', 'keyup', 'keypress'] as const) box.addEventListener(t, keep)
        undo.push(() => {
          for (const t of ['keydown', 'keyup', 'keypress'] as const) box.removeEventListener(t, keep)
        })
      }

      const r = box.getBoundingClientRect()
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      client.connect(
        `ticket=${encodeURIComponent(ticket)}&width=${Math.round(r.width * dpr)}&height=${Math.round(r.height * dpr)}`,
      )
      undo.push(() => client.disconnect())
    }).catch(() => {
      if (!gone) {
        setPhase('ended')
        setNote('The remote-desktop viewer could not be loaded.')
      }
    })
    return () => {
      gone = true
      for (const f of undo.reverse()) f()
    }
  }, [ticket, control])

  return (
    <div className="bl-desktop-wrap">
      <div
        ref={host}
        className={`bl-desktop${control ? ' bl-desktop-control' : ''}`}
        // Focusable, so keys reach the remote computer only after a click here.
        tabIndex={control ? 0 : -1}
        aria-label={control ? 'Remote desktop. Click to type into it.' : 'Remote desktop, view only.'}
      />
      {phase !== 'live' && (
        <p className="bl-desktop-note">{phase === 'connecting' ? 'Connecting to the remote desktop…' : (note ?? 'The remote desktop view has ended.')}</p>
      )}
      {phase === 'live' && <span className="bl-desktop-badge">{control ? 'LIVE · CONTROL' : 'LIVE · VIEW ONLY'}</span>}
    </div>
  )
})
