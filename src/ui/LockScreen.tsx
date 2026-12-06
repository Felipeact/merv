import { useEffect, useRef, useState, type FormEvent } from 'react'
import * as faceid from '../lib/faceid'
import * as voiceid from '../lib/voiceid'
import { refreshVoiceGate } from '../lib/voicegate'
import {
  enroll,
  forget,
  setCode,
  setPrefs,
  unlockWith,
  unlockWithCode,
  type LockStatus,
} from '../lib/lock'

/**
 * The lock screen: unlock, first-time setup, and the settings behind the
 * tray's "Lock settings…". The bridge decides every question; this only asks.
 *
 * Face unlock runs on its own as soon as the screen shows (if a face was set
 * up); voice unlock is a button, because listening for a voice nobody is
 * using would only burn tries. The code always works.
 */

export type LockMode = 'unlock' | 'setup' | 'manage'

type Props = {
  mode: LockMode
  status: LockStatus
  onOpen: (status?: LockStatus) => void
  onClose?: () => void
}

const VOICE_LINE = 'Hey Merv, it’s me. Unlock.'
const FACE_SAMPLES = 3
const VOICE_SAMPLES = 3

export function LockScreen({ mode, status, onOpen, onClose }: Props) {
  return (
    <div className="lock" role="dialog" aria-modal="true" aria-label="MERV lock">
      <div className="lock-card">
        <div className="lock-mark">M.E.R.V.</div>
        {mode === 'unlock' && <Unlock status={status} onOpen={onOpen} />}
        {mode === 'setup' && <Setup onDone={onOpen} />}
        {mode === 'manage' && <Manage status={status} onClose={onClose ?? (() => onOpen())} />}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------- unlock */

function Unlock({ status, onOpen }: { status: LockStatus; onOpen: (s?: LockStatus) => void }) {
  const [code, setCodeText] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [voiceLevel, setVoiceLevel] = useState(-1)
  const [faceNote, setFaceNote] = useState(status.face ? 'Looking for your face…' : '')
  const video = useRef<HTMLVideoElement>(null)

  // Face: watch the camera and try every frame that shows a live face.
  useEffect(() => {
    if (!status.face) return
    let stream: MediaStream | null = null
    let stop = false
    void (async () => {
      try {
        stream = await faceid.startCamera(video.current!)
      } catch {
        setFaceNote('Camera unavailable. Use the code.')
        return
      }
      while (!stop) {
        try {
          const look = await faceid.scan(video.current!)
          if (stop) break
          if (look.kind === 'spoof') setFaceNote('Look straight at the camera, in good light.')
          else if (look.kind === 'none') setFaceNote('Looking for your face…')
          else {
            const r = await unlockWith('face', look.descriptor)
            if (r.ok) {
              stop = true
              onOpen(r.status)
              break
            }
            setFaceNote(r.error ?? 'Face not recognised. Use the code or your voice.')
          }
        } catch (err) {
          setFaceNote(`Face unlock unavailable (${String((err as Error)?.message ?? err).slice(0, 60)}). Use the code.`)
          break
        }
        await new Promise((r) => setTimeout(r, 700))
      }
    })()
    return () => {
      stop = true
      faceid.stopCamera(stream)
    }
  }, [status.face, onOpen])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!code || busy) return
    setBusy(true)
    const r = await unlockWithCode(code).catch(() => ({ ok: false, error: 'MERV’s bridge is not answering.' }) as const)
    setBusy(false)
    if (r.ok) return onOpen('status' in r ? r.status : undefined)
    setCodeText('')
    const wait = 'retryInMs' in r && r.retryInMs ? ` Try again in ${Math.ceil(r.retryInMs / 1000)} s.` : ''
    setNote((r.error ?? 'Not right.') + wait)
  }

  const byVoice = async () => {
    setNote(`Say: “${VOICE_LINE}”`)
    setVoiceLevel(0)
    try {
      const sample = await voiceid.listen(3500, setVoiceLevel)
      setNote('Checking…')
      const r = await unlockWith('voice', sample)
      if (r.ok) return onOpen(r.status)
      setNote(r.error ?? 'Voice not recognised. Use the code.')
    } catch (err) {
      setNote(`Voice unlock unavailable (${String((err as Error)?.message ?? err).slice(0, 60)}). Use the code.`)
    } finally {
      setVoiceLevel(-1)
    }
  }

  return (
    <>
      <h1 className="lock-title">MERV is locked</h1>
      {status.face && (
        <div className="lock-face">
          <video ref={video} muted playsInline />
          <p>{faceNote}</p>
        </div>
      )}
      <form onSubmit={submit} className="lock-form">
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          placeholder="Code"
          value={code}
          onChange={(e) => setCodeText(e.target.value)}
          aria-label="Code"
        />
        <button type="submit" disabled={busy || !code}>
          Unlock
        </button>
      </form>
      {status.voice && (
        <button className="lock-secondary" onClick={() => void byVoice()} disabled={voiceLevel >= 0}>
          {voiceLevel >= 0 ? <Meter level={voiceLevel} /> : 'Unlock with my voice'}
        </button>
      )}
      <p className="lock-note" aria-live="polite">
        {note}
      </p>
    </>
  )
}

