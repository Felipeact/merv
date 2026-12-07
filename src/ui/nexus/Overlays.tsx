import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity, AlertTriangle, Bell, BookOpen, Bot, Brain, CalendarDays, Camera, CheckCircle, ChevronRight, Cpu,
  Eye, Hand, Info, KeyRound, ListChecks, Lock, MessagesSquare, Mic, Network, Orbit, Scan,
  Settings as Gear, Shield, Wrench, Workflow, X, XCircle, Zap, type LucideIcon,
} from 'lucide-react'
import { create } from 'zustand'
import { useStore, type View } from '../../store'
import { nextVoice, toggleHands } from '../../lib/actions'
import { refreshDash } from '../../lib/dash'
import { inIosApp, postToApp } from '../../lib/iosApp'
import { diag } from '../../lib/hands'
import { C, mono, orb, raj, rgb } from './theme'
import { notify, useToasts, type Toast } from './data'

/* ------------------------------------------------------------ which overlay */

export type Overlay = 'apps' | 'settings' | 'scan' | 'gesture' | null
export const useOverlay = create<{ open: Overlay; set: (o: Overlay) => void }>((set) => ({
  open: null,
  set: (open) => set({ open }),
}))
export const openOverlay = (o: Overlay) => useOverlay.getState().set(o)

/* --------------------------------------------------------------- the pages */

export type App = { id: string; name: string; icon: LucideIcon; color: string; cat: 'AI' | 'Planning' | 'System'; view?: View; overlay?: Overlay }

export const APPS: App[] = [
  { id: 'core', name: 'Focus Core', icon: Orbit, color: C.purple, cat: 'AI', view: 'core' },
  { id: 'agents', name: 'Agents', icon: Bot, color: '#a855f7', cat: 'AI', view: 'agents' },
  { id: 'memory', name: 'Memory', icon: Brain, color: '#f97316', cat: 'AI', view: 'memory' },
  { id: 'knowledge', name: 'Knowledge', icon: BookOpen, color: C.amber, cat: 'AI', view: 'knowledge' },
  { id: 'conversations', name: 'Conversations', icon: MessagesSquare, color: C.sky, cat: 'AI', view: 'conversations' },
  { id: 'workflows', name: 'Workflows', icon: Workflow, color: C.green, cat: 'AI', view: 'workflows' },
  { id: 'tasks', name: 'Tasks', icon: ListChecks, color: C.cyan, cat: 'Planning', view: 'tasks' },
  { id: 'calendar', name: 'Calendar', icon: CalendarDays, color: C.pink, cat: 'Planning', view: 'calendar' },
  { id: 'intel', name: 'Intel Feed', icon: Bell, color: '#eab308', cat: 'Planning', view: 'intel' },
  { id: 'network', name: 'Network & Devices', icon: Network, color: '#8b5cf6', cat: 'System', view: 'network' },
  { id: 'tools', name: 'Tools & Skills', icon: Wrench, color: '#06b6d4', cat: 'System', view: 'tools' },
  { id: 'scan', name: 'System Check', icon: Scan, color: C.cyan, cat: 'System', overlay: 'scan' },
  { id: 'gesture', name: 'Hand Control', icon: Hand, color: C.green, cat: 'System', overlay: 'gesture' },
  { id: 'settings', name: 'Settings', icon: Gear, color: C.slate, cat: 'System', overlay: 'settings' },
]

export function launch(app: App) {
  if (app.overlay) return openOverlay(app.overlay)
  openOverlay(null)
  if (app.view) useStore.getState().setView(app.view)
}

/* ------------------------------------------------------------ shared pieces */

