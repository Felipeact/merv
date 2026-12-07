import { useRef, type PointerEvent as RPE, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import { Maximize2, Minimize2, Minus, X } from 'lucide-react'
import { clampRect, useWM, type Win } from './wm'
import { mono, orb, rgb } from '../theme'

type Props = {
  win: Win
  title: string
  icon: ReactNode
  color: string
  phone: boolean
  children: ReactNode
  /** A status line in the title bar ("3 devices", "LIVE"). */
  status?: ReactNode
}

/**
 * The glass window every app lives in. Dragging and resizing move the element
 * directly and save once at the end, so a drag never re-renders the app inside.
 */
export function Window({ win, title, icon, color, phone, children, status }: Props) {
  const { focus, close, minimize, toggleMax, place } = useWM.getState()
  const el = useRef<HTMLDivElement>(null)
  const full = phone || win.max

  function track(e: RPE, kind: 'move' | 'e' | 's' | 'se' | 'w') {
    if (full || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    focus(win.id)
    const start = { px: e.clientX, py: e.clientY, x: win.x, y: win.y, w: win.w, h: win.h }
    let r = { x: win.x, y: win.y, w: win.w, h: win.h }
    const node = el.current
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - start.px
      const dy = ev.clientY - start.py
      if (kind === 'move') r = { ...r, x: start.x + dx, y: start.y + dy }
      if (kind === 'e' || kind === 'se') r = { ...r, w: start.w + dx }
      if (kind === 's' || kind === 'se') r = { ...r, h: start.h + dy }
      if (kind === 'w') r = { ...r, x: start.x + dx, w: start.w - dx }
      r = clampRect(r)
      if (node) {
        node.style.left = `${r.x}px`
        node.style.top = `${r.y}px`
        node.style.width = `${r.w}px`
        node.style.height = `${r.h}px`
      }
    }
    const onUp = () => {
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onUp)
      target.removeEventListener('pointercancel', onUp)
      place(win.id, r)
    }
    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onUp)
    target.addEventListener('pointercancel', onUp)
  }

  const style = full
    ? { zIndex: 60 + win.z }
    : { left: win.x, top: win.y, width: win.w, height: win.h, zIndex: 60 + win.z }

  return (
    <motion.div
      ref={el}
      className={`nx-win ${full ? 'full' : ''}`}
      style={{ ...style, ['--ac' as string]: color, ['--ac-rgb' as string]: rgb(color) }}
      initial={{ opacity: 0, scale: 0.94, y: 18 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.94, y: 18 }}
      transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      onPointerDownCapture={() => focus(win.id)}
      role="dialog"
      aria-label={title}
    >
      <header className="nx-win-bar" onPointerDown={(e) => track(e, 'move')} onDoubleClick={() => !phone && toggleMax(win.id)}>
        <span className="nx-win-icon" style={{ color }}>{icon}</span>
        <span className="nx-win-title" style={{ ...orb }}>{title}</span>
        {status && <span className="nx-win-status" style={{ ...mono }}>{status}</span>}
        <span className="nx-win-ctl" onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={() => minimize(win.id)} aria-label="Minimise">
            <Minus size={14} />
          </button>
          {!phone && (
            <button onClick={() => toggleMax(win.id)} aria-label={win.max ? 'Restore' : 'Maximise'}>
              {win.max ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
          <button className="x" onClick={() => close(win.id)} aria-label="Close">
            <X size={15} />
          </button>
        </span>
      </header>
      <div className="nx-win-body">{children}</div>
      {!full && (
        <>
          <i className="nx-win-rs e" onPointerDown={(e) => track(e, 'e')} />
          <i className="nx-win-rs w" onPointerDown={(e) => track(e, 'w')} />
          <i className="nx-win-rs s" onPointerDown={(e) => track(e, 's')} />
          <i className="nx-win-rs se" onPointerDown={(e) => track(e, 'se')} />
        </>
      )}
      <i className="c-tl" />
      <i className="c-br" />
    </motion.div>
  )
}
