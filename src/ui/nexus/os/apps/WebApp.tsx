import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, Bot, ExternalLink, Globe, Home, RotateCw, Search, Star, X, Zap } from 'lucide-react'
import { BRIDGE_HTTP_URL } from '../../../../config'
import { mono, raj } from '../../theme'
import { os, type SearchResult } from '../api'
import { useFavs } from '../registry'
import { AskBox, Btn, Err, Markdown, Spin } from '../ui'
import type { AppProps } from '../registry'
import ScriptView from './ScriptView'

type Entry = { kind: 'home' } | { kind: 'search'; q: string } | { kind: 'page'; url: string }

/**
 * A search engine's results page, as MervWeb's own search.
 *
 * Google and Bing only draw results with JavaScript, which never runs in a
 * page shown here, so searching from their own box came back as an error
 * page. The words are what matter: they go to MervWeb's search instead.
 */
function asSearch(url: string): Entry | null {
  try {
    const u = new URL(url)
    const h = u.hostname.replace(/^www\./, '')
    const engine = /^google\.[a-z.]+$/.test(h) || h === 'bing.com' || /(^|\.)duckduckgo\.com$/.test(h) || /(^|\.)search\.yahoo\.com$/.test(h)
    const q = (u.searchParams.get('q') ?? u.searchParams.get('p') ?? '').trim()
    if (engine && q && /^\/(search|html|lite|webhp)?\/?$/.test(u.pathname)) return { kind: 'search', q }
  } catch {
    /* not a URL */
  }
  return null
}

/** Words or an address: what the user typed. */
function toEntry(input: string): Entry {
  const t = input.trim()
  if (!t) return { kind: 'home' }
  if (/^https?:\/\//i.test(t)) return asSearch(t) ?? { kind: 'page', url: t }
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) && !/\s/.test(t)) return asSearch(`https://${t}`) ?? { kind: 'page', url: `https://${t}` }
  return { kind: 'search', q: t }
}
const label = (e: Entry) => (e.kind === 'page' ? e.url : e.kind === 'search' ? e.q : '')
const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return u
  }
}

/** Where the bridge is, for the page's reader images (see Blades.tsx). */
const base = BRIDGE_HTTP_URL.startsWith('http://localhost:') ? '' : `&base=${encodeURIComponent(BRIDGE_HTTP_URL)}`

/**
 * MERV's browser. Pages come through the bridge (bridge/page.mjs), with
 * their scripts taken out, so a site that refuses to be embedded still opens
 * and nothing on it can reach MERV. Links and search forms are followed here.
 * Live keeps the site's look; Reader keeps only the words.
 */
