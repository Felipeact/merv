import { KeyRound, Lock, RefreshCw, ScanFace, Shield, ShieldAlert, ShieldCheck, Mic, Network } from 'lucide-react'
import { net } from '../../../../lib/network'
import { mono, raj } from '../../theme'
import { get, os } from '../api'
import { launch } from '../registry'
import { Bar, Btn, Err, useLoad } from '../ui'

type LockStatus = { enabled: boolean; locked: boolean; face: boolean; voice: boolean; idleMinutes: number; voiceOnly: boolean }

function Tile({ icon, title, value, ok, children }: { icon: React.ReactNode; title: string; value: string; ok: boolean | null; children?: React.ReactNode }) {
  return (
    <div className={`se-tile ${ok === null ? '' : ok ? 'ok' : 'warn'}`}>
      <span className="se-icon">{icon}</span>
      <div>
        <small style={{ ...mono }}>{title}</small>
        <b style={{ ...raj }}>{value}</b>
        {children}
      </div>
    </div>
  )
}

/**
 * Where MERV stands: the lock and how it opens, the encrypted vault, remote
 * sessions, and the audit log of everything done to other computers.
 */
export default function SecurityApp() {
  const lock = useLoad(() => get<LockStatus>('/lock'), [])
  const vault = useLoad(() => os.vault(), [])
  const netState = useLoad(() => net.state(), [])
  const audit = useLoad(() => net.audit(60), [])
  const l = lock.data
  const keys = vault.data?.keys.filter((k) => k.saved).length ?? 0
  const sessions = netState.data?.sessions.filter((s) => s.status === 'open' || !s.endedAt) ?? []
  const problems = [...(netState.data?.problems ?? []), ...(netState.data?.security?.problem ? [netState.data.security.problem] : [])]
  const reload = () => (lock.reload(), vault.reload(), netState.reload(), audit.reload())
  const score = [l?.enabled, l?.face || l?.voice, keys >= 0, problems.length === 0].filter(Boolean).length

  return (
    <div className="ap-col pad">
      <Bar>
        {score >= 4 ? <ShieldCheck size={16} style={{ color: '#22c55e' }} /> : <ShieldAlert size={16} style={{ color: '#f59e0b' }} />}
        <span style={{ ...raj, fontWeight: 600 }}>{score >= 4 ? 'All protections on' : 'Some protections are off'}</span>
        <span style={{ flex: 1 }} />
        <Btn small tone="green" onClick={() => window.dispatchEvent(new Event('merv:lock-now'))} disabled={!l?.enabled}>
          <Lock size={12} /> LOCK NOW
        </Btn>
        <Btn small tone="ghost" onClick={() => window.dispatchEvent(new Event('merv:lock-settings'))}>
          <KeyRound size={12} /> LOCK SETTINGS
        </Btn>
        <Btn small tone="ghost" onClick={reload} title="Refresh">
          <RefreshCw size={13} />
        </Btn>
      </Bar>
      <Err text={lock.error} />
      <div className="se-grid">
        <Tile icon={<Lock size={18} />} title="SCREEN LOCK" value={l ? (l.enabled ? `On · locks after ${l.idleMinutes} min idle` : 'Off') : '—'} ok={l ? l.enabled : null} />
        <Tile icon={<ScanFace size={18} />} title="FACE UNLOCK" value={l ? (l.face ? 'Enrolled' : 'Not set up') : '—'} ok={l ? l.face : null} />
        <Tile icon={<Mic size={18} />} title="VOICE" value={l ? (l.voice ? (l.voiceOnly ? 'Answers only your voice' : 'Voice enrolled') : 'Not set up') : '—'} ok={l ? l.voice : null} />
        <Tile icon={<KeyRound size={18} />} title="VAULT" value={`AES-256-GCM · ${keys} key${keys === 1 ? '' : 's'}`} ok={true}>
          <button className="se-link" onClick={() => launch('vault')} style={{ ...mono }}>OPEN VAULT</button>
        </Tile>
        <Tile icon={<Network size={18} />} title="REMOTE SESSIONS" value={netState.data ? `${sessions.length} open` : 'Network off'} ok={netState.data ? true : null}>
          <button className="se-link" onClick={() => launch('network')} style={{ ...mono }}>OPEN NETWORK</button>
        </Tile>
        <Tile icon={<Shield size={18} />} title="CORE SETUP" value={problems.length ? `${problems.length} to fix` : netState.data ? 'No problems found' : '—'} ok={netState.data ? problems.length === 0 : null} />
      </div>
      {problems.length > 0 && (
        <div className="se-problems">
          {problems.map((p) => (
            <p key={p} style={{ ...raj }}>⚠ {p}</p>
          ))}
        </div>
      )}
      <div className="ap-label" style={{ ...mono }}>AUDIT LOG</div>
      <div className="se-audit">
        {audit.error && <small style={{ ...mono, opacity: 0.5 }}>The audit log is on MERV Core: {audit.error}</small>}
        {(audit.data?.events ?? []).map((e, i) => (
          <div key={i} className="se-ev">
            <span style={{ ...mono }}>{new Date(e.at).toLocaleString()}</span>
            <b style={{ ...mono }}>{e.event}</b>
            <span style={{ ...raj }}>{[e.device, e.protocol, typeof e.by === 'string' ? e.by : null].filter(Boolean).join(' · ')}</span>
          </div>
        ))}
        {audit.data && audit.data.events.length === 0 && <small style={{ ...mono, opacity: 0.5 }}>NOTHING YET</small>}
      </div>
    </div>
  )
}