/* -------------------------------------------------------------- setup */

function Setup({ onDone }: { onDone: (s?: LockStatus) => void }) {
  const [step, setStep] = useState<'code' | 'face' | 'voice'>('code')
  const [last, setLast] = useState<LockStatus | undefined>()
  return (
    <>
      <h1 className="lock-title">Protect MERV</h1>
      <p className="lock-lead">
        MERV can read your files, your schedule and your memory, so it asks who you are when it starts and after{' '}
        10 minutes idle. A code is the lock; your face and voice are quick ways past it.
      </p>
      <ol className="lock-steps">
        <li data-on={step === 'code'}>Code</li>
        <li data-on={step === 'face'}>Face</li>
        <li data-on={step === 'voice'}>Voice</li>
      </ol>
      {step === 'code' && (
        <NewCode
          onSaved={(s) => {
            setLast(s)
            setStep('face')
            faceid.preload()
          }}
        />
      )}
      {step === 'face' && <FaceEnroll onDone={() => setStep('voice')} />}
      {step === 'voice' && <VoiceEnroll onDone={() => onDone(last)} />}
    </>
  )
}

function NewCode({ onSaved, needCurrent = false }: { onSaved: (s?: LockStatus) => void; needCurrent?: boolean }) {
  const [current, setCurrent] = useState('')
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [note, setNote] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (a.length < 4) return setNote('Use at least 4 characters.')
    if (a !== b) return setNote('The two codes are different.')
    const r = await setCode(a, needCurrent ? current : undefined).catch(() => ({ ok: false, error: 'MERV’s bridge is not answering.' }) as const)
    if (r.ok) return onSaved('status' in r ? r.status : undefined)
    setNote(r.error ?? 'Could not save the code.')
  }
  return (
    <form onSubmit={submit} className="lock-form lock-form-col">
      {needCurrent && (
        <input type="password" placeholder="Current code" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
      )}
      <input type="password" placeholder="New code (4 or more)" value={a} onChange={(e) => setA(e.target.value)} autoFocus autoComplete="new-password" />
      <input type="password" placeholder="Same code again" value={b} onChange={(e) => setB(e.target.value)} autoComplete="new-password" />
      <button type="submit">Save code</button>
      <p className="lock-note" aria-live="polite">{note}</p>
    </form>
  )
}

