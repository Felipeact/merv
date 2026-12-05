import { useEffect, useState } from 'react'

/**
 * Location and weather for the status bar.
 *
 * Position comes from VITE_LOCATION ("lat,lon,Label") if set, otherwise from
 * the browser's geolocation prompt. Weather is Open-Meteo, place names are
 * BigDataCloud's free client-side reverse geocoder — neither needs a key.
 * Set VITE_WEATHER=off to skip all of it; the tiles then just show a dash.
 */

export type Weather = { place: string; temp: number | null; text: string; code: number | null }

const OFF = String(import.meta.env.VITE_WEATHER ?? '').toLowerCase() === 'off'

const CODES: [number[], string][] = [
  [[0], 'Clear'],
  [[1], 'Mostly Clear'],
  [[2], 'Partly Cloudy'],
  [[3], 'Overcast'],
  [[45, 48], 'Fog'],
  [[51, 53, 55, 56, 57], 'Drizzle'],
  [[61, 63, 65, 66, 67, 80, 81, 82], 'Rain'],
  [[71, 73, 75, 77, 85, 86], 'Snow'],
  [[95, 96, 99], 'Thunderstorm'],
]
const describe = (code: number) => CODES.find(([c]) => c.includes(code))?.[1] ?? 'Unknown'

function position(): Promise<{ lat: number; lon: number; label?: string }> {
  const fixed = String(import.meta.env.VITE_LOCATION ?? '').split(',').map((s) => s.trim())
  if (fixed.length >= 2 && !Number.isNaN(Number(fixed[0])) && !Number.isNaN(Number(fixed[1]))) {
    return Promise.resolve({ lat: Number(fixed[0]), lon: Number(fixed[1]), label: fixed.slice(2).join(', ') || undefined })
  }
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('no geolocation'))
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      reject,
      { maximumAge: 30 * 60_000, timeout: 15_000 },
    )
  })
}

async function load(): Promise<Weather> {
  const { lat, lon, label } = await position()
  const [w, g] = await Promise.all([
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code`).then((r) => r.json()),
    label
      ? Promise.resolve(null)
      : fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`)
          .then((r) => r.json())
          .catch(() => null),
  ])
  const code = Number(w?.current?.weather_code)
  const place =
    label ?? ([g?.city || g?.locality, g?.countryName].filter(Boolean).join(', ') || `${lat.toFixed(2)}, ${lon.toFixed(2)}`)
  return {
    place,
    temp: typeof w?.current?.temperature_2m === 'number' ? Math.round(w.current.temperature_2m) : null,
    text: Number.isFinite(code) ? describe(code) : '—',
    code: Number.isFinite(code) ? code : null,
  }
}

/** Refreshes every fifteen minutes. Null until the first answer. */
export function useWeather(enabled: boolean): Weather | null {
  const [w, setW] = useState<Weather | null>(null)
  useEffect(() => {
    if (OFF || !enabled) return
    let gone = false
    const run = () =>
      load()
        .then((x) => !gone && setW(x))
        .catch(() => !gone && setW({ place: 'Location off', temp: null, text: '—', code: null }))
    void run()
    const id = setInterval(run, 15 * 60_000)
    return () => {
      gone = true
      clearInterval(id)
    }
  }, [enabled])
  return w
}
