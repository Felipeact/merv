import { useEffect, useState } from 'react'
import { Clapperboard, Search, X } from 'lucide-react'
import { mono, raj } from '../../theme'
import { os, type Video } from '../api'
import { Empty, Err, Spin } from '../ui'
import type { AppProps } from '../registry'

const TOPICS = ['Space', 'AI news', 'Lo-fi', 'Documentaries', 'Tech reviews', 'Cooking', 'Science', 'Music videos']

/** A YouTube address or id, as an id. */
function idOf(s: string): string | null {
  const t = s.trim()
  if (/^[\w-]{11}$/.test(t)) return t
  try {
    const u = new URL(t)
    if (/youtu\.be$/.test(u.hostname)) return u.pathname.slice(1, 12) || null
    if (/youtube\.com$/.test(u.hostname.replace(/^(www|m|music)\./, ''))) return u.searchParams.get('v') ?? (/^\/(shorts|embed)\/([\w-]{11})/.exec(u.pathname)?.[2] ?? null)
  } catch {
    /* not an address */
  }
  return null
}

/**
 * Videos: search YouTube through MERV, and play in YouTube's no-cookie
 * player. A pasted link plays straight away.
 */
export default function VideoApp({ arg, rev }: AppProps) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<Video[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState<Video | null>(null)

  async function find(words: string) {
    const id = idOf(words)
    if (id) {
      setPlaying({ id, title: 'Video', channel: '', length: '', views: '', thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` })
      return
    }
    setQ(words)
    setLoading(true)
    setError(null)
    try {
      setList((await os.videos(words)).results)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void find(typeof arg === 'string' && arg.trim() ? arg : 'trending technology')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  return (
    <div className="ap-col vid">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) void find(q.trim())
        }}
      >
        <label className="web-url">
          <Search size={13} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search videos, or paste a YouTube link" style={{ ...raj }} />
        </label>
      </form>
      <div className="vid-topics">
        {TOPICS.map((t) => (
          <button key={t} onClick={() => void find(t)} style={{ ...raj }}>
            {t}
          </button>
        ))}
      </div>
      <Err text={error} />
      {playing && (
        <div className="vid-player">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${playing.id}?autoplay=1&rel=0`}
            title={playing.title}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            sandbox="allow-scripts allow-same-origin allow-presentation"
            referrerPolicy="strict-origin-when-cross-origin"
          />
          <div className="vid-now">
            <span>
              <b style={{ ...raj }}>{playing.title}</b>
              <small style={{ ...mono }}>{playing.channel}</small>
            </span>
            <button onClick={() => setPlaying(null)} aria-label="Close the player">
              <X size={14} />
            </button>
          </div>
        </div>
      )}
      <div className="vid-grid">
        {loading && <Spin label="SEARCHING" />}
        {!loading && list.length === 0 && <Empty icon={<Clapperboard size={28} />} title="No videos" sub="SEARCH ABOVE" />}
        {list.map((v, i) => (
          <button key={v.id} className={`vid-card ${playing?.id === v.id ? 'on' : ''}`} onClick={() => setPlaying(v)} style={{ animationDelay: `${i * 30}ms` }}>
            <span className="vid-thumb">
              <img src={os.img(v.thumb)} alt="" loading="lazy" />
              {v.length && <em style={{ ...mono }}>{v.length}</em>}
            </span>
            <b style={{ ...raj }}>{v.title}</b>
            <small style={{ ...mono }}>
              {v.channel}
              {v.views ? ` · ${v.views}` : ''}
            </small>
          </button>
        ))}
      </div>
    </div>
  )
}
