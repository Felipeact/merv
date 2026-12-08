import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, Reorder, motion } from 'framer-motion'
import {
  Activity, Bell, Brain, ChevronUp, Cpu, FileText, Hand, LayoutGrid, ListPlus, MemoryStick, Mic, MicOff,
  Orbit, Scan, Search, Settings, Terminal, Type, Volume2, Wifi,
} from 'lucide-react'
import '../dash/dashboard.css'
import './nexus.css'
import './os/os.css'
import { useStore } from '../../store'
import { say } from '../../lib/actions'
import { inIosApp, postToApp } from '../../lib/iosApp'
import { briefing } from '../dash/CommandCenter'
import { NewTaskModal } from '../dash/Views'
import { phaseWords, useNow } from '../dash/common'
import { Background } from './Background'
import { AICore, onCoreTap } from './AICore'
import { CommandConsole, MemoryPanel, SearchPanel, SystemMonitor } from './Panels'
import { GesturePanel, Notifications, ScanPanel, SettingsPanel, openOverlay } from './Overlays'
import { Desktop } from './os/Desktop'
import { Launcher } from './os/Launcher'
import { ScanHologram } from './os/ScanHologram'
import { appById, launch, useFavs } from './os/registry'
import { useWM } from './os/wm'
import { C, coreLook, glass, mono, orb, raj } from './theme'
import { usePhone } from './data'

/* ----------------------------------------------------------------- top bar */

function TopBar() {
  const now = useNow()
  const phase = useStore((s) => s.phase)
  const tool = useStore((s) => s.activeTool)
  const accent = useStore((s) => s.ui.accent)
  const d = useStore((s) => s.dash)
  const online = useStore((s) => s.dashOnline)
  const gestures = useStore((s) => s.gestures)
  const setView = useStore((s) => s.setView)
  const look = coreLook(phase, tool, accent)
  const sys = d?.system
  const alerts = d?.feed.filter((f) => f.kind === 'warn' || f.kind === 'error').length ?? 0
  const t = new Date(now)

  const stats = [
    { icon: Wifi, label: online ? 'ONLINE' : 'OFFLINE', value: sys?.network.latencyMs ? `${sys.network.latencyMs}ms` : online ? '—' : 'NO BRIDGE', color: online ? C.green : C.red },
    { icon: Brain, label: 'CORE', value: d ? d.activity.brain.toUpperCase() : '—', color: C.cyan },
    { icon: Cpu, label: 'CPU', value: sys ? `${Math.round(sys.cpu)}%` : '—', color: C.purple },
    { icon: MemoryStick, label: 'RAM', value: sys ? `${Math.round(sys.ram)}%` : '—', color: C.sky },
  ]

  return (
    <header className="nx-top">
      <div className="nx-top-left">
        <div className="nx-logo">
          <motion.i className="nx-logo-ring" animate={{ rotate: 360 }} transition={{ duration: 8, repeat: Infinity, ease: 'linear' }} />
          <i className="nx-logo-dot" />
        </div>
        <div className="nx-brand">
          <b style={{ ...orb }}>MERV</b>
          <small style={{ ...mono }}>{sys?.host ? sys.host.toUpperCase() : 'AI COMMAND CORE'}</small>
        </div>
        <i className="nx-vdiv nx-hide-phone" />
        <div className="nx-state">
          <motion.i style={{ background: look.color, boxShadow: `0 0 6px ${look.color}` }} animate={{ opacity: [1, 0.3, 1] }} transition={{ duration: phase === 'dormant' ? 3 : 0.6, repeat: Infinity }} />
          <span style={{ ...mono, color: look.color }}>{look.label}</span>
        </div>
      </div>

      <div className="nx-top-stats">
        {stats.map((s) => (
          <div key={s.label}>
            <s.icon size={13} style={{ color: s.color }} />
            <span style={{ ...mono, color: 'rgba(255,255,255,0.4)' }}>{s.label}</span>
            <span style={{ ...mono, color: s.color }}>{s.value}</span>
          </div>
        ))}
      </div>

      <div className="nx-top-right">
        <div className="nx-clock">
          <b style={{ ...orb }}>{t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</b>
          <small style={{ ...raj }}>{t.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</small>
        </div>
        <TopBtn title="Intelligence feed" onClick={() => setView('intel')} badge={alerts}>
          <Bell size={15} style={{ color: C.amber }} />
        </TopBtn>
        <TopBtn title="Hand control" onClick={() => openOverlay('gesture')} active={gestures} className="nx-hide-phone">
          <Hand size={15} />
        </TopBtn>
        <TopBtn title="All apps" onClick={() => openOverlay('apps')}>
          <LayoutGrid size={15} />
        </TopBtn>
        <TopBtn title="Settings" onClick={() => openOverlay('settings')}>
          <Settings size={15} />
        </TopBtn>
      </div>
    </header>
  )
}

function TopBtn({ children, title, onClick, badge, active, className = '' }: { children: ReactNode; title: string; onClick: () => void; badge?: number; active?: boolean; className?: string }) {
  return (
    <motion.button whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.92 }} className={`nx-tbtn ${active ? 'on' : ''} ${className}`} title={title} aria-label={title} onClick={onClick}>
      {children}
      {!!badge && <em>{badge > 9 ? '9+' : badge}</em>}
    </motion.button>
  )
}

