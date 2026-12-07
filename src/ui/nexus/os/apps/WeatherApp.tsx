import { useEffect, useState } from 'react'
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Crosshair, Droplets, Search, Sun, Thermometer, Wind } from 'lucide-react'
import { mono, orb, raj } from '../../theme'
import { os, type Weather } from '../api'
import { Err, Spin } from '../ui'
import type { AppProps } from '../registry'

const LAST = 'merv.weather.place'

/** Picks an icon from the forecast's words, which both sources share. */
function Icon({ text, size }: { text: string; size: number }) {
  const t = text.toLowerCase()
  const I = /thunder|storm/.test(t)
    ? CloudLightning
    : /snow|sleet|ice/.test(t)
      ? CloudSnow
      : /drizzle/.test(t)
        ? CloudDrizzle
        : /rain|shower/.test(t)
          ? CloudRain
          : /fog|mist|haze/.test(t)
            ? CloudFog
            : /clear|sun/.test(t)
              ? Sun
              : /partly|few|scattered|mainly/.test(t)
                ? CloudSun
                : Cloud
  return <I size={size} />
}

export default function WeatherApp({ arg, rev }: AppProps) {
  const [w, setW] = useState<Weather | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function load(p: Promise<Weather>) {
    setBusy(true)
    setError(null)
    try {
      const r = await p
      setW(r)
      localStorage.setItem(LAST, r.place)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (typeof arg === 'string' && arg.trim()) return void load(os.weather(arg))
    const last = localStorage.getItem(LAST)
    if (last) return void load(os.weather(last))
    // First run: the city in the profile, else ask the device where it is.
    os.profile()
      .then((p) => {
        if (p.city) return load(os.weather(p.city))
        here()
      })
      .catch(() => here())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  function here() {
    if (!navigator.geolocation) {
      setBusy(false)
      setError('Search for a city to see its weather.')
      return
    }
    setBusy(true)
    navigator.geolocation.getCurrentPosition(
      (p) => void load(os.weatherAt(p.coords.latitude, p.coords.longitude)),
      () => {
        setBusy(false)
        setError('This device would not share its location. Search for a city instead.')
      },
      { timeout: 10_000 },
    )
  }

  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })
  const lo = w ? Math.min(...w.days.map((d) => d.min)) : 0
  const hi = w ? Math.max(...w.days.map((d) => d.max)) : 1

  return (
    <div className="ap-col pad wx">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) void load(os.weather(q.trim()))
        }}
      >
        <label className="web-url">
          <Search size={13} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Any city" style={{ ...raj }} />
        </label>
        <button type="button" onClick={here} aria-label="Weather here">
          <Crosshair size={14} />
        </button>
      </form>
      <Err text={error} />
      {busy && !w && <Spin label="READING THE SKY" />}
      {w && (
        <>
          <div className="wx-now">
            <span className="wx-icon">
              <Icon text={w.now.text} size={64} />
            </span>
            <div>
              <small style={{ ...mono }}>{w.place.toUpperCase()}</small>
              <b style={{ ...orb }}>{Math.round(w.now.temp)}°</b>
              <span style={{ ...raj }}>{w.now.text}</span>
            </div>
            {busy && <Spin />}
          </div>
          <div className="wx-stats">
            <div>
              <Thermometer size={14} />
              <span style={{ ...mono }}>FEELS</span>
              <b style={{ ...orb }}>{Math.round(w.now.feels)}°</b>
            </div>
            <div>
              <Droplets size={14} />
              <span style={{ ...mono }}>HUMIDITY</span>
              <b style={{ ...orb }}>{Math.round(w.now.humidity)}%</b>
            </div>
            <div>
              <Wind size={14} />
              <span style={{ ...mono }}>WIND</span>
              <b style={{ ...orb }}>{Math.round(w.now.wind)} km/h</b>
            </div>
          </div>
          <div className="wx-days">
            {w.days.map((d) => (
              <div key={d.date} className="wx-day">
                <span style={{ ...orb }}>{day(d.date)}</span>
                <Icon text={d.text} size={18} />
                <small style={{ ...mono }}>{Math.round(d.min)}°</small>
                <div className="wx-range">
                  <i style={{ left: `${((d.min - lo) / (hi - lo || 1)) * 100}%`, right: `${100 - ((d.max - lo) / (hi - lo || 1)) * 100}%` }} />
                </div>
                <b style={{ ...mono }}>{Math.round(d.max)}°</b>
              </div>
            ))}
          </div>
          <small className="ap-note" style={{ ...mono }}>
            SOURCE · {w.source.toUpperCase()}
          </small>
        </>
      )}
    </div>
  )
}
