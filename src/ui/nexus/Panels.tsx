import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity, Brain, Clock, Cpu, Database, Download, File, Folder, Globe, HardDrive, Plus, Search, Send,
  Tag, Terminal, Trash2, TrendingUp, Wifi, X, Zap,
} from 'lucide-react'
import { useStore } from '../../store'
import { say } from '../../lib/actions'
import { api, type Memory } from '../../lib/dash'
import { C, mono, orb, raj } from './theme'
import { fmtUptime, notify, useHistory } from './data'

/* ----------------------------------------------------------------- shared */

function Head({ icon, title, color, right }: { icon: ReactNode; title: string; color: string; right?: ReactNode }) {
  return (
    <div className="nx-phead">
      <div>
        <span style={{ color }}>{icon}</span>
        <span style={{ ...orb, color, fontSize: 11, letterSpacing: '0.15em' }}>{title}</span>
      </div>
      {right}
    </div>
  )
}

function Live({ color = C.green, label = 'LIVE' }: { color?: string; label?: string }) {
  return (
    <div className="nx-live">
      <motion.i style={{ background: color }} animate={{ opacity: [1, 0.3, 1] }} transition={{ duration: 1.5, repeat: Infinity }} />
      <span style={{ ...mono, color, fontSize: 9 }}>{label}</span>
    </div>
  )
}

function Spark({ data, color, id }: { data: number[]; color: string; id: string }) {
  const w = 100
  const h = 36
  const pts = data.length > 1 ? data : [0, 0]
  const max = Math.max(100, ...pts)
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * w, h - 2 - (v / max) * (h - 4)] as const)
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="nx-spark">
      <defs>
        <linearGradient id={`g-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color} stopOpacity={0.25} />
          <stop offset="95%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#g-${id})`} />
      <path d={line} stroke={color} strokeWidth={1.5} fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

const healthColor = (v: number) => (v < 60 ? C.green : v < 80 ? C.amber : C.red)

/* ---------------------------------------------------------------- monitor */

