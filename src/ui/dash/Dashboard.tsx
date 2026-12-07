import { useEffect, useState } from 'react'
import './dashboard.css'
import { useStore, type View } from '../../store'
import { say, talk, standDown } from '../../lib/actions'
import { useWeather } from '../../lib/weather'
import { Icon } from './Icon'
import { LiveWave, Modal, phaseWords, useNow } from './common'
import { CommandCenter, briefing } from './CommandCenter'
import { NetworkView } from './NetworkView'
import { AgentsView, CalendarView, ConversationsView, IntelView, KnowledgeView, MemoryView, TasksView, ToolsView, WorkflowsView } from './Views'

const OPERATOR = String(import.meta.env.VITE_OPERATOR_NAME ?? '').trim() || 'Operator'
const OPERATOR_TITLE = String(import.meta.env.VITE_OPERATOR_TITLE ?? '').trim() || 'Commander'

const NAV: { view: View; icon: string; label: string }[] = [
  { view: 'command', icon: 'grid', label: 'Command Center' },
  { view: 'core', icon: 'core', label: 'AI Core' },
  { view: 'agents', icon: 'bot', label: 'Agents' },
  { view: 'tasks', icon: 'tasks', label: 'Tasks' },
  { view: 'calendar', icon: 'calendar', label: 'Calendar' },
  { view: 'memory', icon: 'database', label: 'Memory' },
  { view: 'conversations', icon: 'chat', label: 'Conversations' },
  { view: 'knowledge', icon: 'network', label: 'Knowledge Base' },
  { view: 'tools', icon: 'wrench', label: 'Tools & Skills' },
  { view: 'workflows', icon: 'flow', label: 'Workflows' },
  { view: 'network', icon: 'devices', label: 'Network & Devices' },
]

/* ------------------------------------------------------------------ sidebar */

/**
 * What the microphone last caught, and why it went nowhere if it did.
 *
 * "I said Hey Merv and nothing happened" has a handful of causes — he heard
 * another word, thought it was someone else's voice, heard nothing at all —
 * and they look identical from outside. The voice loop already records which
 * (window.__voice, src/lib/voice.ts); this puts it where you are looking.
 */
function useHeard(): string {
  const [line, setLine] = useState('')
  useEffect(() => {
    const id = setInterval(() => {
      const v = (window as unknown as { __voice?: { heard?: string; dropped?: string; lastError?: string; running?: boolean } }).__voice
      if (!v) return setLine('')
      const next = v.running === false && v.lastError
        ? `Microphone: ${v.lastError}`
        : v.dropped
          ? `Ignored: ${v.dropped}`
          : v.heard
            ? `Heard: "${v.heard.slice(-60)}"`
            : ''
      setLine((prev) => (prev === next ? prev : next))
    }, 500)
    return () => clearInterval(id)
  }, [])
  return line
}

function Sidebar() {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const phase = useStore((s) => s.phase)
  const openTasks = useStore((s) => s.dash?.taskCounts.open ?? 0)
  const convos = useStore((s) => s.turns.filter((t) => t.role === 'user').length)
  const tools = useStore((s) => s.connected.length)
  const badge: Partial<Record<View, number>> = { tasks: openTasks, conversations: convos, tools }
  const live = phase === 'listening' || phase === 'waking'
  const heard = useHeard()
  return (
    <aside className="side">
      <div className="logo">
        <span className="logo-mark">
          <i />
        </span>
        <span>
          <b>MERV</b>
          <small>Command Center</small>
        </span>
      </div>
      <nav>
        {NAV.map((n) => (
          <button key={n.view} className={view === n.view ? 'on' : ''} onClick={() => setView(n.view)}>
            <Icon name={n.icon} size={16} />
            <span>{n.label}</span>
            {!!badge[n.view] && <em>{badge[n.view]}</em>}
          </button>
        ))}
      </nav>
      <div className="voice-card">
        <header>
          <span>Voice Status</span>
          <Icon name="chevron" size={12} />
        </header>
        <LiveWave className="vc-wave" bars={40} />
        <p>{phaseWords[phase]}</p>
        <button className={`mic-btn ${live ? 'live' : ''}`} onClick={() => (live ? standDown() : talk())} aria-label="Tap to speak">
          <Icon name="mic" size={24} />
        </button>
        <small>{live ? 'Tap to stop' : 'Tap to Speak'}</small>
        {heard && <small className="vc-heard" title={heard}>{heard}</small>}
      </div>
      <button className="focus-btn" onClick={() => setView('core')}>
        <Icon name="bolt" size={14} /> Focus Mode
      </button>
    </aside>
  )
}

/* ------------------------------------------------------------------ top bar */

function TopBar({ onSettings }: { onSettings: () => void }) {
  const now = useNow()
  const online = useStore((s) => s.dashOnline)
  const dash = useStore((s) => s.dash)
  const setView = useStore((s) => s.setView)
  const [q, setQ] = useState('')
  const sys = dash?.system
  const status = !online ? 'OFFLINE' : dash?.activity.brain === 'error' ? 'DEGRADED' : sys && (sys.cpu > 85 || sys.ram > 90) ? 'HIGH LOAD' : 'OPTIMAL'
  const alerts = dash?.feed.filter((f) => f.kind === 'warn' || f.kind === 'error').length ?? 0
  const d = new Date(now)
  return (
    <header className="top">
      <div className={`sys-pill s-${status.replace(' ', '-').toLowerCase()}`}>
        SYSTEM STATUS <span>● {status}</span>
      </div>
      <div className="clock">
        <small>{d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</small>
        <b>{d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b>
      </div>
      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) say(q.trim())
          setQ('')
        }}
      >
        <Icon name="search" size={15} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask MERV anything…" />
        <kbd>↵</kbd>
      </form>
      <button className="dicon box" title="Full-screen core" onClick={() => setView('core')}>
        <Icon name="grid" />
      </button>
      <button className="dicon box" title="Intelligence feed" onClick={() => setView('intel')}>
        <Icon name="bell" />
        {!!alerts && <em className="bubble">{alerts}</em>}
      </button>
      <button className="dicon box" title="Settings" onClick={onSettings}>
        <Icon name="gear" />
      </button>
      <div className="operator">
        <span>
          <b>{OPERATOR}</b>
          <small>{OPERATOR_TITLE}</small>
        </span>
        <i>
          <Icon name="user" size={16} />
        </i>
      </div>
    </header>
  )
}