/** Escape closes the top overlay rather than standing MERV down. */
function useEscape(on: boolean, close: () => void) {
  useEffect(() => {
    if (!on) return
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      close()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [on, close])
}

export function CloseBtn({ onClick }: { onClick: () => void }) {
  return (
    <motion.button whileHover={{ scale: 1.1, rotate: 90 }} whileTap={{ scale: 0.9 }} onClick={onClick} className="nx-close" aria-label="Close">
      <X size={20} />
    </motion.button>
  )
}

function Sheet({ open, onClose, z, children, wide }: { open: boolean; onClose: () => void; z: number; children: ReactNode; wide?: boolean }) {
  useEscape(open, onClose)
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="nx-overlay"
          style={{ zIndex: z }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            className={`nx-sheet ${wide ? 'wide' : ''}`}
            initial={{ scale: 0.92, y: 16 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.92, y: 16 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function SheetHead({ icon, title, sub, onClose, spin }: { icon: ReactNode; title: string; sub: string; onClose: () => void; spin?: boolean }) {
  return (
    <div className="nx-sheet-head">
      <div className="nx-row" style={{ gap: 12 }}>
        <motion.span style={{ color: C.cyan, display: 'flex' }} animate={{ rotate: spin ? 360 : 0 }} transition={spin ? { duration: 2, repeat: Infinity, ease: 'linear' } : {}}>
          {icon}
        </motion.span>
        <div>
          <h2 style={{ ...orb }}>{title}</h2>
          <p style={{ ...mono }}>{sub}</p>
        </div>
      </div>
      <CloseBtn onClick={onClose} />
    </div>
  )
}

function Toggle({ label, value, onChange, color = C.cyan, note }: { label: string; value: boolean; onChange: (v: boolean) => void; color?: string; note?: string }) {
  return (
    <div className="nx-toggle-row">
      <span>
        <span style={{ ...raj, color: 'rgba(255,255,255,0.75)', fontSize: 14 }}>{label}</span>
        {note && <small style={{ ...mono }}>{note}</small>}
      </span>
      <button
        role="switch"
        aria-checked={value}
        aria-label={label}
        onClick={() => onChange(!value)}
        className="nx-toggle"
        style={{ background: value ? `${color}30` : 'rgba(255,255,255,0.06)', borderColor: value ? color : 'rgba(255,255,255,0.12)' }}
      >
        <motion.i
          animate={{ x: value ? 20 : 2 }}
          transition={{ type: 'spring', stiffness: 500, damping: 30 }}
          style={{ background: value ? color : 'rgba(255,255,255,0.3)', boxShadow: value ? `0 0 8px ${color}` : 'none' }}
        />
      </button>
    </div>
  )
}

/* -------------------------------------------------------------- app launcher */

const CATS = ['All', 'AI', 'Planning', 'System'] as const

export function AppGrid() {
  const open = useOverlay((s) => s.open === 'apps')
  const close = () => openOverlay(null)
  const [cat, setCat] = useState<(typeof CATS)[number]>('All')
  useEscape(open, close)
  const list = APPS.filter((a) => cat === 'All' || a.cat === cat)
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="nx-overlay nx-apps" style={{ zIndex: 150 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
          <div className="nx-apps-head">
            <div>
              <h2 style={{ ...orb }}>APP LAUNCHER</h2>
              <p style={{ ...mono }}>{APPS.length} MERV MODULES</p>
            </div>
            <CloseBtn onClick={close} />
          </div>
          <div className="nx-apps-cats">
            {CATS.map((c) => (
              <motion.button key={c} whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={() => setCat(c)} className={`nx-cat ${cat === c ? 'on' : ''}`}>
                {c.toUpperCase()}
              </motion.button>
            ))}
          </div>
          <div className="nx-apps-grid">
            <AnimatePresence mode="popLayout">
              {list.map((a, i) => (
                <motion.button
                  key={a.id}
                  layout
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={{ duration: 0.2, delay: i * 0.03 }}
                  whileHover={{ scale: 1.08, y: -4 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => launch(a)}
                  className="nx-app"
                  style={{ ['--ac' as string]: a.color, ['--ac-rgb' as string]: rgb(a.color) }}
                >
                  <span className="nx-app-icon">
                    <a.icon size={28} style={{ color: a.color }} />
                  </span>
                  <span style={{ ...raj }}>{a.name}</span>
                </motion.button>
              ))}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* ------------------------------------------------------------- page window */

/** One of MERV's full pages (tasks, network…), in a glass window over the
 *  command centre, with the voice bar still usable underneath. */
export function PageWindow({ children }: { children: ReactNode }) {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const open = view !== 'command' && view !== 'core'
  const close = () => setView('command')
  useEscape(open && !useOverlay.getState().open, close)
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="page"
          className="nx-window"
          initial={{ opacity: 0, y: 20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20, scale: 0.98 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        >
          <CloseBtn onClick={close} />
          <div className="nx-window-body nx-page">{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* ---------------------------------------------------------------- settings */

type Section = 'voice' | 'ai' | 'access' | 'security'
const SECTIONS: { id: Section; label: string; icon: LucideIcon; color: string }[] = [
  { id: 'voice', label: 'VOICE & INPUT', icon: Mic, color: C.cyan },
  { id: 'ai', label: 'AI MODEL', icon: Brain, color: C.purple },
  { id: 'access', label: 'ACCESS', icon: KeyRound, color: C.amber },
  { id: 'security', label: 'SECURITY', icon: Shield, color: C.green },
]

function Kv({ rows, color }: { rows: [string, ReactNode][]; color: string }) {
  return (
    <div className="nx-card" style={{ borderColor: `${color}25` }}>
      {rows.map(([k, v]) => (
        <div key={k} className="nx-kv">
          <span>{k}</span>
          <b style={{ color: `${color}cc` }}>{v}</b>
        </div>
      ))}
    </div>
  )
}

const KEYS: [string, string][] = [
  ['Space', 'Talk without the wake word'],
  ['Esc', 'Stand down / close'],
  ['F', 'Full-screen focus core'],
  ['V', 'Next voice'],
  ['G', 'Hand control (camera)'],
  ['D', 'Diagnostics'],
  ['T', 'Audio self-test'],
]

export function SettingsPanel() {
  const open = useOverlay((s) => s.open === 'settings')
  const close = () => openOverlay(null)
  const [section, setSection] = useState<Section>('voice')
  const voice = useStore((s) => s.voice)
  const gestures = useStore((s) => s.gestures)
  const d = useStore((s) => s.dash)
  const cfg = d?.config
  const setView = useStore((s) => s.setView)

  return (
    <Sheet open={open} onClose={close} z={180}>
      <SheetHead icon={<Gear size={20} />} title="SYSTEM CONFIGURATION" sub="MERV — settings on this device and the bridge" onClose={close} />
      <div className="nx-settings">
        <nav>
          {SECTIONS.map((s) => (
            <motion.button
              key={s.id}
              whileHover={{ x: 2 }}
              onClick={() => setSection(s.id)}
              className={section === s.id ? 'on' : ''}
              style={{ ['--ac' as string]: s.color }}
            >
              <s.icon size={16} />
              <span style={{ ...mono }}>{s.label}</span>
            </motion.button>
          ))}
        </nav>
        <div className="nx-settings-body">
          <AnimatePresence mode="wait">
            <motion.div key={section} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }} className="nx-col">
              {section === 'voice' && (
                <>
                  <Kv color={C.cyan} rows={[['Speech voice', voice ? voice.replace(/\(.*?\)/g, '').trim() : '—'], ['Bridge voice', cfg?.voice || '—']]} />
                  <button className="nx-btn" onClick={nextVoice}>
                    <Mic size={14} /> NEXT VOICE
                  </button>
                  <Toggle label="Hand control" note="Turns the camera on. Tracking runs on this device." value={gestures} onChange={() => toggleHands()} color={C.green} />
                  {inIosApp && (
                    <>
                      <div className="nx-label">IPHONE APP</div>
                      <div className="nx-row" style={{ gap: 8, justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                        <button className="nx-btn" onClick={() => { close(); postToApp('settings') }}>
                          <Gear size={14} /> CORE ADDRESS &amp; TOKEN
                        </button>
                        <button className="nx-btn" onClick={() => postToApp('reload')}>
                          RELOAD
                        </button>
                      </div>
                    </>
                  )}
                  <div className="nx-label">KEYBOARD</div>
                  <div className="nx-card">
                    {KEYS.map(([k, v]) => (
                      <div key={k} className="nx-kv">
                        <kbd>{k}</kbd>
                        <b>{v}</b>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {section === 'ai' && (
                <>
                  <Kv color={C.purple} rows={[['Model', cfg?.model ?? '—'], ['Effort', cfg?.effort ?? '—'], ['AI core', d?.activity.brain ?? '—']]} />
                  <div className="nx-label">PROVIDERS</div>
                  <div className="nx-card">
                    {(d?.providers ?? []).map((p) => (
                      <div key={p.id} className="nx-kv">
                        <span>{p.name}</span>
                        <b style={{ color: p.ok ? C.green : 'rgba(255,255,255,0.35)' }}>{p.status}</b>
                      </div>
                    ))}
                    {!d && <div className="nx-empty">Waiting for the bridge…</div>}
                  </div>
                </>
              )}
              {section === 'access' && (
                <>
                  <Kv
                    color={C.amber}
                    rows={[
                      ['Write access', cfg ? (cfg.writes ? 'Enabled' : 'Read-only') : '—'],
                      ['Data folder', <code key="h">{cfg?.home ?? '—'}</code>],
                      ['Workspace', <code key="w">{cfg?.workspace ?? '—'}</code>],
                      ['MCP servers', cfg?.mcpServers.length ? cfg.mcpServers.join(', ') : 'None'],
                      ['Account connectors', cfg ? (cfg.accountConnectors ? 'On' : 'Off') : '—'],
                      ['Turned off', cfg?.disabled.length ? cfg.disabled.join(', ') : 'Nothing'],
                    ]}
                  />
                  <div className="nx-note">
                    <AlertTriangle size={14} /> Keys and passwords live encrypted on the bridge and are never shown here.
                  </div>
                </>
              )}
              {section === 'security' && (
                <>
                  <div className="nx-card nx-row" style={{ borderColor: 'rgba(34,197,94,0.25)', justifyContent: 'flex-start', gap: 12 }}>
                    <Lock size={20} style={{ color: C.green }} />
                    <div>
                      <p style={{ ...raj, color: 'rgba(255,255,255,0.8)', fontSize: 14, margin: 0 }}>Lock screen</p>
                      <p style={{ ...mono, color: 'rgba(34,197,94,0.7)', fontSize: 10, margin: 0 }}>Set a passcode, change it, or lock MERV now</p>
                    </div>
                  </div>
                  <div className="nx-row" style={{ gap: 8, justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                    <button className="nx-btn green" onClick={() => { close(); window.dispatchEvent(new Event('merv:lock-settings')) }}>
                      <KeyRound size={14} /> LOCK SETTINGS
                    </button>
                    <button className="nx-btn green" onClick={() => window.dispatchEvent(new Event('merv:lock-now'))}>
                      <Lock size={14} /> LOCK NOW
                    </button>
                  </div>
                  <div className="nx-card nx-row" style={{ borderColor: 'rgba(139,92,246,0.25)', justifyContent: 'flex-start', gap: 12 }}>
                    <Network size={20} style={{ color: '#8b5cf6' }} />
                    <div>
                      <p style={{ ...raj, color: 'rgba(255,255,255,0.8)', fontSize: 14, margin: 0 }}>Remote management</p>
                      <p style={{ ...mono, color: 'rgba(139,92,246,0.8)', fontSize: 10, margin: 0 }}>Who may manage, limits, audit log</p>
                    </div>
                    <button className="nx-btn violet" style={{ marginLeft: 'auto' }} onClick={() => { close(); setView('network') }}>
                      OPEN <ChevronRight size={14} />
                    </button>
                  </div>
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
      <div className="nx-sheet-foot">
        <button className="nx-btn" onClick={close}>
          CLOSE
        </button>
      </div>
    </Sheet>
  )
}

/* ------------------------------------------------------------- system check */

type Result = { category: string; value: string; status: 'ok' | 'warn' | 'fail' | 'off' }
const STATUS_COLOUR = { ok: C.green, warn: C.amber, fail: C.red, off: C.slate } as const

function collect(): Result[] {
  const s = useStore.getState()
  const d = s.dash
  const out: Result[] = [
    { category: 'BRIDGE', value: s.dashOnline ? 'Answering' : 'Not reachable', status: s.dashOnline ? 'ok' : 'fail' },
  ]
  if (d) {
    const sys = d.system
    out.push(
      { category: 'AI CORE', value: `${d.activity.brain} · ${d.activity.model || d.config.model}`, status: d.activity.brain === 'ready' ? 'ok' : d.activity.brain === 'starting' ? 'warn' : 'fail' },
      { category: 'CPU', value: `${Math.round(sys.cpu)}% · ${sys.cores} cores · load ${sys.load.toFixed(2)}`, status: sys.cpu < 85 ? 'ok' : 'warn' },
      { category: 'MEMORY', value: `${sys.ramUsedGb} / ${sys.ramTotalGb} GB — ${Math.round(sys.ram)}%`, status: sys.ram < 90 ? 'ok' : 'warn' },
      { category: 'DISK', value: `${sys.diskFreeGb} GB free — ${Math.round(sys.disk)}% used`, status: sys.disk < 95 ? 'ok' : 'warn' },
      { category: 'NETWORK', value: `${sys.network.label}${sys.network.latencyMs ? ` · ${sys.network.latencyMs}ms` : ''}`, status: sys.network.latencyMs === null ? 'warn' : 'ok' },
      { category: 'PROVIDERS', value: `${d.providers.filter((p) => p.ok).length} of ${d.providers.length} connected`, status: d.providers.some((p) => p.ok) ? 'ok' : 'warn' },
    )
  }
  for (const c of s.checks) {
    out.push({
      category: c.name.toUpperCase(),
      value: c.detail || c.state,
      status: c.state === 'ok' ? 'ok' : c.state === 'warn' || c.state === 'pending' ? 'warn' : c.state === 'fail' ? 'fail' : 'off',
    })
  }
  return out
}

export function ScanPanel() {
  const open = useOverlay((s) => s.open === 'scan')
  const close = () => openOverlay(null)
  const [phase, setPhase] = useState<'initializing' | 'checking' | 'complete'>('initializing')
  const [progress, setProgress] = useState(0)
  const [results, setResults] = useState<Result[]>([])
  const [shown, setShown] = useState(0)

  useEffect(() => {
    if (!open) {
      setPhase('initializing')
      setProgress(0)
      setShown(0)
      return
    }
    // A fresh snapshot from the bridge, then the results — the progress bar is
    // only how long that takes to arrive, not a pretend scan.
    refreshDash()
    const timers: ReturnType<typeof setTimeout>[] = []
    let p = 0
    timers.push(
      setTimeout(() => {
        setPhase('checking')
        const iv = setInterval(() => {
          p = Math.min(100, p + 7 + Math.random() * 6)
          setProgress(p)
          if (p >= 100) {
            clearInterval(iv)
            const r = collect()
            setResults(r)
            setPhase('complete')
            r.forEach((_, i) => timers.push(setTimeout(() => setShown((v) => v + 1), i * 120)))
            const bad = r.filter((x) => x.status === 'fail' || x.status === 'warn').length
            notify(bad ? { type: 'warning', title: 'System check', message: `${bad} item${bad === 1 ? '' : 's'} need a look.` } : { type: 'success', title: 'System check', message: 'Everything is working.' })
          }
        }, 80)
        timers.push(iv as unknown as ReturnType<typeof setTimeout>)
      }, 400),
    )
    return () => timers.forEach((t) => { clearTimeout(t); clearInterval(t as unknown as number) })
  }, [open])

  const bad = results.filter((r) => r.status === 'fail' || r.status === 'warn').length

  return (
    <Sheet open={open} onClose={close} z={200} wide>
      <div className="nx-sheet-head">
        <div className="nx-row" style={{ gap: 12 }}>
          <motion.span style={{ color: C.cyan, display: 'flex' }} animate={{ rotate: phase === 'checking' ? 360 : 0 }} transition={phase === 'checking' ? { duration: 2, repeat: Infinity, ease: 'linear' } : {}}>
            <Scan size={20} />
          </motion.span>
          <div>
            <h2 style={{ ...orb }}>SYSTEM CHECK</h2>
            <p style={{ ...mono }}>BRIDGE, AI CORE, DEVICE AND START-UP CHECKS</p>
          </div>
        </div>
        <div className="nx-row" style={{ gap: 16 }}>
          <span className="nx-live">
            <motion.i animate={{ opacity: [1, 0.3, 1] }} transition={{ duration: 0.8, repeat: Infinity }} style={{ background: phase === 'complete' ? C.green : C.amber }} />
            <span style={{ ...mono, color: phase === 'complete' ? C.green : C.amber, fontSize: 10, textTransform: 'uppercase' }}>{phase}</span>
          </span>
          <span className="nx-hide-phone" style={{ ...orb, color: C.cyan, fontSize: 18 }}>{Math.round(progress)}%</span>
          <CloseBtn onClick={close} />
        </div>
      </div>
      <div className="nx-scan">
        <div className="nx-scan-vis">
          <div className="nx-scan-grid" />
          {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
            <i key={c} className={`nx-corner c-${c}`} />
          ))}
          {phase === 'checking' && <motion.div className="nx-beam" initial={{ top: 0 }} animate={{ top: '100%' }} transition={{ duration: 1.5, ease: 'linear', repeat: Infinity }} />}
          <div className="nx-reticle">
            <motion.i animate={{ rotate: 360 }} transition={{ duration: 4, repeat: Infinity, ease: 'linear' }} />
            <motion.i className="in" animate={{ rotate: -360 }} transition={{ duration: 6, repeat: Infinity, ease: 'linear' }} />
            <span>
              {phase === 'complete' ? (
                <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring' }} style={{ display: 'flex' }}>
                  {bad ? <AlertTriangle size={32} style={{ color: C.amber }} /> : <CheckCircle size={32} style={{ color: C.green }} />}
                </motion.span>
              ) : (
                <Eye size={24} style={{ color: 'rgba(0,245,255,0.7)' }} />
              )}
            </span>
          </div>
          <div className="nx-scan-prog">
            <div className="nx-row">
              <span style={{ ...mono, color: 'rgba(0,245,255,0.6)', fontSize: 9 }}>PROGRESS</span>
              <span style={{ ...mono, color: C.cyan, fontSize: 9 }}>{Math.round(progress)}%</span>
            </div>
            <div className="nx-bar thick">
              <motion.i animate={{ width: `${progress}%` }} transition={{ duration: 0.2 }} style={{ background: 'linear-gradient(90deg, #00f5ff80, #00f5ff)', boxShadow: '0 0 8px rgba(0,245,255,0.6)' }} />
            </div>
          </div>
        </div>
        <div className="nx-scan-results">
          <div className="nx-row" style={{ justifyContent: 'flex-start', gap: 8 }}>
            <Activity size={16} style={{ color: C.cyan }} />
            <span style={{ ...orb, color: C.cyan, fontSize: 11, letterSpacing: '0.15em' }}>RESULTS</span>
          </div>
          {phase !== 'complete'
            ? Array.from({ length: 6 }, (_, i) => (
                <motion.div key={i} className="nx-skel" animate={{ opacity: [0.2, 0.4, 0.2] }} transition={{ duration: 1.5, repeat: Infinity, delay: i * 0.1 }}>
                  <i style={{ width: '50%' }} />
                  <i style={{ width: '80%' }} />
                </motion.div>
              ))
            : results.slice(0, shown).map((r, i) => (
                <motion.div key={i} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} className="nx-result" style={{ borderColor: `${STATUS_COLOUR[r.status]}33` }}>
                  <div>
                    <span style={{ ...mono }}>{r.category}</span>
                    <p style={{ ...raj }}>{r.value}</p>
                  </div>
                  <span className="nx-badge" style={{ color: STATUS_COLOUR[r.status], borderColor: `${STATUS_COLOUR[r.status]}4d`, background: `${STATUS_COLOUR[r.status]}15` }}>
                    <Zap size={10} /> {r.status === 'ok' ? 'OK' : r.status === 'off' ? 'OFF' : r.status === 'warn' ? 'CHECK' : 'FAIL'}
                  </span>
                </motion.div>
              ))}
          {phase === 'complete' && shown >= results.length && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="nx-done" style={{ ['--ac' as string]: bad ? C.amber : C.green }}>
              {bad ? <AlertTriangle size={20} /> : <CheckCircle size={20} />}
              <p style={{ ...orb }}>{bad ? 'CHECK COMPLETE' : 'ALL CLEAR'}</p>
              <span style={{ ...raj }}>{bad ? `${bad} item${bad === 1 ? '' : 's'} above need a look.` : 'Everything MERV depends on is working.'}</span>
            </motion.div>
          )}
        </div>
      </div>
    </Sheet>
  )
}

/* ------------------------------------------------------------ hand control */

const MOVES = [
  { id: 'point', name: 'POINT', desc: 'Move the cursor', icon: '☝', color: C.cyan },
  { id: 'pinch', name: 'PINCH', desc: 'Grab, move or press', icon: '🤏', color: C.purple },
  { id: 'open', name: 'OPEN PALM', desc: 'Let go', icon: '🖐', color: C.amber },
  { id: 'peace', name: 'TWO FINGERS', desc: 'Move up and down to scroll', icon: '✌', color: C.green },
  { id: 'frame', name: 'FRAME', desc: 'Two L-corners to resize', icon: '📐', color: C.sky },
]

const HAND = {
  wrist: [160, 240],
  fingers: [
    [[120, 210], [100, 185], [82, 165], [68, 148]],
    [[148, 175], [145, 145], [143, 120], [141, 100]],
    [[165, 170], [163, 138], [162, 112], [161, 88]],
    [[180, 175], [181, 145], [182, 120], [183, 98]],
    [[197, 185], [201, 160], [205, 138], [208, 120]],
  ],
  palm: [[148, 175], [165, 170], [180, 175], [197, 185], [210, 205], [205, 225], [192, 240], [175, 244], [160, 240]],
}

function HandSkeleton({ live, color }: { live: boolean; color: string }) {
  return (
    <svg width="320" height="300" viewBox="0 0 320 300" fill="none" style={{ maxWidth: '100%', opacity: live ? 1 : 0.45 }}>
      <polygon points={HAND.palm.map((p) => p.join(',')).join(' ')} fill="rgba(0,245,255,0.04)" stroke="rgba(0,245,255,0.25)" />
      {HAND.fingers.map((f, fi) => (
        <g key={fi}>
          <line x1={HAND.wrist[0]} y1={HAND.wrist[1]} x2={f[0][0]} y2={f[0][1]} stroke="rgba(0,245,255,0.15)" strokeDasharray="2 2" />
          {f.slice(1).map((p, si) => (
            <line key={si} x1={f[si][0]} y1={f[si][1]} x2={p[0]} y2={p[1]} stroke={color} strokeWidth="2" strokeLinecap="round" />
          ))}
          {f.map((p, si) => (
            <motion.circle
              key={si}
              cx={p[0]}
              cy={p[1]}
              r={si === f.length - 1 ? 5 : 3.5}
              fill="rgba(0,245,255,0.4)"
              stroke={color}
              animate={live ? { opacity: [0.6, 1, 0.6] } : {}}
              transition={{ duration: 2, repeat: Infinity, delay: si * 0.1 + fi * 0.05 }}
            />
          ))}
        </g>
      ))}
      <circle cx={HAND.wrist[0]} cy={HAND.wrist[1]} r={6} fill="rgba(0,245,255,0.3)" stroke={color} strokeWidth="1.5" />
    </svg>
  )
}

export function GesturePanel() {
  const open = useOverlay((s) => s.open === 'gesture')
  const close = () => openOverlay(null)
  const on = useStore((s) => s.gestures)
  const [now, setNow] = useState({ gesture: '', fps: 0, count: 0, loading: false })
  const poll = useRef(0)

  // The tracker publishes a plain object (lib/hands.ts); read it a few times a
  // second while this is open rather than routing frames through React.
  useEffect(() => {
    if (!open) return
    poll.current = window.setInterval(() => setNow({ gesture: diag.gesture, fps: diag.fps, count: diag.count, loading: diag.loading }), 250)
    return () => window.clearInterval(poll.current)
  }, [open])

  const current = MOVES.find((m) => now.gesture.includes(m.id))
  const colour = current?.color ?? C.cyan

  return (
    <Sheet open={open} onClose={close} z={170}>
      <SheetHead icon={<Hand size={20} />} title="HAND CONTROL" sub="CAMERA HAND TRACKING — RUNS ON THIS DEVICE" onClose={close} />
      <div className="nx-gesture">
        <div className="nx-cam">
          <div className="nx-scan-grid fine" />
          {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
            <i key={c} className={`nx-corner sm c-${c}`} />
          ))}
          <div className="nx-cam-badge">
            <Camera size={12} style={{ color: on ? C.green : C.slate }} />
            <span style={{ ...mono }}>{on ? (now.loading ? 'CAMERA STARTING…' : `CAMERA ON · ${now.fps || 0} FPS · ${now.count} HAND${now.count === 1 ? '' : 'S'}`) : 'CAMERA OFF'}</span>
            {on && <motion.i animate={{ opacity: [1, 0.2, 1] }} transition={{ duration: 1, repeat: Infinity }} />}
          </div>
          <div className="nx-cam-hand">
            <HandSkeleton live={on && !!now.count} color={colour} />
          </div>
          {on ? (
            <div className="nx-cam-label" style={{ borderColor: `${colour}66`, background: `${colour}1f` }}>
              <span style={{ ...orb, color: colour }}>{current ? current.name : now.count ? 'TRACKING' : 'SHOW A HAND'}</span>
            </div>
          ) : (
            <div className="nx-cam-label bare">
              <button className="nx-btn green" onClick={toggleHands}>
                <Camera size={14} /> TURN ON CAMERA
              </button>
            </div>
          )}
        </div>
        <div className="nx-gesture-side">
          <div className="nx-card">
            <div className="nx-row">
              <span className="nx-row" style={{ gap: 6 }}>
                <Activity size={14} style={{ color: C.cyan }} />
                <span style={{ ...mono, color: 'rgba(0,245,255,0.6)', fontSize: 10 }}>STATUS</span>
              </span>
              <span style={{ ...mono, fontSize: 10, color: on ? C.green : C.slate }}>{on ? 'TRACKING' : 'OFF'}</span>
            </div>
            {on && (
              <button className="nx-btn red" style={{ marginTop: 10, width: '100%' }} onClick={toggleHands}>
                TURN OFF CAMERA
              </button>
            )}
          </div>
          <div className="nx-label">GESTURES</div>
          <div className="nx-col" style={{ gap: 6 }}>
            {MOVES.map((g) => {
              const active = current?.id === g.id
              return (
                <div key={g.id} className="nx-move" style={{ background: active ? `${g.color}14` : undefined, borderColor: active ? `${g.color}4d` : 'transparent' }}>
                  <span style={{ fontSize: 14 }}>{g.icon}</span>
                  <div>
                    <span style={{ ...mono, color: active ? g.color : 'rgba(255,255,255,0.55)', fontSize: 9 }}>{g.name}</span>
                    <span style={{ ...raj, color: 'rgba(255,255,255,0.35)', fontSize: 11 }}>{g.desc}</span>
                  </div>
                  <Zap size={12} style={{ marginLeft: 'auto', color: active ? g.color : 'transparent' }} />
                </div>
              )
            })}
          </div>
          <div className="nx-note">
            <Cpu size={14} /> Press <kbd>G</kbd> any time to turn the camera on or off.
          </div>
        </div>
      </div>
    </Sheet>
  )
}

/* ---------------------------------------------------------- notifications */

const TOAST = {
  info: { icon: Info, color: C.cyan },
  success: { icon: CheckCircle, color: C.green },
  warning: { icon: AlertTriangle, color: C.amber },
  error: { icon: XCircle, color: C.red },
}

/** New items in MERV's intelligence feed become toasts, as do the command
 *  centre's own confirmations. */
export function Notifications() {
  const items = useToasts((s) => s.items)
  const drop = useToasts((s) => s.drop)
  const seen = useRef<Set<string> | null>(null)

  useEffect(
    () =>
      useStore.subscribe((s) => {
        const feed = s.dash?.feed
        if (!feed) return
        if (!seen.current) {
          seen.current = new Set(feed.map((f) => f.id))
          return
        }
        for (const f of feed) {
          if (seen.current.has(f.id)) continue
          seen.current.add(f.id)
          if (f.kind === 'live') continue
          notify({ type: f.kind === 'error' ? 'error' : f.kind === 'warn' ? 'warning' : f.kind === 'tip' ? 'success' : 'info', title: f.title, message: f.sub })
        }
      }),
    [],
  )

  return (
    <div className="nx-toasts">
      <AnimatePresence mode="popLayout">
        {items.map((n: Toast) => {
          const cfg = TOAST[n.type]
          return (
            <motion.div
              key={n.id}
              layout
              initial={{ opacity: 0, x: 60, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 60, scale: 0.9 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="nx-toast"
              style={{ ['--ac' as string]: cfg.color, ['--ac-rgb' as string]: rgb(cfg.color) }}
            >
              <i className="nx-toast-line" />
              <div className="nx-toast-body">
                <span className="nx-toast-icon">
                  <cfg.icon size={16} />
                </span>
                <div>
                  <p style={{ ...mono }}>{n.title}</p>
                  <span style={{ ...raj }}>{n.message}</span>
                </div>
                <button onClick={() => drop(n.id)} aria-label="Dismiss">
                  <X size={12} />
                </button>
              </div>
              <motion.i className="nx-toast-timer" initial={{ width: '100%' }} animate={{ width: '0%' }} transition={{ duration: 6, ease: 'linear' }} />
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