export default function WebApp({ arg, rev }: AppProps) {
  const [hist, setHist] = useState<Entry[]>([{ kind: 'home' }])
  const [at, setAt] = useState(0)
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<'live' | 'reader' | 'script'>('live')
  // The script-running view, where MERV Core has one (merv-core browser setup).
  const [scriptOk, setScriptOk] = useState(false)
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(false)
  const [results, setResults] = useState<{ source: string; results: SearchResult[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [askOpen, setAskOpen] = useState(false)
  const [answer, setAnswer] = useState('')
  const [asking, setAsking] = useState(false)
  const [reload, setReload] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  const bookmarks = useFavs((s) => s.bookmarks)
  const toggleBookmark = useFavs((s) => s.toggleBookmark)
  const cur = hist[at]

  function go(e: Entry) {
    setHist((h) => [...h.slice(0, at + 1), e])
    setAt((n) => n + 1)
  }

  useEffect(() => {
    os.webview()
      .then((s) => setScriptOk(s.enabled))
      .catch(() => setScriptOk(false))
  }, [])

  // Opened with an address or words (MERV, a link in an answer).
  useEffect(() => {
    if (typeof arg === 'string' && arg.trim()) go(toEntry(arg))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  useEffect(() => {
    setInput(label(cur))
    setAnswer('')
    setError(null)
    setTitle('')
    if (cur.kind === 'search') {
      setLoading(true)
      setResults(null)
      os.search(cur.q)
        .then(setResults)
        .catch((e: Error) => setError(e.message))
        .finally(() => setLoading(false))
    } else if (cur.kind === 'page') setLoading(mode !== 'script')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur, reload])

  // The page asking to follow a link (the bridge's injected listener).
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const d = e.data as { merv?: string; url?: string; title?: string }
      if (d?.merv === 'nav' && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) go(asSearch(d.url) ?? { kind: 'page', url: d.url })
      if (d?.merv === 'ready') {
        setLoading(false)
        if (typeof d.title === 'string') setTitle(d.title.slice(0, 120))
      }
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at])

  async function askAbout(q: string) {
    if (cur.kind !== 'page') return
    setAsking(true)
    setAnswer('')
    try {
      const r = await os.ask(`The page: ${cur.url}${title ? ` ("${title}")` : ''}. Read it if you need to.\n\nQuestion: ${q}`, 'page')
      setAnswer(r.text)
    } catch (e) {
      setAnswer(`**Could not ask MERV:** ${(e as Error).message}`)
    } finally {
      setAsking(false)
    }
  }

  const marked = cur.kind === 'page' && bookmarks.some((b) => b.url === cur.url)

  return (
    <div className="ap-col web">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault()
          go(toEntry(input))
        }}
      >
        <button type="button" onClick={() => setAt((n) => Math.max(0, n - 1))} disabled={at === 0} aria-label="Back">
          <ArrowLeft size={15} />
        </button>
        <button type="button" onClick={() => setAt((n) => Math.min(hist.length - 1, n + 1))} disabled={at >= hist.length - 1} aria-label="Forward">
          <ArrowRight size={15} />
        </button>
        <button type="button" onClick={() => setReload((n) => n + 1)} aria-label="Reload">
          <RotateCw size={14} />
        </button>
        <button type="button" onClick={() => go({ kind: 'home' })} aria-label="Home">
          <Home size={14} />
        </button>
        <label className="web-url">
          {cur.kind === 'page' ? <Globe size={13} /> : <Search size={13} />}
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Search, or type an address" style={{ ...raj }} />
          {loading && <span className="web-load" />}
        </label>
        {cur.kind === 'page' && (
          <>
            <button type="button" className={mode === 'reader' ? 'on' : ''} onClick={() => setMode((m) => (m === 'reader' ? 'live' : 'reader'))} title="Reader view" aria-label="Reader view">
              <BookOpen size={14} />
            </button>
            {scriptOk && (
              <button
                type="button"
                className={mode === 'script' ? 'on' : ''}
                onClick={() => {
                  setLoading(false)
                  setMode((m) => (m === 'script' ? 'live' : 'script'))
                }}
                title="Run the page's scripts (in the browser on MERV Core)"
                aria-label="Run the page's scripts"
              >
                <Zap size={14} />
              </button>
            )}
            <button type="button" className={marked ? 'on' : ''} onClick={() => toggleBookmark({ url: cur.url, title: title || host(cur.url) })} aria-label="Save to favourites">
              <Star size={14} />
            </button>
            <button type="button" className={askOpen ? 'on' : ''} onClick={() => setAskOpen((v) => !v)} aria-label="Ask MERV about this page">
              <Bot size={14} />
            </button>
          </>
        )}
      </form>
      <Err text={error} />
      <div className="web-body">
        {cur.kind === 'home' && (
          <div className="web-home">
            <h2 style={{ ...raj }}>MervWeb</h2>
            <p style={{ ...mono }}>PAGES COME THROUGH MERV · SCRIPTS REMOVED · NOTHING ON THEM CAN REACH YOUR COMPUTER</p>
            <form
              className="web-home-search"
              onSubmit={(e) => {
                e.preventDefault()
                go(toEntry(input))
              }}
            >
              <Search size={16} />
              <input autoFocus value={input} onChange={(e) => setInput(e.target.value)} placeholder="Search the web" style={{ ...raj }} />
            </form>
            {bookmarks.length > 0 && (
              <div className="web-tiles">
                {bookmarks.slice(0, 12).map((b) => (
                  <button key={b.url} onClick={() => go({ kind: 'page', url: b.url })}>
                    <b style={{ ...raj }}>{b.title}</b>
                    <small style={{ ...mono }}>{host(b.url)}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {cur.kind === 'search' && (
          <div className="web-results">
            {loading && <Spin label="SEARCHING" />}
            {results && (
              <small className="web-src" style={{ ...mono }}>
                {results.results.length} RESULTS · {results.source.toUpperCase()}
              </small>
            )}
            {results?.results.map((r, i) => (
              <button key={r.url + i} className="web-result" onClick={() => go(asSearch(r.url) ?? { kind: 'page', url: r.url })} style={{ animationDelay: `${i * 40}ms` }}>
                {r.image && <img src={os.img(r.image)} alt="" />}
                <span>
                  <small style={{ ...mono }}>{host(r.url)}</small>
                  <b style={{ ...raj }}>{r.title}</b>
                  {r.snippet && <em>{r.snippet}</em>}
                </span>
              </button>
            ))}
            {results && results.results.length === 0 && <p style={{ ...raj, opacity: 0.6 }}>Nothing found.</p>}
          </div>
        )}
        {cur.kind === 'page' && mode === 'script' && (
          <ScriptView key={`${cur.url}|${reload}`} url={cur.url} onUrl={setInput} onTitle={(t) => setTitle(t.slice(0, 120))} onError={setError} />
        )}
        {cur.kind === 'page' && mode !== 'script' && (
          <iframe
            key={`${cur.url}|${mode}|${reload}`}
            ref={frame}
            className="web-frame"
            src={`${os.page(cur.url, mode)}${base}`}
            // Scripts only for the bridge's one listener, never same-origin:
            // the page can't reach MERV (see Blades.tsx).
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            title={title || cur.url}
            onLoad={() => setLoading(false)}
          />
        )}
        {cur.kind === 'page' && askOpen && (
          <aside className="web-ask">
            <div className="web-ask-head">
              <Bot size={14} /> <span style={{ ...mono }}>ASK MERV ABOUT THIS PAGE</span>
              <button onClick={() => setAskOpen(false)} aria-label="Close">
                <X size={13} />
              </button>
            </div>
            <div className="web-ask-chips">
              {['Summarise this page', 'What are the key facts?', 'Is this trustworthy?'].map((q) => (
                <button key={q} onClick={() => void askAbout(q)} disabled={asking} style={{ ...raj }}>
                  {q}
                </button>
              ))}
            </div>
            <div className="ap-answer">{answer ? <Markdown text={answer} /> : asking ? <Spin label="MERV IS READING" /> : null}</div>
            <AskBox placeholder="Ask about this page…" onAsk={(q) => void askAbout(q)} busy={asking} />
          </aside>
        )}
      </div>
      {cur.kind === 'page' && (
        <div className="web-status" style={{ ...mono }}>
          <span>{title || host(cur.url)}</span>
          <span>{mode === 'live' ? 'LIVE · SCRIPTS OFF' : mode === 'script' ? 'SCRIPTS ON · ON MERV CORE' : 'READER'}</span>
          <Btn tone="ghost" small onClick={() => window.open(cur.url, '_blank', 'noopener')} title="Open in your browser">
            <ExternalLink size={12} />
          </Btn>
        </div>
      )}
    </div>
  )
}
