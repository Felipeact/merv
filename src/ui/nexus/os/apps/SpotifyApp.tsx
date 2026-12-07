import { useCallback, useEffect, useState } from 'react'
import { Music, Pause, Play, SkipBack, SkipForward, Volume1, Volume2, VolumeX, Search, ExternalLink, Laptop } from 'lucide-react'
import { mono, orb, raj } from '../../theme'
import { os } from '../api'
import { Btn, Err } from '../ui'
import type { AppProps } from '../registry'

type Now = { running: boolean; playing?: boolean; artist?: string; title?: string; album?: string }

const MOODS = ['Focus', 'Lo-fi beats', 'Workout', 'Chill', 'Jazz', 'Classical', 'Top hits', 'Rock classics']

/** An open.spotify.com link as the embeddable player's address. */
function embedOf(link: string): string | null {
  const m = /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?(track|album|playlist|artist|show|episode)\/([A-Za-z0-9]{10,40})/.exec(link.trim())
  return m ? `https://open.spotify.com/embed/${m[1]}/${m[2]}` : null
}

/**
 * Spotify, played by the Spotify app on your computer: MERV presses its
 * media keys and asks it what is playing, through the MERV desktop app there
 * (desktop/device.cjs). Search opens in the app. Paste a Spotify link to play
 * it here in Spotify's own player.
 */
export default function SpotifyApp({ arg, rev }: AppProps) {
  const [devices, setDevices] = useState<{ name: string; platform: string }[]>([])
  const [device, setDevice] = useState('')
  const [now, setNow] = useState<Now | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [link, setLink] = useState('')
  const embed = embedOf(link)

  const refresh = useCallback(async () => {
    try {
      const r = await os.device('media', { action: 'now_playing' }, device)
      setNow(JSON.parse(r.text ?? '{}') as Now)
      setError(null)
    } catch (e) {
      setNow(null)
      setError((e as Error).message)
    }
  }, [device])

  useEffect(() => {
    os.devices()
      .then((d) => {
        setDevices(d.devices)
        if (d.devices[0]) setDevice((x) => x || d.devices[0].name)
      })
      .catch((e: Error) => setError(e.message))
  }, [])
  useEffect(() => {
    if (!device) return
    void refresh()
    const t = setInterval(() => void refresh(), 5000)
    return () => clearInterval(t)
  }, [device, refresh])

  async function key(action: string) {
    try {
      await os.device('media', { action }, device)
      setTimeout(() => void refresh(), 700)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function play(words: string) {
    try {
      await os.device('media', { action: 'open', uri: `spotify:search:${words}` }, device)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  // "Play some jazz" from MERV.
  useEffect(() => {
    if (typeof arg !== 'string' || !arg.trim()) return
    if (embedOf(arg)) setLink(arg)
    else void play(arg.trim())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  const none = devices.length === 0
  return (
    <div className="ap-col pad sp">
      <div className="sp-head">
        <Music size={18} style={{ color: '#1db954' }} />
        <b style={{ ...orb }}>SPOTIFY</b>
        <span style={{ flex: 1 }} />
        {devices.length > 0 && (
          <label className="sp-dev">
            <Laptop size={12} />
            <select value={device} onChange={(e) => setDevice(e.target.value)} style={{ ...mono }}>
              {devices.map((d) => (
                <option key={d.name}>{d.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <Err text={none ? 'No computer is connected. Open the MERV desktop app on the computer with Spotify, and turn on “Let MERV open and close apps here” in its tray menu.' : error} />
      <div className={`sp-now ${now?.playing ? 'playing' : ''}`}>
        <div className="sp-art">
          <div className="sp-bars">
            {Array.from({ length: 5 }, (_, i) => (
              <i key={i} style={{ animationDelay: `${i * 0.13}s` }} />
            ))}
          </div>
        </div>
        <div className="sp-meta">
          <small style={{ ...mono }}>{!now ? 'NOT CONNECTED' : !now.running ? 'SPOTIFY IS CLOSED' : now.playing ? 'NOW PLAYING' : 'PAUSED'}</small>
          <b style={{ ...raj }}>{now?.title || (now?.running ? '—' : 'Open Spotify to start')}</b>
          <span style={{ ...raj }}>{[now?.artist, now?.album].filter(Boolean).join(' · ')}</span>
        </div>
      </div>
      <div className="sp-ctl">
        <button onClick={() => void key('previous')} aria-label="Previous" disabled={none}>
          <SkipBack size={20} />
        </button>
        <button className="big" onClick={() => void key('play_pause')} aria-label="Play or pause" disabled={none}>
          {now?.playing ? <Pause size={26} /> : <Play size={26} />}
        </button>
        <button onClick={() => void key('next')} aria-label="Next" disabled={none}>
          <SkipForward size={20} />
        </button>
      </div>
      <div className="sp-vol">
        <button onClick={() => void key('mute')} aria-label="Mute" disabled={none}>
          <VolumeX size={15} />
        </button>
        <button onClick={() => void key('volume_down')} aria-label="Quieter" disabled={none}>
          <Volume1 size={15} />
        </button>
        <button onClick={() => void key('volume_up')} aria-label="Louder" disabled={none}>
          <Volume2 size={15} />
        </button>
        {now && !now.running && (
          <Btn small onClick={() => void os.device('open_app', { name: 'Spotify' }, device).then(() => setTimeout(() => void refresh(), 3000)).catch((e: Error) => setError(e.message))}>
            OPEN SPOTIFY
          </Btn>
        )}
      </div>
      <form
        className="sp-search"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) void play(q.trim())
        }}
      >
        <Search size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Spotify (opens in the app)" style={{ ...raj }} />
      </form>
      <div className="sp-moods">
        {MOODS.map((m) => (
          <button key={m} onClick={() => void play(m)} disabled={none} style={{ ...raj }}>
            {m}
          </button>
        ))}
      </div>
      <div className="ap-label" style={{ ...mono }}>PLAY A SPOTIFY LINK HERE</div>
      <input className="ap-input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://open.spotify.com/playlist/…" />
      {embed && (
        <>
          <iframe
            className="sp-embed"
            src={embed}
            title="Spotify player"
            allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
          />
          <button className="se-link" onClick={() => void os.device('media', { action: 'open', uri: link.trim() }, device)} style={{ ...mono }}>
            <ExternalLink size={11} /> OPEN IN THE SPOTIFY APP
          </button>
        </>
      )}
    </div>
  )
}