/* --------------------------------------------------------------- bottom bar */

function BottomBar() {
  const phase = useStore((s) => s.phase)
  const net = useStore((s) => s.dash?.system.network)
  const online = useStore((s) => s.dashOnline)
  const weather = useWeather(phase !== 'offline')
  const live = phase === 'listening' || phase === 'waking'
  return (
    <footer className="bottom">
      <div className="tiles">
        <div className="tile">
          <Icon name="pin" size={15} />
          <span>
            <small>Location</small>
            <b>{weather?.place ?? '—'}</b>
          </span>
        </div>
        <div className="tile">
          <Icon name={weather?.code !== null && weather?.code !== undefined && weather.code <= 1 ? 'sun' : 'cloud'} size={15} />
          <span>
            <small>Weather</small>
            <b>{weather?.temp !== null && weather?.temp !== undefined ? `${weather.temp}°C ${weather.text}` : '—'}</b>
          </span>
        </div>
        <div className="tile">
          <Icon name="wifi" size={15} />
          <span>
            <small>Network</small>
            <b>{online ? `${net?.label ?? '—'}${net?.latencyMs ? ` · ${net.latencyMs}ms` : ''}` : 'Bridge offline'}</b>
          </span>
        </div>
      </div>
      <div className="talk-wrap">
        <LiveWave className="side-wave" bars={36} mirror />
        <button className={`talk ${live ? 'live' : ''} phase-${phase}`} onClick={() => (live ? standDown() : talk())}>
          <LiveWave className="talk-wave" bars={14} />
          <span>
            <b>TALK TO MERV</b>
            <small>{live ? 'I am listening…' : phaseWords[phase]}</small>
          </span>
          <LiveWave className="talk-wave" bars={14} mirror />
        </button>
        <LiveWave className="side-wave" bars={36} />
      </div>
      <button className="brief-btn" onClick={briefing}>
        <Icon name="brief" size={15} /> Executive Briefing
      </button>
    </footer>
  )
}

/* ----------------------------------------------------------------- settings */

function Settings({ onClose }: { onClose: () => void }) {
  const voice = useStore((s) => s.voice)
  const cfg = useStore((s) => s.dash?.config)
  return (
    <Modal title="Settings" onClose={onClose}>
      <dl className="kv">
        <dt>Voice</dt>
        <dd>
          {voice || '—'} <small>(press V to cycle)</small>
        </dd>
        <dt>Model</dt>
        <dd>
          {cfg?.model ?? '—'} · effort {cfg?.effort ?? '—'}
        </dd>
        <dt>Write access</dt>
        <dd>{cfg ? (cfg.writes ? 'Enabled' : 'Read-only (npm run bridge:writes to enable)') : '—'}</dd>
        <dt>Data folder</dt>
        <dd>
          <code>{cfg?.home ?? '—'}</code>
        </dd>
      </dl>
      <h4>Keyboard</h4>
      <dl className="kv keys">
        <dt>
          <kbd>Space</kbd>
        </dt>
        <dd>Talk without the wake word</dd>
        <dt>
          <kbd>Esc</kbd>
        </dt>
        <dd>Stand down</dd>
        <dt>
          <kbd>F</kbd>
        </dt>
        <dd>Toggle full-screen core</dd>
        <dt>
          <kbd>V</kbd>
        </dt>
        <dd>Cycle the browser voice</dd>
        <dt>
          <kbd>G</kbd>
        </dt>
        <dd>Hand-gesture control (camera)</dd>
        <dt>
          <kbd>D</kbd>
        </dt>
        <dd>Diagnostics</dd>
        <dt>
          <kbd>T</kbd>
        </dt>
        <dd>Audio self-test</dd>
      </dl>
      <p className="note">Name and title shown top-right come from VITE_OPERATOR_NAME and VITE_OPERATOR_TITLE in .env.local.</p>
    </Modal>
  )
}

/* ------------------------------------------------------------------- shell */

export function Dashboard() {
  const view = useStore((s) => s.view)
  const [settings, setSettings] = useState(false)
  useEffect(() => {
    document.body.classList.add('dash-mode')
    return () => document.body.classList.remove('dash-mode')
  }, [])
  const page = {
    command: <CommandCenter />,
    core: null,
    agents: <AgentsView />,
    tasks: <TasksView />,
    calendar: <CalendarView />,
    memory: <MemoryView />,
    conversations: <ConversationsView />,
    knowledge: <KnowledgeView />,
    tools: <ToolsView />,
    workflows: <WorkflowsView />,
    network: <NetworkView />,
    intel: <IntelView />,
  }[view]
  return (
    <div className="dash">
      <Sidebar />
      <TopBar onSettings={() => setSettings(true)} />
      <main className="dmain">{page}</main>
      <BottomBar />
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  )
}
