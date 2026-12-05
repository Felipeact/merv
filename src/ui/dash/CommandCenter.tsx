import { NONE } from './common'
import { useMemo, useState } from 'react'
import { useStore } from '../../store'
import { Scene } from '../../scene/Scene'
import { AGENTS, agentFor } from '../../lib/agents'
import { say, talk } from '../../lib/actions'
import type { FeedItem } from '../../lib/dash'
import { Icon } from './Icon'
import { LinkBtn, MiniWave, Panel, Ring, hhmm, phaseWords, until, useNow } from './common'
import { NewTaskModal } from './Views'

/* ---------------------------------------------------------- AI core overview */

function Overview() {
  const phase = useStore((s) => s.phase)
  const dash = useStore((s) => s.dash)
  const online = useStore((s) => s.dashOnline)
  const voice = useStore((s) => s.voice)
  const activeTool = useStore((s) => s.activeTool)
  const providers = dash?.providers.filter((p) => p.ok).length ?? 0
  const running = activeTool ? 1 : 0
  const sys = dash?.system
  const sysOk = online && sys ? sys.cpu < 85 && sys.ram < 90 && sys.disk < 95 : false
  const rows = [
    { icon: 'core', name: 'AI Core', sub: phase === 'offline' ? 'Offline' : dash?.activity.brain === 'error' ? 'Error' : 'Active', tone: phase === 'offline' ? 'dim' : 'ok', colour: '#35c8ff' },
    { icon: 'database', name: 'Memory', sub: `${(dash?.memoryCount ?? 0).toLocaleString()} Stored`, tone: 'info', colour: '#4f8bff' },
    { icon: 'mic', name: 'Voice', sub: phase === 'offline' ? 'Offline' : voice ? 'Online' : 'Starting', tone: phase === 'offline' ? 'dim' : 'ok', colour: '#2ef2a0' },
    { icon: 'bot', name: 'Agents', sub: `${running} Running`, tone: running ? 'violet' : 'dim', colour: '#b07bff' },
    { icon: 'layers', name: 'LLMs', sub: `${providers} Connected`, tone: 'warn', colour: '#ffa53a' },
    { icon: 'shield', name: 'System', sub: online ? (sysOk ? 'Optimal' : 'Under Load') : 'Bridge Offline', tone: online && sysOk ? 'ok' : 'warn', colour: '#2ef2a0' },
  ]
  return (
    <Panel title="AI Core Overview" className="p-overview">
      <ul className="ov-list">
        {rows.map((r) => (
          <li key={r.name}>
            <span className="ov-ico" style={{ color: r.colour }}>
              <Icon name={r.icon} size={16} />
            </span>
            <span>
              <b>{r.name}</b>
              <small className={`tone-${r.tone}`}>{r.sub}</small>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/* --------------------------------------------------------------------- core */

function Core() {
  const phase = useStore((s) => s.phase)
  const caption = useStore((s) => s.caption)
  const turns = useStore((s) => s.turns)
  const activeTool = useStore((s) => s.activeTool)
  const setView = useStore((s) => s.setView)
  const last = turns[turns.length - 1]
  const line = caption || (last ? last.text : '')
  return (
    <section className="dpanel p-core">
      <i className="dpanel-c dpanel-tl" />
      <i className="dpanel-c dpanel-br" />
      <div className="core-grid" />
      <div className="core-scene">
        <Scene embedded />
      </div>
      <div className="core-title">
        <h1>MERV</h1>
        <h2>AI CORE</h2>
        <span>v1.0.0</span>
      </div>
      <div className="core-status">
        <span className={`dot phase-${phase}`} />
        {activeTool ? `Accessing · ${activeTool.replace(/^mcp__/, '').replace(/__/g, ' · ').replace(/[_-]/g, ' ')}` : phaseWords[phase]}
      </div>
      {line && (
        <div className={`core-line ${caption ? 'is-caption' : `is-${last?.role}`}`}>
          <b>{caption ? 'YOU' : last?.role === 'user' ? 'YOU' : 'MERV'}</b> {line.slice(-220)}
        </div>
      )}
      <button className="dicon core-expand" title="Full-screen core (F)" onClick={() => setView('core')}>
        <Icon name="expand" />
      </button>
    </section>
  )
}

/* --------------------------------------------------------------------- feed */

const FEED_ICON: Record<FeedItem['kind'], string> = {
  info: 'info',
  warn: 'alert',
  tip: 'sparkle',
  live: 'live',
  error: 'alert',
}
const SOURCE_ICON: Record<string, string> = {
  Tasks: 'tasks',
  Calendar: 'calendar',
  System: 'cpu',
  Network: 'wifi',
  Agents: 'bot',
  Memory: 'database',
}

export function FeedRow({ f }: { f: FeedItem }) {
  const setView = useStore((s) => s.setView)
  return (
    <li className={`feed-row k-${f.kind}`}>
      <span className="feed-ico">
        <Icon name={SOURCE_ICON[f.source] ?? FEED_ICON[f.kind]} size={15} />
      </span>
      <span className="feed-txt">
        <b>{f.title}</b>
        <small>{f.sub || f.source}</small>
      </span>
      {f.action === 'tasks' && f.kind === 'warn' ? (
        <button className="chip-btn" onClick={() => setView('tasks')}>
          View Tasks
        </button>
      ) : (
        <span className={`tag k-${f.kind}`}>{f.kind.toUpperCase()}</span>
      )}
    </li>
  )
}

function Feed() {
  const feed = useStore((s) => s.dash?.feed ?? NONE)
  return (
    <Panel title="Live Intelligence Feed" right={<span className="tag k-live">● LIVE</span>} className="p-feed">
      <ul className="feed">
        {feed.slice(0, 6).map((f) => (
          <FeedRow key={f.id} f={f} />
        ))}
        {!feed.length && <li className="empty">Nothing yet. Activity, overdue tasks and alerts appear here.</li>}
      </ul>
      <div className="dpanel-foot">
        <LinkBtn to="intel">View All Intelligence</LinkBtn>
      </div>
    </Panel>
  )
}

/* ------------------------------------------------------------------- agents */

function Agents() {
  const activeTool = useStore((s) => s.activeTool)
  const hits = useStore((s) => s.agentHits)
  const config = useStore((s) => s.dash?.config)
  const busy = activeTool ? agentFor(activeTool) : null
  const unavailable = (id: string) => id === 'browser' && config?.disabled.includes('browser')
  return (
    <Panel title="Active Agents" right={<LinkBtn to="agents">View All</LinkBtn>} className="p-agents">
      <div className="agents">
        {AGENTS.map((a) => {
          const on = busy === a.id
          const status = unavailable(a.id) ? 'Offline' : on ? 'Active' : 'Standby'
          return (
            <div key={a.id} className={`agent ${on ? 'on' : ''}`} style={{ ['--ag' as string]: a.colour }}>
              <span className="agent-ico">
                <Icon name={{ coding: 'code', research: 'search', memory: 'database', browser: 'globe', task: 'tasks', system: 'checkCircle' }[a.id]} size={18} />
              </span>
              <span className="agent-txt">
                <b>{a.name}</b>
                <small className={on ? 'tone-ok' : status === 'Offline' ? 'tone-dim' : 'tone-warn'}>
                  ● {status} <span className="agent-hits">· {hits[a.id]} calls</span>
                </small>
              </span>
              <MiniWave colour={a.colour} active={on} />
            </div>
          )
        })}
      </div>
    </Panel>
  )
}

/* ----------------------------------------------------------------- timeline */

function Timeline() {
  const now = useNow(30_000)
  const schedule = useStore((s) => s.dash?.schedule ?? NONE)
  const [range, setRange] = useState<'today' | 'tomorrow' | 'week'>('today')
  const items = useMemo(() => {
    const d0 = new Date(now)
    d0.setHours(0, 0, 0, 0)
    const day = 86400000
    const [a, b] =
      range === 'today' ? [d0.getTime(), d0.getTime() + day] : range === 'tomorrow' ? [d0.getTime() + day, d0.getTime() + 2 * day] : [d0.getTime(), d0.getTime() + 7 * day]
    return schedule.filter((e) => Date.parse(e.start) < b && Date.parse(e.end) > a)
  }, [schedule, range, now])
  return (
    <Panel
      title="Mission Timeline"
      right={
        <select className="dselect" value={range} onChange={(e) => setRange(e.target.value as typeof range)}>
          <option value="today">Today</option>
          <option value="tomorrow">Tomorrow</option>
          <option value="week">This week</option>
        </select>
      }
      className="p-timeline"
    >
      <ul className="tl">
        {items.slice(0, 5).map((e) => {
          const s = Date.parse(e.start)
          const en = Date.parse(e.end)
          const pct = now >= en ? 100 : now <= s ? 0 : ((now - s) / (en - s)) * 100
          const st = until(e.start, e.end, now)
          return (
            <li key={e.id} className={st === 'Done' ? 'done' : st === 'Now' ? 'now' : ''}>
              <time>{range === 'week' ? new Date(e.start).toLocaleDateString([], { weekday: 'short' }) + ' ' : ''}{hhmm(e.start)}</time>
              <span className="tl-dot" />
              <span className="tl-main">
                <b>{e.title}</b>
                <i className="tl-bar">
                  <i style={{ width: `${pct}%` }} />
                </i>
              </span>
              <em>{st}</em>
            </li>
          )
        })}
        {!items.length && <li className="empty">No events. Say “block out an hour for deep work at two”.</li>}
      </ul>
      <div className="dpanel-foot">
        <LinkBtn to="calendar">View Full Schedule</LinkBtn>
      </div>
    </Panel>
  )
}

/* ----------------------------------------------------------- quick commands */

function Quick() {
  const setView = useStore((s) => s.setView)
  const [adding, setAdding] = useState(false)
  const cmds = [
    { icon: 'plusBox', label: 'Start New Task', run: () => setAdding(true) },
    { icon: 'calendar', label: 'Open Calendar', run: () => setView('calendar') },
    { icon: 'mic', label: 'Start Voice Chat', run: () => talk() },
    { icon: 'playCircle', label: 'Run Workflow', run: () => setView('workflows') },
  ]
  return (
    <Panel title="Quick Commands" className="p-quick">
      <div className="quick">
        {cmds.map((c) => (
          <button key={c.label} onClick={c.run}>
            <Icon name={c.icon} size={15} /> {c.label}
          </button>
        ))}
      </div>
      {adding && <NewTaskModal onClose={() => setAdding(false)} />}
    </Panel>
  )
}

/* ------------------------------------------------------------ system monitor */

function SystemMonitor() {
  const s = useStore((st) => st.dash?.system)
  return (
    <Panel title="System Monitor" className="p-system">
      <div className="rings">
        <Ring value={s?.cpu ?? 0} label="CPU" sub={s ? `${s.cores} cores` : '—'} />
        <Ring value={s?.ram ?? 0} label="RAM" sub={s ? `${s.ramUsedGb}/${s.ramTotalGb} GB` : '—'} />
        <Ring value={s?.disk ?? 0} label="Disk" sub={s ? `${s.diskFreeGb} GB free` : '—'} />
      </div>
    </Panel>
  )
}

/* ----------------------------------------------------------- memory insights */

/** Stable pseudo-random positions from an id, so the map holds still. */
function hashPoint(id: string, w: number, h: number) {
  let x = 2166136261
  for (let i = 0; i < id.length; i++) x = Math.imul(x ^ id.charCodeAt(i), 16777619)
  const a = ((x >>> 0) % 1000) / 1000
  const b = (((x >>> 10) >>> 0) % 1000) / 1000
  return [12 + a * (w - 24), 10 + b * (h - 20)] as const
}

export function Constellation({ ids, w = 220, h = 110 }: { ids: string[]; w?: number; h?: number }) {
  const pts = (ids.length ? ids : ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']).slice(0, 40).map((id) => hashPoint(id, w, h))
  const sorted = [...pts].sort((p, q) => p[0] - q[0])
  return (
    <svg className={`constellation ${ids.length ? '' : 'ghost'}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet">
      {sorted.slice(1).map((p, i) => (
        <line key={i} x1={sorted[i][0]} y1={sorted[i][1]} x2={p[0]} y2={p[1]} />
      ))}
      {pts.map((p, i) => (
        <circle key={i} cx={p[0]} cy={p[1]} r={i % 5 === 0 ? 2.6 : 1.7} style={{ animationDelay: `${(i * 211) % 3000}ms` }} />
      ))}
    </svg>
  )
}

function MemoryInsights() {
  const d = useStore((s) => s.dash)
  return (
    <Panel title="Memory Insights" className="p-memory">
      <div className="mem">
        <div className="mem-map">
          <Constellation ids={d?.memoryRecent.map((m) => m.id) ?? []} />
          <LinkBtn to="memory">View Memory Map</LinkBtn>
        </div>
        <dl className="mem-stats">
          <dt>Memories</dt>
          <dd>{(d?.memoryCount ?? 0).toLocaleString()}</dd>
          <dt>Session Turns</dt>
          <dd>{d?.activity.turns ?? 0}</dd>
          <dt>Tool Calls</dt>
          <dd>{d?.activity.toolCalls ?? 0}</dd>
        </dl>
      </div>
    </Panel>
  )
}

/* --------------------------------------------------------------- LLM status */

const PROVIDER_ICON: Record<string, string> = {
  claude: 'sparkle',
  openai: 'target',
  gemini: 'sparkle',
  groq: 'bolt',
  openrouter: 'network',
  ollama: 'cpu',
  'claude-code': 'code',
  cursor: 'play',
  copilot: 'git',
}

export function ProviderGrid() {
  const providers = useStore((s) => s.dash?.providers ?? NONE)
  return (
    <div className="llms">
      {providers.map((p) => (
        <div key={p.id} className={`llm ${p.ok ? 'ok' : ''}`}>
          <span className="llm-ico">
            <Icon name={PROVIDER_ICON[p.id] ?? 'layers'} size={15} />
          </span>
          <span>
            <b>{p.name}</b>
            <small>{p.status}</small>
          </span>
        </div>
      ))}
      {!providers.length && <div className="empty">Waiting for the bridge…</div>}
    </div>
  )
}

function LlmStatus() {
  const n = useStore((s) => s.dash?.providers.filter((p) => p.ok).length ?? 0)
  return (
    <Panel
      title="LLM Status"
      right={
        <span className="head-right">
          <span className="tone-ok small">{n} Connected</span>
          <LinkBtn to="tools">Manage</LinkBtn>
        </span>
      }
      className="p-llm"
    >
      <ProviderGrid />
    </Panel>
  )
}

/* ------------------------------------------------------------------- layout */

export function CommandCenter() {
  return (
    <div className="cc">
      <Overview />
      <Core />
      <Feed />
      <Agents />
      <Timeline />
      <Quick />
      <SystemMonitor />
      <MemoryInsights />
      <LlmStatus />
    </div>
  )
}

/** Used by the "Executive Briefing" button. */
export const briefing = () =>
  say('Give me my executive briefing: system status, what is on my schedule today, overdue and open tasks, and anything in the intelligence feed I should act on.')
