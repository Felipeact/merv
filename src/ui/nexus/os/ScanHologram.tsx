import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ExternalLink, ScanLine, X } from 'lucide-react'
import { create } from 'zustand'
import { useReducedMotion } from 'framer-motion'
import { mono, orb, raj } from '../theme'
import { Markdown } from './ui'
import { openApp } from './wm'

type Fact = { label: string; value: string }
type Link = { title: string; url: string }
type ScanState = {
  open: boolean
  title: string
  done: boolean
  markdown: string
  facts: Fact[]
  links: Link[]
  error: string | null
  started: number
}

export const useScan = create<ScanState>(() => ({ open: false, title: '', done: false, markdown: '', facts: [], links: [], error: null, started: 0 }))

export function scanStart(title: string) {
  useScan.setState({ open: true, title: title || 'SCANNING', done: false, markdown: '', facts: [], links: [], error: null, started: Date.now() })
}
export function scanShow(r: { title?: string; markdown?: string; facts?: Fact[]; links?: Link[]; error?: string | null }) {
  const s = useScan.getState()
  // Never flash the result: the beam gets at least one full sweep.
  const wait = Math.max(0, 1600 - (Date.now() - s.started))
  if (!s.open) scanStart(r.title ?? '')
  setTimeout(
    () =>
      useScan.setState({
        open: true,
        done: true,
        title: r.title || useScan.getState().title,
        markdown: r.markdown ?? '',
        facts: r.facts ?? [],
        links: r.links ?? [],
        error: r.error ?? null,
      }),
    s.open ? wait : 1600,
  )
}
export const scanClose = () => useScan.setState({ open: false })

/** Scan with a job of our own (the Analyzer, the CHECK button): animate until it answers. */
export async function scan(title: string, job: () => Promise<{ markdown?: string; facts?: Fact[]; links?: Link[] }>) {
  scanStart(title)
  try {
    scanShow({ title, ...(await job()) })
  } catch (e) {
    scanShow({ title, error: (e as Error).message })
  }
}

/** Climbs fast, then slows, and only reaches 100 when the scan is done. */
function useProgress(done: boolean, started: number) {
  const [p, setP] = useState(0)
  useEffect(() => {
    if (done) {
      setP(100)
      return
    }
    setP(0)
    const t = setInterval(() => {
      const s = (Date.now() - started) / 1000
      setP(Math.min(96, Math.round(100 * (1 - Math.exp(-s / 6)))))
    }, 90)
    return () => clearInterval(t)
  }, [done, started])
  return p
}

/** Words arriving, as if read off the beam. */
function useTyped(text: string, on: boolean) {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!on) {
      setN(0)
      return
    }
    setN(0)
    const step = Math.max(3, Math.round(text.length / 90))
    const t = setInterval(() => setN((x) => (x >= text.length ? (clearInterval(t), x) : x + step)), 16)
    return () => clearInterval(t)
  }, [text, on])
  return text.slice(0, n)
}

function Particles() {
  const ref = useRef<HTMLCanvasElement>(null)
  const calm = useReducedMotion()
  useEffect(() => {
    const c = ref.current
    if (!c || calm) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    let raf = 0
    const dots = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), v: 0.0015 + Math.random() * 0.004, s: Math.random() * 1.8 + 0.4 }))
    const draw = () => {
      const w = (c.width = c.clientWidth * 2)
      const h = (c.height = c.clientHeight * 2)
      ctx.clearRect(0, 0, w, h)
      for (const d of dots) {
        d.y -= d.v
        if (d.y < 0) {
          d.y = 1
          d.x = Math.random()
        }
        ctx.fillStyle = `rgba(0,245,255,${0.25 + d.s / 4})`
        ctx.fillRect(d.x * w, d.y * h, d.s * 2, d.s * 6)
      }
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [calm])
  return <canvas ref={ref} className="sh-particles" />
}

/**
 * The scanning hologram. MERV opens it by voice (ui_scan), the Analyzer and
 * the system check open it too: a beam sweeps the glass while the work runs,
 * then the findings type themselves in.
 */
export function ScanHologram() {
  const s = useScan()
  const p = useProgress(s.done, s.started)
  const typed = useTyped(s.markdown, s.done)

  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { action: string; title: string; markdown: string; facts: Fact[]; links: Link[] }
      if (d.action === 'start') scanStart(d.title)
      else if (d.action === 'show') scanShow(d)
      else scanClose()
    }
    window.addEventListener('merv:scan', on)
    return () => window.removeEventListener('merv:scan', on)
  }, [])

  useEffect(() => {
    if (!s.open) return
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      scanClose()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [s.open])

  return (
    <AnimatePresence>
      {s.open && (
        <motion.div
          className="sh"
          initial={{ opacity: 0, scale: 0.9, rotateX: 14, y: 30 }}
          animate={{ opacity: 1, scale: 1, rotateX: 4, y: 0 }}
          exit={{ opacity: 0, scale: 0.92, rotateX: 14, y: 30 }}
          transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          role="dialog"
          aria-label={s.title}
        >
          <div className="sh-grid" />
          <Particles />
          {!s.done && <motion.div className="sh-beam" animate={{ top: ['-6%', '100%'] }} transition={{ duration: 1.6, repeat: Infinity, ease: 'linear' }} />}
          <i className="c-tl" />
          <i className="c-tr" />
          <i className="c-bl" />
          <i className="c-br" />
          <header className="sh-head">
            <ScanLine size={18} />
            <div>
              <h2 style={{ ...orb }}>{s.title.toUpperCase()}</h2>
              <p style={{ ...mono }}>{s.done ? (s.error ? 'SCAN FAILED' : 'ANALYSIS COMPLETE') : 'SCANNING · ACQUIRING DATA'}</p>
            </div>
            <b className="sh-pct" style={{ ...orb }}>
              {p}%
            </b>
            <button className="sh-x" onClick={scanClose} aria-label="Close">
              <X size={16} />
            </button>
          </header>
          <div className="sh-bar">
            <motion.i animate={{ width: `${p}%` }} transition={{ duration: 0.2 }} />
          </div>
          <div className="sh-body">
            {!s.done && (
              <div className="sh-wait" style={{ ...mono }}>
                {['MAPPING SOURCES', 'CROSS-REFERENCING', 'EXTRACTING SIGNAL', 'COMPILING'].map((t, i) => (
                  <motion.span key={t} initial={{ opacity: 0 }} animate={{ opacity: p > i * 22 ? 1 : 0.25 }}>
                    {p > i * 22 + 18 ? '✓' : '›'} {t}
                  </motion.span>
                ))}
              </div>
            )}
            {s.done && s.error && <p className="sh-error" style={{ ...raj }}>{s.error}</p>}
            {s.done && s.facts.length > 0 && (
              <div className="sh-facts">
                {s.facts.map((f, i) => (
                  <motion.div key={f.label} className="sh-fact" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 * i }}>
                    <small style={{ ...mono }}>{f.label}</small>
                    <b style={{ ...raj }}>{f.value}</b>
                  </motion.div>
                ))}
              </div>
            )}
            {s.done && typed && <Markdown text={typed} />}
            {s.done && s.links.length > 0 && (
              <div className="sh-links">
                {s.links.map((l) => (
                  <button key={l.url} onClick={() => openApp('web', l.url)} style={{ ...raj }}>
                    <ExternalLink size={12} /> {l.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
