import { useState } from 'react'
import { Check, Eye, EyeOff, KeyRound, Lock, ShieldCheck, Trash2 } from 'lucide-react'
import { mono, raj } from '../../theme'
import { os, type VaultKey } from '../api'
import { Btn, Err, Spin, useLoad } from '../ui'
import { notify } from '../../data'

function KeyRow({ k, onSaved }: { k: VaultKey; onSaved: (keys: VaultKey[]) => void }) {
  const [value, setValue] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(v: string | null) {
    setBusy(true)
    setError(null)
    try {
      onSaved((await os.setKey(k.name, v)).keys)
      setValue('')
      notify({ type: 'success', title: 'Vault', message: v === null ? `${k.label} removed` : `${k.label} saved, encrypted` })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="va-row">
      <div className="va-name">
        <KeyRound size={14} style={{ color: k.saved || k.fromEnv ? '#22c55e' : 'rgba(255,255,255,0.3)' }} />
        <span>
          <b style={{ ...raj }}>{k.label}</b>
          <small style={{ ...mono }}>
            {k.name} · {k.saved ? `SAVED ${k.at ? new Date(k.at).toLocaleDateString() : ''}` : k.fromEnv ? 'SET ON THE SERVICE' : 'NOT SET'}
          </small>
        </span>
      </div>
      {!k.fromEnv && (
        <form
          className="va-input"
          onSubmit={(e) => {
            e.preventDefault()
            if (value.trim()) void save(value.trim())
          }}
        >
          <input
            type={show ? 'text' : 'password'}
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder={k.saved ? '•••••••• (type to replace)' : 'Paste here'}
            onChange={(e) => setValue(e.target.value)}
            style={{ ...mono }}
          />
          {/* Shows what you are typing, never a saved key: the bridge never sends one back. */}
          <button type="button" onClick={() => setShow((x) => !x)} aria-label={show ? 'Hide what I typed' : 'Show what I typed'}>
            {show ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
          <Btn small tone="green" type="submit" disabled={busy || !value.trim()} title="Save">
            <Check size={12} />
          </Btn>
          {k.saved && (
            <Btn small tone="red" onClick={() => confirm(`Remove the ${k.label}?`) && void save(null)} disabled={busy} title="Remove">
              <Trash2 size={12} />
            </Btn>
          )}
        </form>
      )}
      <Err text={error} />
    </div>
  )
}

/**
 * API keys and the backup address, sealed with AES-256-GCM on the bridge
 * under MERV's own key. Write-only: a saved key is never sent back here, so
 * nothing on this screen (or in its memory) can leak one.
 */
export default function VaultApp() {
  const v = useLoad(() => os.vault(), [])
  if (v.loading && !v.data) return <Spin label="OPENING THE VAULT" />
  const keys = v.data?.keys ?? []
  const n = keys.filter((k) => k.saved || k.fromEnv).length
  return (
    <div className="ap-col pad">
      <div className="va-head">
        <ShieldCheck size={26} style={{ color: '#6366f1' }} />
        <div>
          <b style={{ ...raj }}>Encrypted on the bridge · AES-256-GCM</b>
          <small style={{ ...mono }}>
            {n} OF {keys.length} SET · SAVED KEYS ARE NEVER SHOWN AGAIN, ONLY REPLACED OR REMOVED
          </small>
        </div>
        <Lock size={16} style={{ color: '#22c55e', marginLeft: 'auto' }} />
      </div>
      <Err text={v.error} />
      <div className="va-list">
        {keys.map((k) => (
          <KeyRow key={k.name} k={k} onSaved={(keys) => v.setData({ keys })} />
        ))}
      </div>
    </div>
  )
}
