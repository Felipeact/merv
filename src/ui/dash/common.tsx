import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useStore, type Phase, type View } from '../../store'
import { Icon } from './Icon'

/** A shared empty list for selectors: a fresh `[]` per read loops zustand. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const NONE: any[] = []

export function Panel({
  title,
  right,
  className = '',
  children,
}: {
  title?: ReactNode
  right?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={`dpanel ${className}`}>
      <i className="dpanel-c dpanel-tl" />
      <i className="dpanel-c dpanel-br" />
      {(title || right) && (
        <header className="dpanel-head">
          <h3>{title}</h3>
          {right}
        </header>
      )}
      <div className="dpanel-body">{children}</div>
    </section>
  )
}

export function LinkBtn({ to, children }: { to: View; children: ReactNode }) {
  const setView = useStore((s) => s.setView)
  return (
    <button className="dlink" onClick={() => setView(to)}>
      {children} <Icon name="chevron" size={12} />
    </button>
  )
}

export const phaseWords: Record<Phase, string> = {
  offline: 'Offline',
  boot: 'Initialising…',
  dormant: 'Standby — say “Hey MERV”',
  waking: 'Online',
  listening: 'Listening…',
  thinking: 'Processing…',
  tooling: 'Working…',
  speaking: 'Responding…',
}

/** "In 42m", "In 5h 12m", "Now", "Done" — relative to `now`. */
export function until(startIso: string, endIso: string, now: number) {
  const s = Date.parse(startIso)
  const e = Date.parse(endIso)
  if (now >= e) return 'Done'
  if (now >= s) return 'Now'
  const m = Math.round((s - now) / 60000)
  if (m < 60) return `In ${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `In ${h}h ${m % 60}m`
  return `In ${Math.floor(h / 24)}d`
}

export function ago(at: number | string, now = Date.now()) {
  const t = typeof at === 'number' ? at : Date.parse(at)
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** A ticking clock, re-rendering once a second. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

/**
 * A live waveform drawn from the mic / speech level, as a row of bars.
 * Painted on a canvas in its own animation loop so the store's sixty updates a
 * second never re-render React.
 */
export function LiveWave({ bars = 48, className = '', mirror = false }: { bars?: number; className?: string; mirror?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const hist = new Array(bars).fill(0)
    let raf = 0
    let frame = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      if (frame++ % 2) return
      const { level, phase } = useStore.getState()
      const live = phase !== 'offline' && phase !== 'dormant'
      const idle = (Math.sin(Date.now() / 400) * 0.5 + 0.5) * 0.08
      hist.push(Math.min(1, (live ? level * 1.6 : 0) + idle + Math.random() * 0.04))
      hist.shift()
      const w = (c.width = c.clientWidth * devicePixelRatio)
      const h = (c.height = c.clientHeight * devicePixelRatio)
      ctx.clearRect(0, 0, w, h)
      const accent = getComputedStyle(c).color
      ctx.fillStyle = accent
      ctx.shadowColor = accent
      ctx.shadowBlur = 8 * devicePixelRatio
      const bw = w / bars
      hist.forEach((v, i) => {
        const k = mirror ? hist[bars - 1 - i] : v
        const bh = Math.max(2 * devicePixelRatio, k * h * 0.9)
        ctx.globalAlpha = 0.35 + 0.65 * Math.min(1, k * 2)
        ctx.fillRect(i * bw + bw * 0.25, (h - bh) / 2, bw * 0.5, bh)
      })
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [bars, mirror])
  return <canvas ref={ref} className={`livewave ${className}`} />
}

/** A decorative, CSS-animated waveform in a given colour. `active` makes it move. */
export function MiniWave({ colour, active, bars = 22 }: { colour: string; active: boolean; bars?: number }) {
  return (
    <span className={`miniwave ${active ? 'on' : ''}`} style={{ color: colour }}>
      {Array.from({ length: bars }, (_, i) => (
        <i
          key={i}
          style={{
            animationDelay: `${(i * 97) % 700}ms`,
            height: `${20 + ((i * 53) % 70)}%`,
          }}
        />
      ))}
    </span>
  )
}

/** A circular gauge. */
export function Ring({ value, label, sub }: { value: number; label: string; sub?: string }) {
  const r = 30
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(100, value))
  const hot = v >= 85
  return (
    <div className={`ring ${hot ? 'hot' : ''}`}>
      <svg viewBox="0 0 80 80">
        <circle cx="40" cy="40" r={r} className="ring-track" />
        <circle
          cx="40"
          cy="40"
          r={r}
          className="ring-fill"
          strokeDasharray={`${(c * v) / 100} ${c}`}
          transform="rotate(-90 40 40)"
        />
      </svg>
      <div className="ring-text">
        <b>{label}</b>
        <span>{Math.round(v)}%</span>
      </div>
      {sub && <small>{sub}</small>}
    </div>
  )
}

/** A simple modal. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  return (
    <div className="dmodal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dmodal">
        <header>
          <h3>{title}</h3>
          <button className="dicon" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </div>
  )
}

/** Converts a datetime-local input value into an ISO string, or undefined. */
export const fromLocal = (v: string) => (v ? new Date(v).toISOString() : undefined)

/** A datetime-local value for `minutes` from now, rounded to five. */
export function localIn(minutes: number) {
  const d = new Date(Date.now() + minutes * 60000)
  d.setMinutes(Math.round(d.getMinutes() / 5) * 5, 0, 0)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