/* ------------------------------------------------------------ centre column */

function DataStrip() {
  const d = useStore((s) => s.dash)
  const turns = useStore((s) => s.turns.filter((t) => t.role === 'user').length)
  const lat = d?.system.network.latencyMs
  const items = [
    { value: String(d?.activity.turns ?? turns), label: 'TURNS', color: C.cyan },
    { value: (d?.memoryCount ?? 0).toLocaleString(), label: 'MEMORIES', color: C.purple },
    { value: String(d?.activity.toolCalls ?? 0), label: 'TOOL CALLS', color: C.green },
    { value: lat ? `${lat}ms` : '—', label: 'LATENCY', color: C.amber },
  ]
  return (
    <div className="nx-strip">
      {items.map((s) => (
        <div key={s.label}>
          <b style={{ ...orb, color: s.color, textShadow: `0 0 8px ${s.color}` }}>{s.value}</b>
          <span style={{ ...mono }}>{s.label}</span>
        </div>
      ))}
    </div>
  )
}

function QuickActions({ onNewTask }: { onNewTask: () => void }) {
  const setView = useStore((s) => s.setView)
  const actions = [
    { label: 'CHECK', icon: Scan, color: C.cyan, run: () => openOverlay('scan'), title: 'System check' },
    { label: 'BRIEFING', icon: FileText, color: C.purple, run: briefing, title: 'Executive briefing' },
    { label: 'NEW TASK', icon: ListPlus, color: C.green, run: onNewTask, title: 'Add a task' },
    { label: 'FOCUS', icon: Orbit, color: C.amber, run: () => setView('core'), title: 'Full-screen core (F)' },
  ]
  return (
    <div className="nx-quick">
      {actions.map((a) => (
        <motion.button
          key={a.label}
          title={a.title}
          onClick={a.run}
          whileHover={{ scale: 1.05, y: -2, boxShadow: `0 0 16px ${a.color}40` }}
          whileTap={{ scale: 0.95 }}
          style={{ background: `${a.color}0a`, borderColor: `${a.color}4d`, color: a.color }}
        >
          <a.icon size={13} />
          <span style={{ ...mono }}>{a.label}</span>
        </motion.button>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------- side panels */

type Tab = { id: string; label: string; icon: typeof Activity; color: string; body: ReactNode }

function PanelTabs({ tabs, active, onPick }: { tabs: Tab[]; active: string; onPick: (id: string) => void }) {
  return (
    <div className="nx-ptabs" role="tablist">
      {tabs.map((t) => (
        <motion.button
          key={t.id}
          role="tab"
          aria-selected={active === t.id}
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.97 }}
          onClick={() => onPick(t.id)}
          className={active === t.id ? 'on' : ''}
          style={{ ['--ac' as string]: t.color }}
        >
          <t.icon size={13} />
          <span style={{ ...mono }}>{t.label}</span>
        </motion.button>
      ))}
    </div>
  )
}

function Side({ tabs, start: first }: { tabs: Tab[]; start: string }) {
  const [active, setActive] = useState(first)
  const tab = tabs.find((t) => t.id === active) ?? tabs[0]
  return (
    <section className="nx-side">
      <PanelTabs tabs={tabs} active={tab.id} onPick={setActive} />
      <div className="nx-panel" style={glass(tab.color)}>
        <AnimatePresence mode="wait">
          <motion.div key={tab.id} className="nx-fill" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }}>
            {tab.body}
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  )
}

const T = {
  monitor: { id: 'monitor', label: 'MONITOR', icon: Activity, color: C.cyan, body: <SystemMonitor /> },
  memory: { id: 'memory', label: 'MEMORY', icon: Brain, color: C.purple, body: <MemoryPanel /> },
  console: { id: 'console', label: 'CONSOLE', icon: Terminal, color: C.cyan, body: <CommandConsole /> },
  search: { id: 'search', label: 'SEARCH', icon: Search, color: C.sky, body: <SearchPanel /> },
} satisfies Record<string, Tab>

/* --------------------------------------------------------------- voice bar */

/** Bars that follow the mic or MERV's voice, in the colour of the moment. */
function Wave({ color, phase }: { color: string; phase: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const look = useRef({ color, phase })
  look.current = { color, phase }
  useEffect(() => {
    const c = ref.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    const N = 32
    const hist = new Array(N).fill(0)
    let raf = 0
    let f = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      if (f++ % 2 || document.hidden) return
      const { level } = useStore.getState()
      const { color: col, phase: ph } = look.current
      const t = Date.now() / 1000
      hist.push(Math.min(1, level * 1.8 + Math.random() * 0.05))
      hist.shift()
      const w = (c.width = c.clientWidth * devicePixelRatio)
      const h = (c.height = c.clientHeight * devicePixelRatio)
      ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = col
      ctx.shadowColor = col
      ctx.shadowBlur = 6 * devicePixelRatio
      const bw = 2.5 * devicePixelRatio
      const gap = (w - N * bw) / (N - 1)
      for (let i = 0; i < N; i++) {
        let v: number
        if (ph === 'listening' || ph === 'speaking') v = 0.12 + hist[i] * 0.88
        else if (ph === 'thinking' || ph === 'tooling' || ph === 'boot') v = 0.3 + 0.25 * Math.sin(t * 5 + i * 0.5)
        else v = 0.12 + 0.05 * Math.sin(t * 1.5 + i * 0.4)
        ctx.globalAlpha = ph === 'dormant' || ph === 'offline' ? 0.35 : 0.9
        const bh = Math.max(2 * devicePixelRatio, v * h)
        const x = i * (bw + gap)
        ctx.beginPath()
        ctx.roundRect(x, (h - bh) / 2, bw, bh, bw / 2)
        ctx.fill()
      }
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [])
  return <canvas ref={ref} className="nx-wave" />
}

function VoiceBar() {
  const phase = useStore((s) => s.phase)
  const tool = useStore((s) => s.activeTool)
  const accent = useStore((s) => s.ui.accent)
  const caption = useStore((s) => s.caption)
  const last = useStore((s) => s.turns[s.turns.length - 1])
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState('')
  const look = coreLook(phase, tool, accent)
  const live = phase === 'listening' || phase === 'waking'
  const busy = phase === 'thinking' || phase === 'tooling'
  const line = caption || (phase === 'dormant' || phase === 'offline' ? '' : last?.text) || phaseWords[phase]

  const send = () => {
    const t = text.trim()
    if (!t) return
    setText('')
    say(t)
  }

  return (
    <div className="nx-voice">
      <motion.button
        whileHover={{ scale: 1.1 }}
        whileTap={{ scale: 0.9 }}
        className={`nx-mode ${typing ? 'type' : ''}`}
        onClick={() => setTyping(!typing)}
        title={typing ? 'Voice mode' : 'Text mode'}
        aria-label={typing ? 'Switch to voice' : 'Switch to typing'}
      >
        {typing ? <Type size={16} /> : <Volume2 size={16} />}
      </motion.button>

      {!typing && (
        <div className="nx-wave-wrap">
          <Wave color={look.color} phase={phase} />
        </div>
      )}

      <div className="nx-transcript">
        {typing ? (
          <div className="nx-row" style={{ gap: 8, width: '100%' }}>
            <span style={{ ...mono, color: 'rgba(0,245,255,0.5)' }}>{'>'}</span>
            <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="Type a command..." enterKeyHint="send" />
          </div>
        ) : (
          <AnimatePresence mode="wait">
            <motion.p key={line.slice(0, 24)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ ...raj }}>
              {line}
            </motion.p>
          </AnimatePresence>
        )}
      </div>

      <div className="nx-mic-wrap">
        <span style={{ ...mono, color: look.color }}>{look.label}</span>
        <motion.button
          className="nx-mic"
          onClick={typing ? send : inIosApp && !live ? () => postToApp('voice') : onCoreTap}
          whileHover={{ scale: 1.08 }}
          whileTap={{ scale: 0.92 }}
          aria-label={typing ? 'Send' : live ? 'Stop listening' : 'Talk to MERV'}
          style={{ borderColor: look.color, boxShadow: `0 0 20px ${look.color}55, inset 0 0 12px ${look.color}30`, color: look.color }}
        >
          {live &&
            [0, 1].map((i) => (
              <motion.i key={i} className="nx-mic-pulse" style={{ borderColor: look.color }} animate={{ scale: [1, 1.8], opacity: [0.6, 0] }} transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.6 }} />
            ))}
          {busy && <motion.i className="nx-mic-spin" style={{ borderTopColor: look.color }} animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: 'linear' }} />}
          {live ? <MicOff size={20} /> : <Mic size={20} />}
        </motion.button>
      </div>
    </div>
  )
}

