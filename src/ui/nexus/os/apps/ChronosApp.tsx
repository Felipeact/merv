import { useEffect, useState } from 'react'
import { AlarmClock, Globe2, Hourglass, Pause, Play, Plus, RotateCcw, Timer as TimerIcon, Trash2, X } from 'lucide-react'
import { mono, orb, raj } from '../../theme'
import { Btn, Empty } from '../ui'
import { fmtLeft, parseDuration, useChronos } from '../chronos'
import type { AppProps } from '../registry'

type Tab = 'clocks' | 'timers' | 'stopwatch' | 'alarms'
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const ZONES_KEY = 'merv.chronos.zones'
const DEFAULT_ZONES = ['America/New_York', 'Europe/London', 'America/Sao_Paulo', 'Asia/Tokyo']

function useNow(ms = 250) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

const zoneTime = (now: number, tz: string, seconds = false) =>
  new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: false, timeZone: tz }).format(now)
const zoneDay = (now: number, tz: string) => new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }).format(now)
const zoneName = (tz: string) => tz.split('/').pop()!.replace(/_/g, ' ')

/** Clocks, timers, a stopwatch and alarms; timers and alarms ring even when this is closed. */
export default function ChronosApp({ arg, rev }: AppProps) {
  const [tab, setTab] = useState<Tab>('clocks')
  const addTimer = useChronos((s) => s.addTimer)

  // MERV can open ChronOS with "timer 10m" or "alarm 07:30".
  useEffect(() => {
    if (typeof arg !== 'string') return
    const a = arg.trim()
    const al = a.match(/alarm\s+(\d{1,2}):(\d{2})(?:\s+(.*))?/i)
    if (al) {
      useChronos.getState().addAlarm(`${al[1].padStart(2, '0')}:${al[2]}`, al[3] || 'Alarm')
      setTab('alarms')
      return
    }
    const ms = parseDuration(a.replace(/^timer\s*/i, ''))
    if (ms) {
      addTimer(ms, a.replace(/^timer\s*/i, '').trim() || 'Timer')
      setTab('timers')
    } else if (/stopwatch/i.test(a)) setTab('stopwatch')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  const tabs: [Tab, string, typeof Globe2][] = [
    ['clocks', 'WORLD', Globe2],
    ['timers', 'TIMERS', Hourglass],
    ['stopwatch', 'STOPWATCH', TimerIcon],
    ['alarms', 'ALARMS', AlarmClock],
  ]
  return (
    <div className="ap-col ch">
      <div className="ch-tabs">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)} style={{ ...orb }}>
            <Icon size={13} /> {label}
          </button>
        ))}
      </div>
      <div className="ch-body">
        {tab === 'clocks' && <Clocks />}
        {tab === 'timers' && <Timers />}
        {tab === 'stopwatch' && <Stopwatch />}
        {tab === 'alarms' && <Alarms />}
      </div>
    </div>
  )
}

