import { HardDrive, RefreshCw } from 'lucide-react'
import { useStore } from '../../../../store'
import { mono, orb, raj } from '../../theme'
import { fmtBytes, os } from '../api'
import { Bar, Btn, Err, Spin, useLoad } from '../ui'

const COLORS = ['#00f5ff', '#a855f7', '#22c55e', '#f59e0b', '#0ea5e9']

/** How full the disk is, and how much of it MERV's own things take. */
export default function StorageApp() {
  const s = useLoad(() => os.storage(), [])
  const dash = useStore((x) => x.dash)
  if (s.loading && !s.data) return <Spin label="MEASURING" />
  const d = s.data?.disk
  const used = d ? d.total - d.free : 0
  const pct = d ? Math.round((used / d.total) * 100) : 0
  const mine = (s.data?.parts ?? []).reduce((n, p) => n + p.bytes, 0)
  const R = 62
  const circ = 2 * Math.PI * R
  return (
    <div className="ap-col pad">
      <Bar>
        <HardDrive size={14} style={{ color: '#f59e0b' }} />
        <span style={{ ...mono, opacity: 0.7 }}>{s.data?.home}</span>
        <span style={{ flex: 1 }} />
        <Btn small tone="ghost" onClick={s.reload} title="Refresh">
          <RefreshCw size={13} />
        </Btn>
      </Bar>
      <Err text={s.error} />
      <div className="st-top">
        <svg width="160" height="160" viewBox="0 0 160 160">
          <circle cx="80" cy="80" r={R} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="12" />
          <circle
            cx="80"
            cy="80"
            r={R}
            fill="none"
            stroke={pct > 90 ? '#ef4444' : pct > 75 ? '#f59e0b' : '#00f5ff'}
            strokeWidth="12"
            strokeLinecap="round"
            strokeDasharray={`${(pct / 100) * circ} ${circ}`}
            transform="rotate(-90 80 80)"
            style={{ filter: 'drop-shadow(0 0 6px currentColor)', transition: 'stroke-dasharray .8s' }}
          />
          <text x="80" y="78" textAnchor="middle" fill="#dcebff" style={{ ...orb, fontSize: 26 }}>
            {pct}%
          </text>
          <text x="80" y="100" textAnchor="middle" fill="rgba(255,255,255,0.4)" style={{ ...mono, fontSize: 9 }}>
            USED
          </text>
        </svg>
        <div className="st-kv">
          <div>
            <small style={{ ...mono }}>DISK</small>
            <b style={{ ...raj }}>{d ? fmtBytes(d.total) : '—'}</b>
          </div>
          <div>
            <small style={{ ...mono }}>FREE</small>
            <b style={{ ...raj }}>{d ? fmtBytes(d.free) : '—'}</b>
          </div>
          <div>
            <small style={{ ...mono }}>MERV KEEPS</small>
            <b style={{ ...raj }}>{fmtBytes(mine)}</b>
          </div>
          <div>
            <small style={{ ...mono }}>MEMORIES</small>
            <b style={{ ...raj }}>{dash?.memoryCount ?? '—'}</b>
          </div>
        </div>
      </div>
      <div className="ap-label" style={{ ...mono }}>WHAT MERV KEEPS</div>
      <div className="st-bar">
        {(s.data?.parts ?? []).map((p, i) => (
          <i key={p.name} style={{ width: `${mine ? (p.bytes / mine) * 100 : 0}%`, background: COLORS[i % COLORS.length] }} title={p.name} />
        ))}
      </div>
      <div className="st-parts">
        {(s.data?.parts ?? []).map((p, i) => (
          <div key={p.name}>
            <i style={{ background: COLORS[i % COLORS.length] }} />
            <span style={{ ...raj }}>{p.name}</span>
            <b style={{ ...mono }}>{fmtBytes(p.bytes)}</b>
          </div>
        ))}
      </div>
    </div>
  )
}
