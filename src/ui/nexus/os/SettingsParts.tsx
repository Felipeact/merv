import { useEffect, useState } from 'react'
import { Check, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react'
import { useStore } from '../../../store'
import { C, mono, raj } from '../theme'
import { notify } from '../data'
import { os, type AiChoice, type Profile, type VaultKey } from './api'
import { launch } from './registry'
import { Btn, Err, Spin, useLoad } from './ui'

/** Settings' sections that talk to the bridge's /os endpoints. */

export function ProfileSection() {
  const p = useLoad(() => os.profile())
  const [f, setF] = useState<Profile | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (p.data) setF(p.data)
  }, [p.data])
  if (!f) return p.error ? <Err text={p.error} /> : <Spin />
  const field = (k: keyof Profile, label: string, ph: string) => (
    <label className="st-field">
      <span style={{ ...mono }}>{label}</span>
      <input className="ap-input" value={f[k]} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={{ ...raj }} />
    </label>
  )
  async function save() {
    if (!f) return
    setBusy(true)
    setError(null)
    try {
      setF(await os.saveProfile(f))
      notify({ type: 'success', title: 'Profile saved', message: `${f.assistantName || 'MERV'} will use it from the next conversation.` })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {field('username', 'USERNAME', 'e.g. felipe')}
      {field('fullName', 'FULL NAME', 'What MERV calls you in full')}
      {field('assistantName', 'ASSISTANT NAME', 'MERV')}
      {field('city', 'HOME CITY', 'For weather and local answers')}
      <Err text={error} />
      <Btn onClick={() => void save()} disabled={busy}>
        <Check size={14} /> SAVE PROFILE
      </Btn>
      <p className="ap-note" style={{ ...raj }}>
        Kept on your MERV Core, readable only by it. MERV uses your name and the assistant's name when it speaks.
      </p>
    </>
  )
}

const MODEL_ABOUT: Record<string, string> = {
  opus: 'Deepest reasoning. Slower to answer.',
  sonnet: 'Fast and capable. A good everyday choice.',
  haiku: 'Fastest replies, lighter reasoning.',
}

export function AiSection() {
  const d = useStore((s) => s.dash)
  const ai = useLoad(() => os.ai())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ms = d?.activity.answerMs ?? []
  const avg = ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null
  // Under 4s feels instant in a conversation; over 15s feels stuck.
  const speed = avg == null ? 0 : Math.max(0.05, Math.min(1, 1 - (avg - 4000) / 11000))
  const tone = avg == null ? 'rgba(220,235,255,0.45)' : speed > 0.66 ? C.green : speed > 0.33 ? C.amber : C.red

  async function set(c: { model?: string | null; effort?: string | null }) {
    setBusy(true)
    setError(null)
    try {
      ai.setData(await os.setAi(c))
      notify({ type: 'success', title: 'AI model', message: 'Applies to the next conversation. Reload MERV to switch now.' })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const a: AiChoice | null = ai.data
  const known = a && a.models.includes(a.model)
  return (
    <>
      <label className="st-field">
        <span style={{ ...mono }}>MODEL</span>
        <select className="ap-input" disabled={!a || busy} value={known ? a!.model : ''} onChange={(e) => void set({ model: e.target.value || null })} style={{ ...raj }}>
          <option value="">Default ({a?.defaults.model ?? '…'})</option>
          {a?.models.map((m) => (
            <option key={m} value={m}>
              {m[0].toUpperCase() + m.slice(1)} — {MODEL_ABOUT[m] ?? ''}
            </option>
          ))}
        </select>
      </label>
      <label className="st-field">
        <span style={{ ...mono }}>THINKING EFFORT</span>
        <div className="st-seg">
          {a?.efforts.map((e) => (
            <button key={e} className={a.effort === e ? 'on' : ''} disabled={busy} onClick={() => void set({ effort: e })} style={{ ...mono }}>
              {e.toUpperCase()}
            </button>
          ))}
        </div>
      </label>
      <Err text={error ?? ai.error} />
      <div className="st-perf">
        <div className="st-perf-head">
          <span style={{ ...mono }}>PERFORMANCE</span>
          <b style={{ ...mono, color: tone }}>{avg == null ? 'NO ANSWERS YET' : `${(avg / 1000).toFixed(1)}s AVERAGE ANSWER`}</b>
        </div>
        <div className="st-perf-bar">
          <i style={{ width: `${speed * 100}%`, background: tone, boxShadow: `0 0 10px ${tone}` }} />
        </div>
        <div className="st-perf-spark">
          {ms.map((v, i) => (
            <i key={i} style={{ height: `${Math.min(100, (v / Math.max(...ms)) * 100)}%` }} title={`${(v / 1000).toFixed(1)}s`} />
          ))}
        </div>
        <small style={{ ...raj }}>
          Running: {d?.activity.model || d?.config.model || '—'} · effort {d?.config.effort ?? '—'} · core {d?.activity.brain ?? '—'}
        </small>
      </div>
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
  )
}

/** The keys MERV holds, as saved/not saved, with one tap through to the Vault. */
export function KeysSection({ onOpen }: { onOpen: () => void }) {
  const v = useLoad(() => os.vault())
  const [peek, setPeek] = useState(false)
  if (v.loading && !v.data) return <Spin />
  const keys: VaultKey[] = v.data?.keys ?? []
  const saved = keys.filter((k) => k.saved || k.fromEnv).length
  return (
    <>
      <div className="st-sec">
        <ShieldCheck size={18} style={{ color: C.green }} />
        <div>
          <b style={{ ...raj }}>Encrypted at rest · AES-256-GCM</b>
          <small style={{ ...mono }}>KEY FILE MODE 600 · VALUES NEVER LEAVE THE BRIDGE</small>
        </div>
        <Lock size={14} style={{ color: C.green, marginLeft: 'auto' }} />
      </div>
      <Err text={v.error} />
      <div className="nx-card">
        {keys.map((k) => (
          <div key={k.name} className="nx-kv">
            <span>{k.label}</span>
            <b style={{ color: k.saved || k.fromEnv ? C.green : 'rgba(255,255,255,0.35)', ...mono }}>
              {k.saved ? (peek ? `SAVED ${k.at ? new Date(k.at).toLocaleDateString() : ''}` : '••••••••') : k.fromEnv ? 'FROM ENVIRONMENT' : 'NOT SET'}
            </b>
          </div>
        ))}
      </div>
      <div className="ap-row">
        <Btn small tone="ghost" onClick={() => setPeek((p) => !p)}>
          {peek ? <EyeOff size={13} /> : <Eye size={13} />} {peek ? 'HIDE DETAILS' : 'SHOW DETAILS'}
        </Btn>
        <span style={{ flex: 1 }} />
        <Btn
          small
          tone="purple"
          onClick={() => {
            onOpen()
            launch('vault')
          }}
        >
          <KeyRound size={13} /> EDIT IN VAULT
        </Btn>
      </div>
      <p className="ap-note" style={{ ...raj }}>
        {saved} of {keys.length} set. A saved key can be replaced or removed, never read back: not here, not in the Vault, not by MERV.
      </p>
    </>
  )
}
