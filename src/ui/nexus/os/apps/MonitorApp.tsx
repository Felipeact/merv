import { useId } from 'react'
import { Activity, Cpu, HardDrive, MemoryStick, Radio, Server } from 'lucide-react'
import { useStore } from '../../../../store'
import { C, mono, orb, raj } from '../../theme'
import { fmtUptime, useHistory } from '../../data'
import { Empty } from '../ui'

/** A bigger line chart than the sidebar's sparklines, with a grid and the latest value. */
function Chart({ data, color, max = 100, unit = '%' }: { data: number[]; color: string; max?: number; unit?: string }) {
  const id = useId().replace(/:/g, '')
  const W = 300
  const H = 90
  const top = Math.max(max, ...data, 1)
  const pts = data.map((v, i) => [data.length < 2 ? W : (i / (data.length - 1)) * W, H - (v / top) * (H - 6) - 3] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mo-chart">
      <defs>
        <linearGradient id={`g${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.35" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} className="mo-grid" />
      ))}
      {pts.length > 1 && (
        <>
          <path d={`${line} L${W},${H} L0,${H} Z`} fill={`url(#g${id})`} />
          <path d={line} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        </>
      )}
      <text x={W - 4} y="12" textAnchor="end" className="mo-max">
        {Math.round(top)}
        {unit}
      </text>
    </svg>
  )
}

export default function MonitorApp() {
  const d = useStore((s) => s.dash)
  const h = useHistory()
  if (!d) return <Empty icon={<Activity size={22} />} title="Waiting for MERV Core" sub="The figures come from the bridge every two seconds." />
  const s = d.system
  const cards = [
    { icon: Cpu, label: 'CPU', value: `${Math.round(s.cpu)}%`, sub: `${s.cores} cores · load ${s.load.toFixed(2)}`, data: h.cpu, color: C.cyan },
    { icon: MemoryStick, label: 'MEMORY', value: `${Math.round(s.ram)}%`, sub: `${s.ramUsedGb.toFixed(1)} / ${s.ramTotalGb.toFixed(1)} GB`, data: h.ram, color: C.purple },
    { icon: HardDrive, label: 'DISK', value: `${Math.round(s.disk)}%`, sub: `${s.diskFreeGb.toFixed(0)} GB free`, data: h.disk, color: C.amber },
    {
      icon: Radio,
      label: 'NETWORK',
      value: s.network.latencyMs == null ? '—' : `${Math.round(s.network.latencyMs)} ms`,
      sub: s.network.label,
      data: h.lat,
      color: C.green,
      max: 200,
      unit: 'ms',
    },
  ]
  const a = d.activity
  return (
    <div className="ap-col pad mo">
      <div className="mo-host">
        <Server size={16} />
        <b style={{ ...orb }}>{s.host}</b>
        <span style={{ ...mono }}>
          {s.platform.toUpperCase()} · UP {fmtUptime(s.uptime)}
        </span>
        <i className={`ap-live ${a.brain === 'ready' ? '' : 'red'}`} />
        <span style={{ ...mono }}>CORE {a.brain.toUpperCase()}</span>
      </div>
      <div className="mo-grid-cards">
        {cards.map((c) => (
          <div key={c.label} className="mo-card" style={{ ['--c' as string]: c.color }}>
            <div className="mo-card-head">
              <c.icon size={14} />
              <span style={{ ...mono }}>{c.label}</span>
              <b style={{ ...orb }}>{c.value}</b>
            </div>
            <Chart data={c.data} color={c.color} max={c.max} unit={c.unit} />
            <small style={{ ...raj }}>{c.sub}</small>
          </div>
        ))}
      </div>
      <div className="mo-stats">
        {[
          ['SESSIONS', a.sessions],
          ['CLIENTS', a.clients],
          ['TURNS', a.turns],
          ['TOOL CALLS', a.toolCalls],
          ['MEMORIES', d.memoryCount],
          ['OPEN TASKS', d.taskCounts.open],
        ].map(([k, v]) => (
          <div key={k}>
            <b style={{ ...orb }}>{v}</b>
            <span style={{ ...mono }}>{k}</span>
          </div>
        ))}
      </div>
      <div className="mo-providers">
        <span className="ap-label" style={{ ...mono }}>
          AI PROVIDERS
        </span>
        {d.providers.map((p) => (
          <div key={p.id} className={p.ok ? 'ok' : ''}>
            <i />
            <b style={{ ...raj }}>{p.name}</b>
            <span style={{ ...mono }}>{p.status}</span>
          </div>
        ))}
        {a.lastTool && (
          <small style={{ ...mono }}>
            LAST TOOL · {a.lastTool.name} · {Math.round((d.now - a.lastTool.at) / 1000)}s AGO
          </small>
        )}
      </div>
    </div>
  )
}
