import { useState } from 'react'
import { Laptop, Lock, Moon, Power, RotateCw, XCircle } from 'lucide-react'
import { mono, orb, raj } from '../../theme'
import { os } from '../api'
import { Btn, Empty, Err, Spin, useLoad } from '../ui'
import { notify } from '../../data'

type Action = 'lock' | 'sleep' | 'restart' | 'shutdown' | 'cancel'
const ACTIONS: { id: Action; label: string; icon: typeof Lock; tone: 'cyan' | 'purple' | 'amber' | 'red' | 'ghost'; ask?: string }[] = [
  { id: 'lock', label: 'LOCK', icon: Lock, tone: 'cyan' },
  { id: 'sleep', label: 'SLEEP', icon: Moon, tone: 'purple', ask: 'Put {d} to sleep?' },
  { id: 'restart', label: 'RESTART', icon: RotateCw, tone: 'amber', ask: 'Restart {d}? Unsaved work there may be lost. Windows waits one minute first.' },
  { id: 'shutdown', label: 'SHUT DOWN', icon: Power, tone: 'red', ask: 'Shut down {d}? Unsaved work there may be lost. Windows waits one minute first.' },
]

/**
 * Lock, sleep, restart or shut down the computers running the MERV desktop
 * app with "Let MERV open and close apps here" on. Every action but lock
 * asks first.
 */
export default function PowerApp() {
  const list = useLoad(() => os.devices())
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [said, setSaid] = useState<Record<string, string>>({})

  async function act(device: string, a: (typeof ACTIONS)[number] | { id: 'cancel'; label: string; ask?: string }) {
    if (a.ask && !confirm(a.ask.replace('{d}', device))) return
    setBusy(`${device}:${a.id}`)
    setError(null)
    try {
      const r = await os.device('power', { action: a.id }, device)
      if (r.error) throw new Error(r.error)
      setSaid((s) => ({ ...s, [device]: r.text ?? 'Done.' }))
      notify({ type: 'success', title: device, message: r.text ?? 'Done.' })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (list.loading && !list.data) return <Spin label="FINDING YOUR COMPUTERS" />
  const devices = list.data?.devices ?? []
  return (
    <div className="ap-col pad pw">
      <Err text={error ?? list.error} />
      {devices.length === 0 ? (
        <Empty
          icon={<Laptop size={22} />}
          title="No computers to control"
          sub='Open the MERV desktop app on a computer and turn on "Let MERV open and close apps here". It shows up here.'
        >
          <Btn small tone="ghost" onClick={() => list.reload()}>
            LOOK AGAIN
          </Btn>
        </Empty>
      ) : (
        devices.map((d) => (
          <div key={d.name} className="pw-dev">
            <div className="pw-head">
              <Laptop size={18} />
              <b style={{ ...orb }}>{d.name}</b>
              <span style={{ ...mono }}>{d.platform.toUpperCase()}</span>
              <i className="ap-live" />
            </div>
            <div className="pw-actions">
              {ACTIONS.map((a) => (
                <Btn key={a.id} tone={a.tone} disabled={!!busy} onClick={() => void act(d.name, a)}>
                  {busy === `${d.name}:${a.id}` ? <span className="ap-rot">◌</span> : <a.icon size={15} />} {a.label}
                </Btn>
              ))}
              {d.platform === 'win32' && (
                <Btn tone="ghost" disabled={!!busy} onClick={() => void act(d.name, { id: 'cancel', label: 'CANCEL' })} title="Cancel a pending restart or shutdown">
                  <XCircle size={15} /> CANCEL
                </Btn>
              )}
            </div>
            {said[d.name] && (
              <small style={{ ...raj }} className="ap-note">
                {said[d.name]}
              </small>
            )}
          </div>
        ))
      )}
      <p className="ap-note" style={{ ...raj }}>
        Servers enrolled in MERV Core are restarted from Terminal or by asking MERV, which asks you to confirm.
      </p>
    </div>
  )
}
