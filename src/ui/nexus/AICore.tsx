import { motion } from 'framer-motion'
import { useStore, type Phase } from '../../store'
import { start, standDown, talk } from '../../lib/actions'
import { coreLook, mono, orb, raj } from './theme'

/**
 * The core: MERV's state at a glance. Its colour and pulse follow what he is
 * doing (standby, listening, thinking, speaking), the figures around it are
 * live readings from the bridge, and a tap on it is the same as the talk
 * button — or powers him on, when he is off.
 */

const LIVE: Phase[] = ['listening', 'waking']

export function onCoreTap() {
  const phase = useStore.getState().phase
  if (phase === 'offline') start()
  else if (phase === 'boot') return
  else if (LIVE.includes(phase)) standDown()
  else talk()
}

function useReadings(): { label: string; value: string }[] {
  const d = useStore((s) => s.dash)
  const turns = useStore((s) => s.turns.length)
  const s = d?.system
  const pct = (v?: number) => (v === undefined ? '—' : `${Math.round(v)}%`)
  return [
    { label: 'CPU', value: pct(s?.cpu) },
    { label: 'RAM', value: pct(s?.ram) },
    { label: 'DISK', value: pct(s?.disk) },
    { label: 'NET', value: s?.network.latencyMs ? `${s.network.latencyMs}ms` : '—' },
    { label: 'TOOLS', value: String(d?.activity.toolCalls ?? 0) },
    { label: 'TURNS', value: String(d?.activity.turns ?? turns) },
    { label: 'MEM', value: String(d?.memoryCount ?? 0) },
    { label: 'TASKS', value: String(d?.taskCounts.open ?? 0) },
  ]
}