/* --------------------------------------------------------------- app dock */

/**
 * The apps you pinned, in the order you dragged them into. Swipe up on it (or
 * the grid button) for every app.
 */
function AppDock() {
  const ids = useFavs((s) => s.dock)
  const setDock = useFavs((s) => s.setDock)
  const wins = useWM((s) => s.wins)
  const phone = usePhone()
  const [hover, setHover] = useState<string | null>(null)
  const swipe = useRef<{ y: number; t: number } | null>(null)
  return (
    <nav
      className="nx-dock"
      onPointerDown={(e) => (swipe.current = { y: e.clientY, t: Date.now() })}
      onPointerUp={(e) => {
        const s = swipe.current
        swipe.current = null
        if (s && s.y - e.clientY > 40 && Date.now() - s.t < 600) openOverlay('apps')
      }}
    >
      <div className="nx-dock-side nx-hide-phone">
        <span style={{ ...orb, color: 'rgba(0,245,255,0.5)', fontSize: 9, letterSpacing: '0.2em' }}>MERV</span>
        <span style={{ ...mono, color: 'rgba(255,255,255,0.25)', fontSize: 8 }}>DRAG TO ARRANGE</span>
      </div>
      <Reorder.Group as="div" axis="x" values={ids} onReorder={setDock} className="nx-dock-tray">
        {ids.map((id, i) => {
          const a = appById(id)
          if (!a) return null
          const open = wins.some((w) => w.id === id)
          return (
            <Reorder.Item
              as="div"
              key={id}
              value={id}
              className={`nx-dock-app ${i >= 5 ? 'extra' : ''}`}
              onMouseEnter={() => !phone && setHover(id)}
              onMouseLeave={() => setHover(null)}
              whileDrag={{ scale: 1.25, zIndex: 5 }}
              style={{ ['--ac' as string]: a.color }}
            >
              <motion.button
                className="nx-dock-btn"
                onClick={() => launch(a)}
                animate={{ scale: hover === id ? 1.3 : 1, y: hover === id ? -8 : 0 }}
                transition={{ type: 'spring', stiffness: 400, damping: 25 }}
                aria-label={a.name}
              >
                <span className="nx-dock-icon">
                  <a.icon size={20} style={{ color: a.color }} />
                </span>
              </motion.button>
              <small className="nx-only-phone" style={{ ...mono }}>{a.name.split(' ')[0]}</small>
              {open && <i className="nx-dock-dot" />}
              {hover === id && <span className="nx-dock-tip" style={{ ...mono }}>{a.name}</span>}
            </Reorder.Item>
          )
        })}
      </Reorder.Group>
      <i className="nx-dock-div nx-hide-phone" />
      <motion.button className="nx-dock-app" onClick={() => openOverlay('apps')} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.92 }} aria-label="All apps" style={{ ['--ac' as string]: C.cyan }}>
        <span className="nx-dock-icon all">
          <LayoutGrid size={20} style={{ color: C.cyan }} />
        </span>
        <small className="nx-only-phone" style={{ ...mono }}>All</small>
      </motion.button>
      <button className="nx-dock-side right nx-hide-phone" onClick={() => openOverlay('apps')}>
        <span style={{ ...mono, color: 'rgba(255,255,255,0.3)', fontSize: 8 }}>SWIPE UP · ALL APPS</span>
        <ChevronUp size={12} style={{ color: 'rgba(0,245,255,0.4)' }} />
      </button>
    </nav>
  )
}

