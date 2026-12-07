import { useEffect, useRef, useState } from 'react'
import { Crosshair, MapPin, Search } from 'lucide-react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { mono, raj } from '../../theme'
import { os, type Weather } from '../api'
import { Err, Spin } from '../ui'
import type { AppProps } from '../registry'

type Place = { name: string; lat: number; lon: number; type: string; bbox: number[] | null }

/**
 * A map of anywhere. Tiles are OpenStreetMap's, fetched by the bridge (the
 * page may not load remote images) and cached there. Search finds places;
 * a pin shows the weather there.
 */
export default function MapApp({ arg, rev }: AppProps) {
  const host = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const marker = useRef<L.Marker | null>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Place[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [wx, setWx] = useState<Weather | null>(null)
  const [here, setHere] = useState<Place | null>(null)

  useEffect(() => {
    if (!host.current || map.current) return
    const m = L.map(host.current, { zoomControl: true, attributionControl: true, worldCopyJump: true }).setView([30, 0], 2)
    L.tileLayer(os.tileUrl(), { maxZoom: 19, attribution: '© OpenStreetMap contributors', className: 'nx-tiles' }).addTo(m)
    m.on('click', (e: L.LeafletMouseEvent) => pin({ name: `${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)}`, lat: e.latlng.lat, lon: e.latlng.lng, type: 'point', bbox: null }, false))
    map.current = m
    const ro = new ResizeObserver(() => m.invalidateSize())
    ro.observe(host.current)
    return () => {
      ro.disconnect()
      m.remove()
      map.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function pin(p: Place, fly = true) {
    const m = map.current
    if (!m) return
    const icon = L.divIcon({ className: 'nx-pin', html: '<i></i>', iconSize: [22, 22], iconAnchor: [11, 11] })
    marker.current?.remove()
    marker.current = L.marker([p.lat, p.lon], { icon }).addTo(m)
    if (fly) {
      if (p.bbox) m.flyToBounds([[p.bbox[0], p.bbox[2]], [p.bbox[1], p.bbox[3]]], { maxZoom: 15, duration: 1.2 })
      else m.flyTo([p.lat, p.lon], 13, { duration: 1.2 })
    }
    setHere(p)
    setWx(null)
    os.weatherAt(p.lat, p.lon).then(setWx).catch(() => setWx(null))
  }

  async function search(words: string) {
    if (!words.trim()) return
    setBusy(true)
    setError(null)
    try {
      const seen = new Set<string>()
      const r = (await os.geo(words)).results.filter((h) => !seen.has(h.name) && seen.add(h.name))
      setHits(r)
      if (r[0]) pin(r[0])
      else setError(`Nothing found for “${words}”.`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (typeof arg === 'string' && arg.trim()) {
      setQ(arg)
      setTimeout(() => void search(arg), 300)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  function locate() {
    navigator.geolocation?.getCurrentPosition(
      (p) => pin({ name: 'You are here', lat: p.coords.latitude, lon: p.coords.longitude, type: 'me', bbox: null }),
      () => setError('This device would not share its location.'),
      { timeout: 10_000 },
    )
  }

  return (
    <div className="ap-col map">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault()
          void search(q)
        }}
      >
        <label className="web-url">
          <Search size={13} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search places" style={{ ...raj }} />
          {busy && <span className="web-load" />}
        </label>
        <button type="button" onClick={locate} aria-label="Where am I">
          <Crosshair size={14} />
        </button>
      </form>
      <Err text={error} />
      <div className="map-stage">
        <div ref={host} className="map-host" />
        {hits.length > 1 && (
          <div className="map-hits">
            {hits.slice(0, 6).map((h, i) => (
              <button key={i} onClick={() => pin(h)} className={here === h ? 'on' : ''} style={{ ...raj }}>
                <MapPin size={11} /> {h.name}
              </button>
            ))}
          </div>
        )}
        {here && (
          <div className="map-card">
            <small style={{ ...mono }}>{here.type.toUpperCase()}</small>
            <b style={{ ...raj }}>{here.name.split(',').slice(0, 3).join(',')}</b>
            <span style={{ ...mono }}>
              {here.lat.toFixed(4)}, {here.lon.toFixed(4)}
            </span>
            {wx ? (
              <span className="map-wx" style={{ ...raj }}>
                {Math.round(wx.now.temp)}° · {wx.now.text}
              </span>
            ) : (
              <Spin />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