export function SystemMonitor() {
  const d = useStore((s) => s.dash)
  const online = useStore((s) => s.dashOnline)
  const hist = useHistory()
  const s = d?.system
  const lat = s?.network.latencyMs ?? null
  const metrics = [
    { key: 'cpu', label: 'CPU', value: s?.cpu ?? 0, unit: '%', bar: s?.cpu ?? 0, color: C.cyan, icon: <Cpu size={12} />, data: hist.cpu, sub: s ? `${s.cores} cores` : '' },
    { key: 'ram', label: 'MEMORY', value: s?.ram ?? 0, unit: '%', bar: s?.ram ?? 0, color: C.purple, icon: <Database size={12} />, data: hist.ram, sub: s ? `${s.ramUsedGb}/${s.ramTotalGb} GB` : '' },
    { key: 'disk', label: 'DISK', value: s?.disk ?? 0, unit: '%', bar: s?.disk ?? 0, color: C.amber, icon: <HardDrive size={12} />, data: hist.disk, sub: s ? `${s.diskFreeGb} GB free` : '' },
    { key: 'lat', label: 'NETWORK', value: lat ?? 0, unit: 'ms', bar: lat === null ? 0 : Math.min(100, lat / 3), color: C.sky, icon: <Wifi size={12} />, data: hist.lat, sub: s?.network.label ?? '' },
  ]
  const health = s ? Math.round((s.cpu + s.ram + s.disk) / 3) : 0
  const hc = online ? healthColor(health) : C.slate
  const r = 20
  const circ = 2 * Math.PI * r
  const a = d?.activity

  return (
    <div className="nx-pbody">
      <Head icon={<Activity size={16} />} title="SYSTEM MONITOR" color={C.cyan} right={<Live color={online ? C.green : C.red} label={online ? 'LIVE' : 'OFFLINE'} />} />

      <div className="nx-card nx-health" style={{ borderColor: `${hc}40` }}>
        <div className="nx-health-ring">
          <svg viewBox="0 0 48 48">
            <circle cx="24" cy="24" r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="4" />
            <motion.circle
              cx="24" cy="24" r={r} fill="none" stroke={hc} strokeWidth="4" strokeLinecap="round"
              strokeDasharray={circ}
              animate={{ strokeDashoffset: circ * (1 - health / 100) }}
              transition={{ duration: 1, ease: 'easeOut' }}
              style={{ filter: `drop-shadow(0 0 4px ${hc})` }}
            />
          </svg>
          <span style={{ ...orb, color: hc, fontSize: 10 }}>{online ? health : '—'}</span>
        </div>
        <div className="nx-health-text">
          <span style={{ ...raj, color: 'rgba(255,255,255,0.75)', fontSize: 13 }}>{s?.host ?? 'System Health'}</span>
          <span style={{ ...mono, color: 'rgba(255,255,255,0.35)', fontSize: 10 }}>UPTIME: {s ? fmtUptime(s.uptime) : '—'}</span>
          <span style={{ ...mono, color: C.amber, fontSize: 10 }}>LOAD {s ? s.load.toFixed(2) : '—'}</span>
        </div>
        <span style={{ ...raj, color: hc, fontSize: 12, marginLeft: 'auto', fontWeight: 600 }}>
          {!online ? 'NO BRIDGE' : health < 60 ? 'OPTIMAL' : health < 80 ? 'MODERATE' : 'HIGH LOAD'}
        </span>
      </div>

      <div className="nx-metrics">
        {metrics.map((m) => (
          <div key={m.key} className="nx-card nx-metric" style={{ borderColor: `${m.color}40` }}>
            <div className="nx-row">
              <div className="nx-row" style={{ gap: 6 }}>
                <span style={{ color: m.color }}>{m.icon}</span>
                <span style={{ ...mono, color: 'rgba(255,255,255,0.5)', fontSize: 10 }}>{m.label}</span>
              </div>
              <span style={{ ...orb, color: m.color, fontSize: 14, textShadow: `0 0 8px ${m.color}` }}>
                {online ? Math.round(m.value) : '—'}
                <span style={{ fontSize: 9, opacity: 0.7 }}>{m.unit}</span>
              </span>
            </div>
            <div className="nx-bar">
              <motion.i animate={{ width: `${m.bar}%` }} transition={{ duration: 1, ease: 'easeOut' }} style={{ background: `linear-gradient(90deg, ${m.color}80, ${m.color})`, boxShadow: `0 0 6px ${m.color}` }} />
            </div>
            <Spark data={m.data} color={m.color} id={m.key} />
            <span style={{ ...mono, color: 'rgba(255,255,255,0.3)', fontSize: 8 }}>{m.sub}</span>
          </div>
        ))}
      </div>

      <div className="nx-card" style={{ borderColor: 'rgba(0,245,255,0.12)' }}>
        <div style={{ ...mono, color: 'rgba(0,245,255,0.6)', fontSize: 10, marginBottom: 6 }}>MERV ACTIVITY</div>
        {[
          ['AI core', a ? (a.brain === 'ready' ? 'Ready' : a.brain === 'starting' ? 'Starting' : 'Error') : '—'],
          ['Model', a?.model || d?.config.model || '—'],
          ['Sessions · clients', a ? `${a.sessions} · ${a.clients}` : '—'],
          ['Turns · tool calls', a ? `${a.turns} · ${a.toolCalls}` : '—'],
          ['Last tool', a?.lastTool ? a.lastTool.name.replace(/^mcp__\w+__/, '') : '—'],
        ].map(([k, v]) => (
          <div key={k} className="nx-kv">
            <span>{k}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------- memory */

const agoShort = (iso: string) => {
  const diff = Date.now() - Date.parse(iso)
  if (diff < 3600000) return `${Math.max(0, Math.floor(diff / 60000))}m ago`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`
  return `${Math.floor(diff / 86400000)}d ago`
}

export function MemoryPanel() {
  const d = useStore((s) => s.dash)
  const setView = useStore((s) => s.setView)
  const recent = d?.memoryRecent
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Memory[] | null>(null)
  const [tag, setTag] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')

  // Searching the whole store, not just the recent few, once a query is typed.
  useEffect(() => {
    const q = query.trim()
    if (!q) return setFound(null)
    const t = setTimeout(() => {
      api.searchMemory(q).then(setFound).catch(() => setFound([]))
    }, 250)
    return () => clearTimeout(t)
  }, [query])

  const list = (found ?? recent ?? []).filter((m) => !tag || m.tags.includes(tag))
  const tags = useMemo(() => [...new Set((recent ?? []).flatMap((m) => m.tags))].slice(0, 12), [recent])

  const save = async () => {
    const text = draft.trim()
    if (!text) return
    try {
      await api.remember(text)
      notify({ type: 'success', title: 'Memory saved', message: text.slice(0, 80) })
      setDraft('')
      setAdding(false)
    } catch (e) {
      notify({ type: 'error', title: 'Could not save', message: (e as Error).message })
    }
  }

  return (
    <div className="nx-pbody">
      <Head
        icon={<Brain size={16} />}
        title="MEMORY CORE"
        color={C.purple}
        right={
          <button className="nx-mini" onClick={() => setView('memory')} style={{ ...mono, color: 'rgba(168,85,247,0.8)' }}>
            OPEN ALL
          </button>
        }
      />

      <div className="nx-card nx-sync" style={{ borderColor: 'rgba(168,85,247,0.2)' }}>
        {[
          { icon: HardDrive, label: 'STORED', value: String(d?.memoryCount ?? 0), color: C.green },
          { icon: Clock, label: 'RECENT', value: String(recent?.length ?? 0), color: C.cyan },
          { icon: Tag, label: 'TAGS', value: String(tags.length), color: C.purple },
        ].map(({ icon: Icon, label, value, color }) => (
          <div key={label}>
            <Icon size={12} style={{ color }} />
            <div>
              <div style={{ ...mono, color: 'rgba(255,255,255,0.4)', fontSize: 8 }}>{label}</div>
              <div style={{ ...mono, color, fontSize: 10 }}>{value}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="nx-search" style={{ borderColor: 'rgba(168,85,247,0.25)' }}>
        <Search size={14} style={{ color: 'rgba(168,85,247,0.6)' }} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search memories..." />
        {query && (
          <button onClick={() => setQuery('')} aria-label="Clear">
            <X size={14} />
          </button>
        )}
      </div>

      {!!tags.length && (
        <div className="nx-chips">
          {tags.map((t) => (
            <button key={t} className={`nx-chip purple ${tag === t ? 'on' : ''}`} onClick={() => setTag(tag === t ? null : t)}>
              <Tag size={10} /> {t}
            </button>
          ))}
        </div>
      )}

      <div className="nx-scroll purple">
        <AnimatePresence initial={false}>
          {list.map((m, i) => (
            <motion.div
              key={m.id}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              transition={{ delay: Math.min(i, 8) * 0.04 }}
              className="nx-mem"
            >
              <p style={{ ...raj }}>{m.text}</p>
              <div className="nx-row">
                <div className="nx-tags">
                  {m.tags.map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                </div>
                <span className="nx-when">
                  <Clock size={10} /> {agoShort(m.at)}
                </span>
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
        {!list.length && (
          <div className="nx-empty">{query ? 'Nothing matches.' : d ? 'No memories yet. Ask MERV to remember something.' : 'Waiting for the bridge…'}</div>
        )}
      </div>

      {adding ? (
        <div className="nx-search" style={{ borderColor: 'rgba(168,85,247,0.4)' }}>
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save()
              if (e.key === 'Escape') setAdding(false)
            }}
            placeholder="Something to remember..."
          />
          <button onClick={() => void save()} aria-label="Save" style={{ color: C.purple }}>
            <Send size={14} />
          </button>
        </div>
      ) : (
        <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} className="nx-add" onClick={() => setAdding(true)}>
          <Plus size={14} style={{ color: C.purple }} />
          <span style={{ ...mono }}>ADD MEMORY</span>
        </motion.button>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------- console */

const SUGGESTIONS: [string, string][] = [
  ['status', 'Give me a quick system status.'],
  ['briefing', 'Give me my executive briefing.'],
  ['tasks', 'What are my open tasks?'],
  ['today', "What's on my calendar today?"],
  ['network', 'Scan my network and tell me what devices are on it.'],
  ['help', 'What can you do?'],
]

const hms = (t?: number) => (t ? new Date(t).toLocaleTimeString([], { hour12: false }) : '')

export function CommandConsole() {
  const turns = useStore((s) => s.turns)
  const phase = useStore((s) => s.phase)
  const tool = useStore((s) => s.activeTool)
  const caption = useStore((s) => s.caption)
  const clear = useStore((s) => s.clearScreen)
  const [input, setInput] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const busy = phase === 'thinking' || phase === 'tooling'
  const offline = phase === 'offline' || phase === 'boot'

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns, busy])

  const submit = () => {
    const text = input.trim()
    if (!text || offline) return
    setInput('')
    say(text)
  }

  const exportLog = () => {
    const txt = turns.map((t) => `[${hms(t.at)}] ${t.role === 'user' ? 'You' : 'MERV'}: ${t.text}`).join('\n\n')
    const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `merv-conversation-${new Date().toISOString().slice(0, 10)}.txt`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="nx-pbody">
      <Head
        icon={<Terminal size={16} />}
        title="COMMAND CONSOLE"
        color={C.cyan}
        right={
          <div className="nx-row" style={{ gap: 8 }}>
            <button className="nx-ibtn" onClick={exportLog} disabled={!turns.length} title="Download conversation" aria-label="Download conversation">
              <Download size={12} />
            </button>
            <button className="nx-ibtn" onClick={() => clear('transcript')} disabled={!turns.length} title="Clear conversation" aria-label="Clear conversation">
              <Trash2 size={12} />
            </button>
          </div>
        }
      />

      <div className="nx-scroll nx-msgs">
        {!turns.length && (
          <div className="nx-empty">
            {offline ? 'MERV is offline. Tap the core to start him.' : 'Say “Hey MERV”, tap the core, or type below.'}
          </div>
        )}
        <AnimatePresence initial={false}>
          {turns.map((t, i) => {
            const me = t.role === 'user'
            const streaming = !me && i === turns.length - 1 && phase === 'speaking'
            return (
              <motion.div
                key={t.id}
                initial={{ opacity: 0, y: 10, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: 0.25 }}
                className={`nx-msg ${me ? 'me' : 'ai'}`}
              >
                {!me && <i className="nx-dot ai" />}
                <div className="nx-bubble">
                  <p style={{ ...raj }}>
                    {t.text || (i === turns.length - 1 ? caption : '')}
                    {streaming && (
                      <motion.span animate={{ opacity: [1, 0] }} transition={{ duration: 0.5, repeat: Infinity }} style={{ color: C.cyan }}>
                        ▋
                      </motion.span>
                    )}
                  </p>
                  {!!t.tools?.length && (
                    <div className="nx-tools">
                      {[...new Set(t.tools)].slice(0, 4).map((x) => (
                        <span key={x}>
                          <Zap size={9} /> {x.replace(/^mcp__\w+__/, '')}
                        </span>
                      ))}
                    </div>
                  )}
                  <span className="nx-ts">{hms(t.at)}</span>
                </div>
                {me && <i className="nx-dot me" />}
              </motion.div>
            )
          })}
        </AnimatePresence>
        <AnimatePresence>
          {busy && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} className="nx-msg ai">
              <i className="nx-dot ai" />
              <div className="nx-typing">
                {[0, 1, 2].map((i) => (
                  <motion.i key={i} animate={{ y: [-2, 2, -2] }} transition={{ duration: 0.8, repeat: Infinity, delay: i * 0.15 }} />
                ))}
                {tool && <span style={{ ...mono }}>{tool.replace(/^mcp__\w+__/, '')}</span>}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div ref={end} />
      </div>

      <div className="nx-chips">
        {SUGGESTIONS.map(([label, text]) => (
          <motion.button
            key={label}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            className="nx-chip"
            onClick={() => {
              setInput(text)
              inputRef.current?.focus()
            }}
          >
            {label}
          </motion.button>
        ))}
      </div>

      <div className="nx-search nx-cmd">
        <span style={{ ...mono, color: 'rgba(0,245,255,0.5)', fontSize: 12 }}>{'>'}</span>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder={offline ? 'Start MERV first…' : 'Enter command or speak...'}
          enterKeyHint="send"
        />
        <motion.button whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} onClick={submit} disabled={!input.trim() || offline} className={`nx-send ${input.trim() && !offline ? 'on' : ''}`} aria-label="Send">
          <Send size={14} />
        </motion.button>
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------- search */

type Hit = { kind: 'memory' | 'file' | 'folder'; title: string; snippet: string; source: string }

const KIND_COLOUR: Record<Hit['kind'], string> = { memory: C.purple, file: C.amber, folder: C.cyan }
const SUGGESTED = ['latest AI news', 'weather this week', 'my notes', 'project plan', 'devices on my network']
const RECENT_KEY = 'merv.search.recent'

function loadRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}

export function SearchPanel() {
  const [query, setQuery] = useState('')
  const [searched, setSearched] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [tab, setTab] = useState<'all' | 'memory' | 'files'>('all')
  const [recent, setRecent] = useState<string[]>(loadRecent)

  const search = async (q: string) => {
    q = q.trim()
    if (!q) return setHits(null)
    setLoading(true)
    setSearched(q)
    const next = [q, ...recent.filter((x) => x !== q)].slice(0, 6)
    setRecent(next)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
    const [mem, kb] = await Promise.all([
      api.searchMemory(q).catch(() => [] as Memory[]),
      api.knowledge().catch(() => ({ roots: [], items: [] })),
    ])
    const words = q.toLowerCase().split(/\s+/)
    const files = kb.items.filter((f) => words.every((w) => f.name.toLowerCase().includes(w) || f.path.toLowerCase().includes(w)))
    setHits([
      ...mem.map<Hit>((m) => ({ kind: 'memory', title: m.text.slice(0, 70), snippet: m.text, source: m.tags.join(' · ') || 'memory' })),
      ...files.slice(0, 30).map<Hit>((f) => ({
        kind: f.dir ? 'folder' : 'file',
        title: f.name,
        snippet: f.dir ? 'Folder' : `${(f.size / 1024).toFixed(1)} KB · ${new Date(f.modified).toLocaleDateString()}`,
        source: f.path,
      })),
    ])
    setLoading(false)
  }

  const shown = (hits ?? []).filter((h) => tab === 'all' || (tab === 'memory' ? h.kind === 'memory' : h.kind !== 'memory'))
  const askWeb = (q: string) => say(`Search the web for "${q}" and tell me what you find.`)

  return (
    <div className="nx-pbody">
      <Head icon={<Globe size={16} />} title="DATA SEARCH" color={C.sky} right={<Live color={C.green} label="MEMORY + FILES" />} />

      <div className="nx-search" style={{ borderColor: 'rgba(14,165,233,0.3)' }}>
        <Search size={14} style={{ color: 'rgba(14,165,233,0.6)' }} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void search(query)} placeholder="Search memories and files..." enterKeyHint="search" />
        {query && (
          <button onClick={() => { setQuery(''); setHits(null) }} aria-label="Clear">
            <X size={14} />
          </button>
        )}
        <motion.button whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="nx-go" onClick={() => void search(query)}>
          GO
        </motion.button>
      </div>

      <div className="nx-row" style={{ gap: 8, justifyContent: 'flex-start' }}>
        {([
          ['all', Globe, 'ALL'],
          ['memory', Brain, 'MEMORY'],
          ['files', File, 'FILES'],
        ] as const).map(([id, Icon, label]) => (
          <button key={id} className={`nx-tab sky ${tab === id ? 'on' : ''}`} onClick={() => setTab(id)}>
            <Icon size={12} /> {label}
          </button>
        ))}
      </div>

      <div className="nx-scroll sky">
        {loading ? (
          [1, 2, 3].map((i) => (
            <motion.div key={i} className="nx-skel" animate={{ opacity: [0.3, 0.6, 0.3] }} transition={{ duration: 1.5, repeat: Infinity, delay: i * 0.1 }}>
              <i style={{ width: '60%' }} />
              <i style={{ width: '90%' }} />
            </motion.div>
          ))
        ) : hits ? (
          <>
            <span style={{ ...mono, color: 'rgba(255,255,255,0.3)', fontSize: 9 }}>
              {shown.length} RESULTS FOR "{searched.toUpperCase()}"
            </span>
            {shown.map((h, i) => (
              <motion.div key={`${h.source}${i}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.06 }} className="nx-hit">
                <div className="nx-row" style={{ alignItems: 'flex-start' }}>
                  <span style={{ ...raj, color: 'rgba(220,240,255,0.9)', fontSize: 13 }}>{h.title}</span>
                  <span className="nx-badge" style={{ color: KIND_COLOUR[h.kind], borderColor: `${KIND_COLOUR[h.kind]}4d`, background: `${KIND_COLOUR[h.kind]}15` }}>
                    {h.kind.toUpperCase()}
                  </span>
                </div>
                {h.kind === 'memory' ? null : <p>{h.snippet}</p>}
                <div className="nx-row" style={{ justifyContent: 'flex-start', gap: 4 }}>
                  {h.kind === 'memory' ? <Brain size={10} /> : h.kind === 'folder' ? <Folder size={10} /> : <File size={10} />}
                  <span className="nx-src">{h.source}</span>
                </div>
              </motion.div>
            ))}
            <button className="nx-add sky" onClick={() => askWeb(searched)}>
              <Globe size={14} /> <span style={{ ...mono }}>ASK MERV TO SEARCH THE WEB</span>
            </button>
          </>
        ) : (
          <>
            <div className="nx-sub">
              <TrendingUp size={12} /> SUGGESTED
            </div>
            <div className="nx-chips">
              {SUGGESTED.map((t) => (
                <button key={t} className="nx-chip sky" onClick={() => { setQuery(t); void search(t) }}>
                  {t}
                </button>
              ))}
            </div>
            {!!recent.length && (
              <>
                <div className="nx-sub">
                  <Clock size={12} /> RECENT SEARCHES
                </div>
                {recent.map((h) => (
                  <motion.button key={h} whileHover={{ x: 4 }} className="nx-recent" onClick={() => { setQuery(h); void search(h) }}>
                    <Clock size={12} /> <span>{h}</span>
                  </motion.button>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