export function AICore() {
  const phase = useStore((s) => s.phase)
  const tool = useStore((s) => s.activeTool)
  const accent = useStore((s) => s.ui.accent)
  const level = useStore((s) => (s.phase === 'listening' || s.phase === 'speaking' ? s.level : 0))
  const d = useStore((s) => s.dash)
  const online = useStore((s) => s.dashOnline)
  const look = coreLook(phase, tool, accent)
  const readings = useReadings()
  const idle = phase === 'dormant' || phase === 'offline'

  const bars = [
    { label: 'NEURAL', w: d?.activity.brain === 'ready' ? 90 : d?.activity.brain === 'starting' ? 40 : 10 },
    { label: 'VOICE', w: phase === 'offline' ? 8 : Math.min(100, 35 + level * 120) },
    { label: 'MEMORY', w: d ? Math.min(100, 30 + (d.memoryCount % 70)) : 10 },
    { label: 'NETWORK', w: online ? 85 : 8 },
  ]

  return (
    <div className="nx-core-wrap">
      <div className="nx-core" style={{ perspective: 600 }}>
        {/* Live readings around the rings */}
        {readings.map((r, i) => {
          const a = (i / readings.length) * Math.PI * 2 - Math.PI / 2
          return (
            <motion.div
              key={r.label}
              className="nx-core-reading"
              style={{ left: 190 + Math.cos(a) * 168, top: 190 + Math.sin(a) * 168, ...mono, color: look.color }}
              animate={{ opacity: [0.45, 0.95, 0.45] }}
              transition={{ duration: 3, repeat: Infinity, delay: i * 0.25 }}
            >
              <b>{r.value}</b>
              <span>{r.label}</span>
            </motion.div>
          )
        })}

        <motion.div className="nx-ring" style={{ width: 340, height: 340, border: '1px dashed rgba(0,245,255,0.1)' }} animate={{ rotate: 360 }} transition={{ duration: 40, repeat: Infinity, ease: 'linear' }} />
        <motion.div className="nx-ring" style={{ width: 300, height: 300, border: `1px solid ${look.color}33`, rotateX: 20 }} animate={{ rotate: 360 }} transition={{ duration: 20, repeat: Infinity, ease: 'linear' }} />
        <motion.div className="nx-ring" style={{ width: 260, height: 260, borderWidth: 1.5, borderStyle: 'solid', borderColor: `${look.color} ${look.color}4d ${look.color}4d ${look.color}4d`, rotateX: -15 }} animate={{ rotate: -360 }} transition={{ duration: 14, repeat: Infinity, ease: 'linear' }} />
        <motion.div className="nx-ring" style={{ width: 210, height: 210, borderWidth: 1, borderStyle: 'solid', borderColor: `${look.ring} transparent ${look.ring} transparent` }} animate={{ rotate: 360 }} transition={{ duration: look.busy ? 3 : 8, repeat: Infinity, ease: 'linear' }} />

        {[1.4, 1.6].map((s, i) => (
          <motion.div
            key={s}
            className="nx-ring"
            style={{ width: 180, height: 180, border: `1px solid ${look.color}` }}
            animate={{ scale: [1, s], opacity: [0.5, 0] }}
            transition={{ duration: look.pulse * 1.3, repeat: Infinity, delay: i * look.pulse * 0.6, ease: 'easeOut' }}
          />
        ))}

        <motion.button
          className="nx-orb"
          onClick={onCoreTap}
          aria-label={phase === 'offline' ? 'Initialise MERV' : LIVE.includes(phase) ? 'Stop listening' : 'Talk to MERV'}
          style={{
            background: `radial-gradient(circle at 35% 35%, ${look.color}40 0%, rgba(0,5,20,0.9) 60%, rgba(0,2,10,1) 100%)`,
            border: `2px solid ${look.color}`,
            boxShadow: `0 0 ${40 + level * 60}px ${look.glow}, 0 0 80px ${look.glow.replace(/[\d.]+\)$/, '0.25)')}, inset 0 0 40px ${look.glow.replace(/[\d.]+\)$/, '0.3)')}`,
          }}
          animate={{ scale: idle ? [1, 1.03, 1] : [1, 1.05 + level * 0.1, 1] }}
          transition={{ duration: look.pulse, repeat: Infinity, ease: 'easeInOut' }}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.96 }}
        >
          <motion.div
            className="nx-orb-inner"
            style={{ background: `radial-gradient(circle, ${look.color}30 0%, transparent 70%)` }}
            animate={{ opacity: [0.4, 0.9, 0.4] }}
            transition={{ duration: look.pulse, repeat: Infinity }}
          />
          <motion.svg
            width="40"
            height="40"
            viewBox="0 0 40 40"
            fill="none"
            animate={{ rotate: look.busy ? 360 : 0 }}
            transition={look.busy ? { duration: 2, repeat: Infinity, ease: 'linear' } : { duration: 0.6 }}
            style={{ filter: `drop-shadow(0 0 6px ${look.color})` }}
          >
            <circle cx="20" cy="20" r="16" stroke={look.color} strokeWidth="1" opacity="0.6" />
            <circle cx="20" cy="20" r="10" stroke={look.color} strokeWidth="1.5" />
            <circle cx="20" cy="20" r="4" fill={look.color} />
            <line x1="20" y1="2" x2="20" y2="9" stroke={look.color} strokeWidth="1.5" />
            <line x1="20" y1="31" x2="20" y2="38" stroke={look.color} strokeWidth="1.5" />
            <line x1="2" y1="20" x2="9" y2="20" stroke={look.color} strokeWidth="1.5" />
            <line x1="31" y1="20" x2="38" y2="20" stroke={look.color} strokeWidth="1.5" />
          </motion.svg>
          <span style={{ ...orb, color: look.color, fontSize: 9, letterSpacing: '0.3em', marginTop: 6, textShadow: `0 0 8px ${look.color}` }}>MERV</span>
        </motion.button>
      </div>

      <div className="nx-core-label">
        <motion.div
          key={look.label}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          style={{ ...orb, color: look.color, fontSize: 16, letterSpacing: '0.25em', textShadow: `0 0 12px ${look.color}` }}
        >
          {look.label}
        </motion.div>
        <div style={{ ...mono, color: 'rgba(255,255,255,0.35)', fontSize: 10, marginTop: 4, letterSpacing: '0.1em' }}>{look.sub}</div>
      </div>

      <div className="nx-core-bars">
        {bars.map((b) => (
          <div key={b.label}>
            <div className="nx-core-bar">
              <motion.i style={{ background: look.color, boxShadow: `0 0 4px ${look.color}` }} animate={{ width: `${b.w}%` }} transition={{ duration: 0.8 }} />
            </div>
            <span style={{ ...mono }}>{b.label}</span>
          </div>
        ))}
      </div>
      <div className="nx-core-hint" style={{ ...raj }}>
        {phase === 'offline' ? 'TAP THE CORE TO START' : LIVE.includes(phase) ? 'TAP THE CORE TO STOP' : 'TAP THE CORE TO TALK'}
      </div>
    </div>
  )
}
