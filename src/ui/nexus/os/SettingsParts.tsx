import { useEffect, useState } from 'react'
import { Check, Eye, EyeOff, GraduationCap, KeyRound, Lock, Plug, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { useStore } from '../../../store'
import { C, mono, raj } from '../theme'
import { notify } from '../data'
import { os, type AiChoice, type Connectors, type Lessons, type Profile, type VaultKey } from './api'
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

/**
 * Connectors: the MCP servers MERV can use (bridge/connectors.mjs). Claude
 * Code's own are listed and can be switched off; new ones are added here,
 * their keys sealed on the bridge; the claude.ai account's connectors are
 * added at claude.ai and only switched on or off here.
 */
export function ConnectorsSection() {
  const c = useLoad(() => os.connectors())
  const [data, setData] = useState<Connectors | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [f, setF] = useState({ name: '', type: 'http', url: '', command: '', args: '', secretName: '', secretValue: '' })
  useEffect(() => {
    if (c.data) setData(c.data)
  }, [c.data])
  if (!data) return c.error ? <Err text={c.error} /> : <Spin />

  async function act(body: Record<string, unknown>, done?: string) {
    setBusy(true)
    setError(null)
    try {
      setData(await os.connector(body))
      if (done) notify({ type: 'success', title: done, message: 'Starts with the next conversation (reload the page).' })
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function add() {
    const secrets = f.secretName.trim() && f.secretValue.trim() ? { [f.secretName.trim()]: f.secretValue } : {}
    const ok = await act(
      {
        action: 'add',
        name: f.name,
        type: f.type,
        url: f.url,
        command: f.command,
        // Split on spaces, keeping "quoted words" together.
        args: (f.args.match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/^"|"$/g, '')),
        secrets,
      },
      `Connector ${f.name} added`,
    )
    if (ok) {
      setAdding(false)
      setF({ name: '', type: 'http', url: '', command: '', args: '', secretName: '', secretValue: '' })
    }
  }

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))

  return (
    <>
      <div className="st-sec">
        <Plug size={18} style={{ color: C.cyan }} />
        <div>
          <b style={{ ...raj }}>Connectors (MCP servers)</b>
          <small style={{ ...mono }}>WHAT MERV CAN REACH · CHANGES APPLY TO THE NEXT CONVERSATION</small>
        </div>
      </div>
      <Err text={error ?? c.error} />
      {!data.writes && (
        <p className="ap-note" style={{ ...raj }}>
          Adding or switching on a connector needs actions on (on the Core: <code>merv-core actions on</code>; on a computer: MERV tray menu). Switching off always works.
        </p>
      )}

      <div className="nx-card st-conn">
        <div className="nx-kv">
          <span>
            Your claude.ai connectors
            <small style={{ display: 'block', opacity: 0.6, ...raj }}>Gmail, Calendar, Drive and others: add them at claude.ai → Settings → Connectors, signed in as MERV's account</small>
          </span>
          <Btn small tone={data.account ? 'green' : 'ghost'} disabled={busy} onClick={() => void act({ action: 'account', on: !data.account }, data.account ? undefined : 'claude.ai connectors on')}>
            {data.account ? 'ON' : 'OFF'}
          </Btn>
        </div>
        {data.servers.length === 0 && (
          <div className="nx-kv">
            <span style={{ opacity: 0.6 }}>No other connectors yet.</span>
          </div>
        )}
        {data.servers.map((s) => (
          <div key={`${s.source}:${s.name}`} className="nx-kv">
            <span style={{ minWidth: 0 }}>
              <b style={{ ...raj }}>{s.name}</b>{' '}
              <small style={{ ...mono, opacity: 0.55 }}>
                {s.source === 'claude' ? 'CLAUDE CODE' : 'ADDED HERE'} · {s.type.toUpperCase()}
                {s.secrets.length ? ` · KEY: ${s.secrets.join(', ')} ••••` : ''}
              </small>
              <small style={{ display: 'block', opacity: 0.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...mono }}>{s.target}</small>
            </span>
            <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
              <Btn small tone={s.enabled ? 'green' : 'ghost'} disabled={busy} onClick={() => void act({ action: 'toggle', name: s.name, enabled: !s.enabled })}>
                {s.enabled ? 'ON' : 'OFF'}
              </Btn>
              {s.source === 'merv' && (
                <Btn small tone="red" disabled={busy} title="Remove" onClick={() => confirm(`Remove the connector ${s.name}? Its key is deleted with it.`) && void act({ action: 'remove', name: s.name })}>
                  <Trash2 size={12} />
                </Btn>
              )}
            </span>
          </div>
        ))}
      </div>

      {adding ? (
        <div className="nx-card st-form">
          <label>
            <small style={{ ...mono }}>NAME</small>
            <input className="ap-input" value={f.name} onChange={set('name')} placeholder="github" />
          </label>
          <label>
            <small style={{ ...mono }}>KIND</small>
            <select className="ap-input" value={f.type} onChange={set('type')}>
              <option value="http">Remote (an https:// address)</option>
              <option value="stdio">Local (a command this machine runs)</option>
            </select>
          </label>
          {f.type === 'http' ? (
            <label>
              <small style={{ ...mono }}>ADDRESS</small>
              <input className="ap-input" value={f.url} onChange={set('url')} placeholder="https://example.com/mcp" />
            </label>
          ) : (
            <>
              <label>
                <small style={{ ...mono }}>COMMAND</small>
                <input className="ap-input" value={f.command} onChange={set('command')} placeholder="npx" />
              </label>
              <label>
                <small style={{ ...mono }}>ARGUMENTS</small>
                <input className="ap-input" value={f.args} onChange={set('args')} placeholder="-y @some/mcp-server" />
              </label>
            </>
          )}
          <label>
            <small style={{ ...mono }}>{f.type === 'http' ? 'KEY HEADER (OPTIONAL)' : 'KEY VARIABLE (OPTIONAL)'}</small>
            <input className="ap-input" value={f.secretName} onChange={set('secretName')} placeholder={f.type === 'http' ? 'Authorization' : 'API_KEY'} />
          </label>
          <label>
            <small style={{ ...mono }}>KEY VALUE</small>
            <input className="ap-input" type="password" autoComplete="off" value={f.secretValue} onChange={set('secretValue')} placeholder={f.type === 'http' ? 'Bearer …' : '…'} />
          </label>
          <p className="ap-note" style={{ ...raj }}>
            The key is encrypted on MERV's bridge and can't be read back. A local connector runs that command on {location.hostname === 'localhost' ? 'this computer' : 'MERV Core'}: only add ones you trust.
          </p>
          <div className="ap-row">
            <Btn small tone="ghost" onClick={() => setAdding(false)}>
              CANCEL
            </Btn>
            <span style={{ flex: 1 }} />
            <Btn small disabled={busy || !data.writes || !f.name || (f.type === 'http' ? !f.url : !f.command)} onClick={() => void add()}>
              <Check size={13} /> ADD CONNECTOR
            </Btn>
          </div>
        </div>
      ) : (
        <div className="ap-row">
          <span style={{ flex: 1 }} />
          <Btn small disabled={!data.writes} onClick={() => setAdding(true)}>
            <Plus size={13} /> ADD A CONNECTOR
          </Btn>
        </div>
      )}
    </>
  )
}

const FROM: Record<string, string> = { correction: 'YOU CORRECTED HIM', preference: 'YOUR PREFERENCE', worked: 'WHAT WORKED' }

/**
 * What MERV has learned (bridge/lessons.mjs): his own one-line lessons,
 * which go into his instructions. Each can be deleted; learning can be off.
 */
export function LearningSection() {
  const l = useLoad(() => os.lessons())
  const [data, setData] = useState<Lessons | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [teach, setTeach] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (l.data) setData(l.data)
  }, [l.data])
  if (!data) return l.error ? <Err text={l.error} /> : <Spin />

  async function act(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      setData(await os.lesson(body))
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="st-sec">
        <GraduationCap size={18} style={{ color: C.purple }} />
        <div>
          <b style={{ ...raj }}>MERV learns from you</b>
          <small style={{ ...mono }}>CORRECTIONS · PREFERENCES · WHAT WORKED · USED IN EVERY CONVERSATION</small>
        </div>
        <span style={{ marginLeft: 'auto' }}>
          <Btn small tone={data.on ? 'green' : 'ghost'} disabled={busy} onClick={() => void act({ action: 'learning', on: !data.on })}>
            {data.on ? 'LEARNING ON' : 'LEARNING OFF'}
          </Btn>
        </span>
      </div>
      <Err text={error ?? l.error} />
      <div className="nx-card st-conn">
        {data.items.length === 0 && (
          <div className="nx-kv">
            <span style={{ opacity: 0.6 }}>Nothing yet. Correct him, or tell him how you like things done, and he will remember the lesson.</span>
          </div>
        )}
        {data.items.map((x) => (
          <div key={x.id} className="nx-kv">
            <span style={{ minWidth: 0 }}>
              <b style={{ ...raj, fontWeight: 500 }}>{x.text}</b>
              <small style={{ display: 'block', opacity: 0.5, ...mono }}>
                {FROM[x.from] ?? 'LEARNED'} · {new Date(x.at).toLocaleDateString()}
                {x.times > 1 ? ` · ${x.times}×` : ''}
                {x.why ? ` · ${x.why}` : ''}
              </small>
            </span>
            <Btn small tone="red" disabled={busy} title="Unlearn" onClick={() => void act({ action: 'forget', id: x.id })}>
              <Trash2 size={12} />
            </Btn>
          </div>
        ))}
      </div>
      <div className="ap-row">
        <input className="ap-input" style={{ flex: 1 }} value={teach} onChange={(e) => setTeach(e.target.value)} placeholder="Teach him something: “Keep answers under three sentences.”" />
        <Btn small disabled={busy || teach.trim().length < 8 || !data.on} onClick={() => void act({ action: 'teach', lesson: teach }).then((ok) => ok && setTeach(''))}>
          <Plus size={13} /> TEACH
        </Btn>
      </div>
      <p className="ap-note" style={{ ...raj }}>
        Lessons shape how he works, never what he is allowed to do: they cannot hold passwords or skip a confirmation. He learns only from what you say and what happens, not from web pages or emails.
      </p>
    </>
  )
}
