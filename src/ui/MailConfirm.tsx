import { useEffect, useRef, useState } from 'react'
import { Send, X } from 'lucide-react'
import { watchMailConfirm, type MailToConfirm } from '../lib/bridge'
import { Btn } from './nexus/os/ui'
import { mono, raj } from './nexus/theme'
import './nexus/os/os.css'

const WAIT_MS = 120_000

/**
 * The only way a mail leaves: MERV's mail_send (bridge/mail.mjs) asks this
 * screen, and the whole mail stays up here until SEND or CANCEL is pressed.
 * Nothing on it is logged, and after two minutes it cancels itself.
 */
export function MailConfirm() {
  const [mail, setMail] = useState<MailToConfirm | null>(null)
  const settle = useRef<((send: boolean) => void) | null>(null)

  useEffect(() => {
    watchMailConfirm(
      (m) =>
        new Promise<boolean>((resolve) => {
          settle.current?.(false) // one at a time: an older one is cancelled
          const timer = setTimeout(() => done(false), WAIT_MS)
          function done(send: boolean) {
            clearTimeout(timer)
            if (settle.current === done) settle.current = null
            setMail(null)
            resolve(send)
          }
          settle.current = done
          setMail(m)
        }),
    )
    return () => {
      watchMailConfirm(null)
      settle.current?.(false)
    }
  }, [])

  if (!mail) return null
  const answer = (send: boolean) => settle.current?.(send)
  const row = (label: string, value: string) =>
    value ? (
      <div style={{ display: 'flex', gap: 10, fontSize: 13 }}>
        <span style={{ ...mono, opacity: 0.55, width: 64, flex: 'none' }}>{label}</span>
        <span style={{ ...raj, wordBreak: 'break-word' }}>{value}</span>
      </div>
    ) : null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Send this mail?"
      style={{ position: 'fixed', inset: 0, zIndex: 9000, display: 'grid', placeItems: 'center', background: 'rgba(2,6,14,0.72)', backdropFilter: 'blur(3px)' }}
    >
      <div className="nx-card" style={{ width: 'min(560px, 92vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column', gap: 10, padding: 18 }}>
        <b style={{ ...mono, letterSpacing: 2, fontSize: 12, opacity: 0.8 }}>SEND THIS MAIL?</b>
        {row('TO', mail.to.join(', '))}
        {row('CC', mail.cc.join(', '))}
        {row('SUBJECT', mail.subject)}
        <pre style={{ ...raj, whiteSpace: 'pre-wrap', margin: 0, padding: 10, overflow: 'auto', flex: 1, minHeight: 80, background: 'rgba(255,255,255,0.04)', borderRadius: 6, fontSize: 14 }}>{mail.body}</pre>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Btn tone="ghost" onClick={() => answer(false)}>
            <X size={14} /> CANCEL
          </Btn>
          <Btn tone="green" onClick={() => answer(true)}>
            <Send size={14} /> SEND
          </Btn>
        </div>
      </div>
    </div>
  )
}