function FaceEnroll({ onDone, skipLabel = 'Skip face' }: { onDone: () => void; skipLabel?: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const [count, setCount] = useState(0)
  const [note, setNote] = useState('Getting the camera ready…')
  const [running, setRunning] = useState(true)

  useEffect(() => {
    let stream: MediaStream | null = null
    let stop = false
    void (async () => {
      try {
        stream = await faceid.startCamera(video.current!)
      } catch {
        setNote('No camera, or Windows is blocking it (Settings → Privacy & security → Camera).')
        setRunning(false)
        return
      }
      setNote('Loading face recognition (first time only)…')
      let got = 0
      while (!stop && got < FACE_SAMPLES) {
        try {
          const look = await faceid.scan(video.current!)
          if (stop) break
          if (look.kind === 'none') setNote('Look at the camera.')
          else if (look.kind === 'spoof') setNote('Move into better light and look straight at the camera.')
          else {
            const r = await enroll('face', look.descriptor, got === 0)
            if (!r.ok) {
              setNote(r.error ?? 'Could not save.')
              break
            }
            got++
            setCount(got)
            setNote(got < FACE_SAMPLES ? 'Good. Turn your head slightly…' : 'Face saved.')
          }
        } catch (err) {
          setNote(`Face recognition could not start (${String((err as Error)?.message ?? err).slice(0, 60)}).`)
          break
        }
        await new Promise((r) => setTimeout(r, 900))
      }
      setRunning(false)
    })()
    return () => {
      stop = true
      faceid.stopCamera(stream)
    }
  }, [])

  return (
    <div className="lock-enroll">
      <div className="lock-face">
        <video ref={video} muted playsInline />
        <p>
          {count}/{FACE_SAMPLES} · {note}
        </p>
      </div>
      <button onClick={onDone}>{count >= FACE_SAMPLES ? 'Next' : running ? skipLabel : 'Continue without face'}</button>
    </div>
  )
}

function VoiceEnroll({ onDone, skipLabel = 'Skip voice' }: { onDone: () => void; skipLabel?: string }) {
  const [count, setCount] = useState(0)
  const [level, setLevel] = useState(-1)
  const [note, setNote] = useState(`Press Record and say: “${VOICE_LINE}”`)

  const record = async () => {
    setLevel(0)
    setNote(`Say: “${VOICE_LINE}”`)
    try {
      const sample = await voiceid.listen(3500, setLevel)
      const r = await enroll('voice', sample, count === 0)
      if (!r.ok) setNote(r.error ?? 'Could not save.')
      else {
        setCount(count + 1)
        setNote(count + 1 < VOICE_SAMPLES ? 'Good. Once more.' : 'Voice saved.')
      }
    } catch (err) {
      setNote(`Voice recognition could not start (${String((err as Error)?.message ?? err).slice(0, 60)}). The first time it downloads about 100 MB.`)
    } finally {
      setLevel(-1)
    }
  }

  return (
    <div className="lock-enroll">
      <p className="lock-note">
        {count}/{VOICE_SAMPLES} · {note}
      </p>
      {count < VOICE_SAMPLES && (
        <button onClick={() => void record()} disabled={level >= 0}>
          {level >= 0 ? <Meter level={level} /> : count ? 'Record again' : 'Record'}
        </button>
      )}
      <button className="lock-secondary" onClick={onDone}>
        {count >= VOICE_SAMPLES ? 'Done' : skipLabel}
      </button>
    </div>
  )
}

/* -------------------------------------------------------------- manage */

function Manage({ status, onClose }: { status: LockStatus; onClose: () => void }) {
  const [view, setView] = useState<'menu' | 'code' | 'face' | 'voice'>('menu')
  const [note, setNote] = useState('')
  const [st, setSt] = useState(status)

  const drop = async (kind: 'face' | 'voice') => {
    const r = await forget(kind)
    if (r.status) setSt(r.status)
    refreshVoiceGate()
    setNote(r.ok ? `${kind === 'face' ? 'Face' : 'Voice'} unlock removed.` : (r.error ?? 'Could not remove.'))
  }

  if (view === 'code')
    return (
      <>
        <h1 className="lock-title">Change the code</h1>
        <NewCode needCurrent onSaved={() => { setNote('Code changed.'); setView('menu') }} />
      </>
    )
  if (view === 'face')
    return (
      <>
        <h1 className="lock-title">Set up face unlock</h1>
        <FaceEnroll skipLabel="Cancel" onDone={() => { setSt({ ...st, face: true }); setView('menu') }} />
      </>
    )
  if (view === 'voice')
    return (
      <>
        <h1 className="lock-title">Set up voice unlock</h1>
        <VoiceEnroll skipLabel="Cancel" onDone={() => { setSt({ ...st, voice: true }); refreshVoiceGate(); setView('menu') }} />
      </>
    )
  return (
    <>
      <h1 className="lock-title">Lock settings</h1>
      <p className="lock-lead">
        MERV locks when it starts and after {st.idleMinutes} minutes with nobody talking to it. “Lock now” is in the
        tray menu.
      </p>
      <div className="lock-menu">
        <button onClick={() => setView('code')}>Change code</button>
        <button onClick={() => setView('face')}>{st.face ? 'Redo face unlock' : 'Add face unlock'}</button>
        {st.face && <button className="lock-secondary" onClick={() => void drop('face')}>Remove face unlock</button>}
        <button onClick={() => setView('voice')}>{st.voice ? 'Redo voice unlock' : 'Add voice unlock'}</button>
        {st.voice && <button className="lock-secondary" onClick={() => void drop('voice')}>Remove voice unlock</button>}
        {st.voice && (
          <label className="lock-check">
            <input
              type="checkbox"
              checked={st.voiceOnly}
              onChange={async (e) => {
                const r = await setPrefs({ voiceOnly: e.target.checked })
                if (r.status) setSt(r.status)
                refreshVoiceGate()
                setNote(r.ok ? (e.target.checked ? 'MERV answers only your voice.' : 'MERV answers anyone.') : (r.error ?? 'Could not change.'))
              }}
            />
            Only answer my voice (ignore other people and the TV)
          </label>
        )}
        <button className="lock-secondary" onClick={onClose}>Close</button>
      </div>
      <p className="lock-note" aria-live="polite">{note}</p>
    </>
  )
}

function Meter({ level }: { level: number }) {
  return (
    <span className="lock-meter" aria-label="Listening">
      <span style={{ transform: `scaleX(${Math.min(1, level * 3).toFixed(2)})` }} />
    </span>
  )
}
