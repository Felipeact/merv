import { create } from 'zustand'
import { notify } from '../data'

/**
 * ChronOS's timers and alarms. They live here, outside the app's window, so
 * they still ring when ChronOS is closed or minimised; Desktop imports this
 * module so the clock starts with the page. Both are kept in localStorage.
 */

export type Timer = { id: string; label: string; ms: number; endsAt: number | null; left: number }
export type Alarm = { id: string; label: string; time: string; days: number[]; on: boolean; lastRang: string | null }

type Chronos = {
  timers: Timer[]
  alarms: Alarm[]
  addTimer: (ms: number, label?: string, start?: boolean) => void
  toggleTimer: (id: string) => void
  resetTimer: (id: string) => void
  removeTimer: (id: string) => void
  addAlarm: (time: string, label?: string, days?: number[]) => void
  toggleAlarm: (id: string) => void
  removeAlarm: (id: string) => void
}

const KEY = 'merv.chronos'
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

function loadState(): Pick<Chronos, 'timers' | 'alarms'> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Pick<Chronos, 'timers' | 'alarms'> | null
    if (v && Array.isArray(v.timers) && Array.isArray(v.alarms)) return v
  } catch {
    /* fall through */
  }
  return { timers: [], alarms: [] }
}

export const useChronos = create<Chronos>((set) => ({
  ...loadState(),
  addTimer: (ms, label = 'Timer', start = true) =>
    set((s) => ({ timers: [...s.timers, { id: uid(), label, ms, left: ms, endsAt: start ? Date.now() + ms : null }].slice(-12) })),
  toggleTimer: (id) =>
    set((s) => ({
      timers: s.timers.map((t) =>
        t.id !== id ? t : t.endsAt ? { ...t, left: Math.max(0, t.endsAt - Date.now()), endsAt: null } : { ...t, endsAt: Date.now() + (t.left || t.ms), left: t.left || t.ms },
      ),
    })),
  resetTimer: (id) => set((s) => ({ timers: s.timers.map((t) => (t.id === id ? { ...t, left: t.ms, endsAt: null } : t)) })),
  removeTimer: (id) => set((s) => ({ timers: s.timers.filter((t) => t.id !== id) })),
  addAlarm: (time, label = 'Alarm', days = []) =>
    set((s) => ({ alarms: [...s.alarms, { id: uid(), label, time, days, on: true, lastRang: null }].slice(-20) })),
  toggleAlarm: (id) => set((s) => ({ alarms: s.alarms.map((a) => (a.id === id ? { ...a, on: !a.on } : a)) })),
  removeAlarm: (id) => set((s) => ({ alarms: s.alarms.filter((a) => a.id !== id) })),
}))

useChronos.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ timers: s.timers, alarms: s.alarms }))
  } catch {
    /* private mode */
  }
})

/** A short three-note chime, made on the spot so there is no file to load. */
export function chime() {
  try {
    const ctx = new AudioContext()
    ;[880, 660, 990].forEach((f, i) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.frequency.value = f
      o.type = 'sine'
      const t = ctx.currentTime + i * 0.28
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26)
      o.connect(g).connect(ctx.destination)
      o.start(t)
      o.stop(t + 0.3)
    })
    setTimeout(() => void ctx.close(), 1500)
  } catch {
    /* no audio */
  }
}

/** "10m", "1h30m", "90s", "5" (minutes) → milliseconds, or null. */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase()
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 60_000
  let ms = 0
  let hit = false
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)\b/g)) {
    hit = true
    const n = Number(m[1])
    const u = m[2][0]
    ms += u === 'h' ? n * 3_600_000 : u === 'm' ? n * 60_000 : n * 1000
  }
  return hit && ms > 0 ? Math.min(ms, 24 * 3_600_000) : null
}

export const fmtLeft = (ms: number) => {
  const s = Math.ceil(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`
}

function ring(title: string, message: string) {
  chime()
  notify({ type: 'warning', title, message })
  try {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body: message })
  } catch {
    /* not allowed here */
  }
}

// One clock for every timer and alarm.
setInterval(() => {
  const now = Date.now()
  const s = useChronos.getState()
  const done = s.timers.filter((t) => t.endsAt && t.endsAt <= now)
  if (done.length) {
    for (const t of done) ring(`${t.label} — done`, `${fmtLeft(t.ms)} is up.`)
    useChronos.setState({ timers: s.timers.map((t) => (done.includes(t) ? { ...t, endsAt: null, left: 0 } : t)) })
  }
  const d = new Date(now)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const stamp = `${d.toDateString()} ${hm}`
  const due = s.alarms.filter((a) => a.on && a.time === hm && a.lastRang !== stamp && (a.days.length === 0 || a.days.includes(d.getDay())))
  if (due.length) {
    for (const a of due) ring(a.label, `It is ${hm}.`)
    useChronos.setState({
      alarms: useChronos.getState().alarms.map((a) => (due.includes(a) ? { ...a, lastRang: stamp, on: a.days.length ? a.on : false } : a)),
    })
  }
}, 1000)