/* ------------------------------------------------------------------- shell */

export function Nexus() {
  const phone = usePhone()
  const [newTask, setNewTask] = useState(false)

  useEffect(() => {
    document.body.classList.add('nx-mode')
    // The voice bar's mic opens the app's voice mode, so the app can hide
    // its floating button while this screen is up.
    postToApp('ready', { voiceButton: true })
    return () => {
      document.body.classList.remove('nx-mode')
      postToApp('ready', { voiceButton: false })
    }
  }, [])

  return (
    <div className="nx">
      <Background />
      <TopBar />
      <main className="nx-main">
        {!phone && <Side tabs={[T.monitor, T.memory]} start="monitor" />}
        <section className="nx-center">
          <DataStrip />
          <AICore />
          <QuickActions onNewTask={() => setNewTask(true)} />
        </section>
        {phone ? <Side tabs={[T.console, T.memory, T.monitor, T.search]} start="console" /> : <Side tabs={[T.console, T.search]} start="console" />}
      </main>
      <Desktop phone={phone} />
      <VoiceBar />
      <AppDock />
      <ScanPanel />
      <Launcher />
      <ScanHologram />
      <SettingsPanel />
      <GesturePanel />
      <Notifications />
      {newTask && <NewTaskModal onClose={() => setNewTask(false)} />}
    </div>
  )
}