function Clocks() {
  const now = useNow(1000)
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [zones, setZones] = useState<string[]>(() => {
    try {
      return (JSON.parse(localStorage.getItem(ZONES_KEY) ?? 'null') as string[] | null) ?? DEFAULT_ZONES
    } catch {
      return DEFAULT_ZONES
    }
  })
  const [pick, setPick] = useState('')
  const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? DEFAULT_ZONES
  const save = (z: string[]) => {
    setZones(z)
    localStorage.setItem(ZONES_KEY, JSON.stringify(z))
  }
  const d = new Date(now)
  const deg = (v: number, of: number) => (v / of) * 360
  return (
    <>
      <div className="ch-main">
        <svg viewBox="0 0 120 120" className="ch-dial">
          <circle cx="60" cy="60" r="56" className="ch-face" />
          {Array.from({ length: 60 }, (_, i) => (
            <line key={i} x1="60" y1={i % 5 ? 7 : 5} x2="60" y2={i % 5 ? 10 : 13} className={i % 5 ? 'tick' : 'tick big'} transform={`rotate(${i * 6} 60 60)`} />
          ))}
          <line x1="60" y1="60" x2="60" y2="30" className="hand h" transform={`rotate(${deg((d.getHours() % 12) + d.getMinutes() / 60, 12)} 60 60)`} />
          <line x1="60" y1="60" x2="60" y2="18" className="hand m" transform={`rotate(${deg(d.getMinutes() + d.getSeconds() / 60, 60)} 60 60)`} />
          <line x1="60" y1="66" x2="60" y2="14" className="hand s" transform={`rotate(${deg(d.getSeconds(), 60)} 60 60)`} />
          <circle cx="60" cy="60" r="2.5" className="hub" />
        </svg>
        <div>
          <b style={{ ...orb }}>{zoneTime(now, here, true)}</b>
          <span style={{ ...raj }}>
            {zoneDay(now, here)} · {zoneName(here)}
          </span>
        </div>
      </div>
      <div className="ch-zones">
        {zones.map((z) => {
          const off = (new Date(new Date(now).toLocaleString('en-US', { timeZone: z })).getTime() - new Date(new Date(now).toLocaleString('en-US', { timeZone: here })).getTime()) / 3_600_000
          return (
            <div key={z} className="ch-zone">
              <small style={{ ...mono }}>{off === 0 ? 'SAME TIME' : `${off > 0 ? '+' : ''}${Math.round(off * 10) / 10}H`}</small>
              <b style={{ ...orb }}>{zoneTime(now, z)}</b>
              <span style={{ ...raj }}>
                {zoneName(z)} · {zoneDay(now, z)}
              </span>
              <button onClick={() => save(zones.filter((x) => x !== z))} aria-label={`Remove ${zoneName(z)}`}>
                <X size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="ap-row">
        <input className="ap-input" list="ch-zone-list" value={pick} onChange={(e) => setPick(e.target.value)} placeholder="Add a city or time zone" style={{ ...raj }} />
        <datalist id="ch-zone-list">
          {all.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        <Btn
          small
          disabled={!all.includes(pick) || zones.includes(pick)}
          onClick={() => {
            save([...zones, pick].slice(0, 12))
            setPick('')
          }}
        >
          <Plus size={13} /> ADD
        </Btn>
      </div>
    </>
  )
}

function Timers() {
  const now = useNow()
  const { timers, addTimer, toggleTimer, resetTimer, removeTimer } = useChronos()
  const [text, setText] = useState('')
  const ms = parseDuration(text)
  return (
    <>
      <div className="ch-presets">
        {[1, 3, 5, 10, 15, 25, 45, 60].map((m) => (
          <button key={m} onClick={() => addTimer(m * 60_000, `${m} min`)} style={{ ...orb }}>
            {m < 60 ? `${m}M` : '1H'}
          </button>
        ))}
      </div>
      <form
        className="ap-row"
        onSubmit={(e) => {
          e.preventDefault()
          if (ms) {
            addTimer(ms, text.trim())
            setText('')
          }
        }}
      >
        <input className="ap-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. 12m, 1h30m, 90s, pasta 9m" style={{ ...raj }} />
        <Btn small type="submit" disabled={!ms}>
          <Play size={13} /> START
        </Btn>
      </form>
      {timers.length === 0 && <Empty icon={<Hourglass size={22} />} title="No timers" sub='Pick one above, or say "MERV, set a timer for ten minutes".' />}
      <div className="ch-timers">
        {timers.map((t) => {
          const left = t.endsAt ? Math.max(0, t.endsAt - now) : t.left
          const pct = t.ms ? 1 - left / t.ms : 0
          const R = 34
          return (
            <div key={t.id} className={`ch-timer ${t.endsAt ? 'run' : left === 0 ? 'done' : ''}`}>
              <svg viewBox="0 0 80 80">
                <circle cx="40" cy="40" r={R} className="bg" />
                <circle cx="40" cy="40" r={R} className="fg" strokeDasharray={2 * Math.PI * R} strokeDashoffset={2 * Math.PI * R * (1 - pct)} transform="rotate(-90 40 40)" />
              </svg>
              <div className="ch-timer-meta">
                <b style={{ ...orb }}>{fmtLeft(left)}</b>
                <span style={{ ...raj }}>{t.label}</span>
              </div>
              <div className="ch-timer-ctl">
                <button onClick={() => toggleTimer(t.id)} aria-label={t.endsAt ? 'Pause' : 'Start'}>
                  {t.endsAt ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <button onClick={() => resetTimer(t.id)} aria-label="Reset">
                  <RotateCcw size={13} />
                </button>
                <button onClick={() => removeTimer(t.id)} aria-label="Remove">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

function Stopwatch() {
  const now = useNow(47)
  const [start, setStart] = useState<number | null>(null)
  const [banked, setBanked] = useState(0)
  const [laps, setLaps] = useState<number[]>([])
  const total = banked + (start ? now - start : 0)
  const fmt = (ms: number) => {
    const m = Math.floor(ms / 60000)
    const s = Math.floor((ms % 60000) / 1000)
    const cs = Math.floor((ms % 1000) / 10)
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
  }
  return (
    <div className="ch-sw">
      <b className="ch-sw-time" style={{ ...orb }}>
        {fmt(total)}
      </b>
      <div className="ap-row center">
        <Btn
          tone={start ? 'amber' : 'green'}
          onClick={() => {
            if (start) {
              setBanked(total)
              setStart(null)
            } else setStart(Date.now())
          }}
        >
          {start ? <Pause size={14} /> : <Play size={14} />} {start ? 'PAUSE' : 'START'}
        </Btn>
        <Btn tone="ghost" disabled={!start} onClick={() => setLaps((l) => [total, ...l])}>
          LAP
        </Btn>
        <Btn
          tone="ghost"
          disabled={!total}
          onClick={() => {
            setStart(null)
            setBanked(0)
            setLaps([])
          }}
        >
          <RotateCcw size={13} /> RESET
        </Btn>
      </div>
      <div className="ch-laps">
        {laps.map((l, i) => (
          <div key={i} style={{ ...mono }}>
            <span>LAP {laps.length - i}</span>
            <span>+{fmt(l - (laps[i + 1] ?? 0))}</span>
            <span>{fmt(l)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Alarms() {
  const { alarms, addAlarm, toggleAlarm, removeAlarm } = useChronos()
  const [time, setTime] = useState('07:00')
  const [label, setLabel] = useState('')
  const [days, setDays] = useState<number[]>([])
  const perm = 'Notification' in window ? Notification.permission : 'denied'
  return (
    <>
      <form
        className="ch-add"
        onSubmit={(e) => {
          e.preventDefault()
          addAlarm(time, label.trim() || 'Alarm', days)
          setLabel('')
          setDays([])
        }}
      >
        <input type="time" className="ap-input" value={time} onChange={(e) => setTime(e.target.value)} style={{ ...orb }} />
        <input className="ap-input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" style={{ ...raj }} />
        <div className="ch-days">
          {DAYS.map((d, i) => (
            <button type="button" key={i} className={days.includes(i) ? 'on' : ''} onClick={() => setDays((x) => (x.includes(i) ? x.filter((y) => y !== i) : [...x, i]))}>
              {d}
            </button>
          ))}
        </div>
        <Btn small type="submit">
          <Plus size={13} /> ADD
        </Btn>
      </form>
      {perm === 'default' && (
        <p className="ap-note" style={{ ...raj }}>
          Alarms ring while MERV is open in a tab.{' '}
          <button className="ap-link" onClick={() => void Notification.requestPermission()}>
            Allow notifications
          </button>{' '}
          to see them over other windows too.
        </p>
      )}
      {alarms.length === 0 && <Empty icon={<AlarmClock size={22} />} title="No alarms" />}
      <div className="ch-alarms">
        {alarms.map((a) => (
          <div key={a.id} className={`ch-alarm ${a.on ? 'on' : ''}`}>
            <b style={{ ...orb }}>{a.time}</b>
            <span style={{ ...raj }}>
              {a.label}
              <small style={{ ...mono }}>{a.days.length ? [...a.days].sort((x, y) => x - y).map((d) => DAYS[d]).join(' ') : 'ONCE'}</small>
            </span>
            <button className={`ap-toggle ${a.on ? 'on' : ''}`} onClick={() => toggleAlarm(a.id)} aria-label={a.on ? 'Turn off' : 'Turn on'}>
              <i />
            </button>
            <button onClick={() => removeAlarm(a.id)} aria-label="Remove">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
    </>
  )
}
