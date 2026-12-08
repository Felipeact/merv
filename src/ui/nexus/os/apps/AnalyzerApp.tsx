import { useEffect, useState } from 'react'
import { Activity, FileText, Globe, ScanSearch, Sparkles } from 'lucide-react'
import { mono, raj } from '../../theme'
import { os } from '../api'
import { Btn, Empty, Err, Markdown, Spin } from '../ui'
import { scan } from '../ScanHologram'
import type { AppProps } from '../registry'

type Kind = 'text' | 'url' | 'system'
const KINDS: [Kind, string, typeof FileText, string][] = [
  ['text', 'TEXT / DATA', FileText, 'Paste text, a table, CSV, logs or JSON'],
  ['url', 'WEB PAGE', Globe, 'https://…'],
  ['system', 'MERV ITSELF', Activity, 'Anything in particular? (optional)'],
]

/**
 * Hands MERV something to analyse and shows the answer twice: in the scan
 * hologram as it arrives, and here, to keep and copy.
 */
export default function AnalyzerApp({ arg, rev }: AppProps) {
  const [kind, setKind] = useState<Kind>('text')
  const [input, setInput] = useState('')
  const [out, setOut] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function question(k: Kind, v: string) {
    if (k === 'url') return `Fetch and analyse this web page: ${v.trim()}. What is it, what does it claim, how trustworthy is it, and what stands out?`
    if (k === 'system')
      return `Analyse MERV's own systems right now: health, load, providers, errors, tasks, anything that needs attention.${v.trim() ? ` Focus on: ${v.trim()}` : ''}`
    return `Analyse this:\n\n${v}`
  }

  async function run(k = kind, v = input) {
    if (k !== 'system' && !v.trim()) return
    setBusy(true)
    setError(null)
    setOut('')
    const title = k === 'url' ? 'ANALYSING PAGE' : k === 'system' ? 'SYSTEM ANALYSIS' : 'ANALYSING'
    await scan(title, async () => {
      try {
        const r = await os.ask(question(k, v), 'analyze')
        setOut(r.text)
        const links = k === 'url' ? [{ title: 'Open the page', url: v.trim() }] : []
        return { markdown: r.text, links }
      } catch (e) {
        setError((e as Error).message)
        throw e
      } finally {
        setBusy(false)
      }
    })
  }

  useEffect(() => {
    if (typeof arg !== 'string' || !arg.trim()) return
    const k: Kind = /^https?:\/\//i.test(arg.trim()) ? 'url' : /^(merv|system|yourself)$/i.test(arg.trim()) ? 'system' : 'text'
    setKind(k)
    setInput(k === 'system' ? '' : arg)
    void run(k, k === 'system' ? '' : arg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  const ph = KINDS.find((x) => x[0] === kind)![3]
  return (
    <div className="ap-split an">
      <aside className="ap-side">
        <span className="ap-label" style={{ ...mono }}>
          ANALYSE
        </span>
        <div className="an-kinds">
          {KINDS.map(([k, label, Icon]) => (
            <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)} style={{ ...mono }}>
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
        {kind === 'url' ? (
          <input className="ap-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder={ph} style={{ ...raj }} />
        ) : (
          <textarea className="ap-textarea" rows={kind === 'system' ? 3 : 12} value={input} onChange={(e) => setInput(e.target.value)} placeholder={ph} style={{ ...raj }} />
        )}
        <Btn onClick={() => void run()} disabled={busy || (kind !== 'system' && !input.trim())}>
          <ScanSearch size={14} /> {busy ? 'SCANNING…' : 'SCAN'}
        </Btn>
        <small className="ap-note" style={{ ...raj }}>
          Or say “MERV, scan this and show me what you find”.
        </small>
      </aside>
      <section className="ap-col pad">
        <Err text={error} />
        {busy && !out && <Spin label="MERV IS LOOKING" />}
        {out ? (
          <div className="ap-answer">
            <Markdown text={out} />
          </div>
        ) : (
          !busy && <Empty icon={<Sparkles size={22} />} title="Nothing scanned yet" sub="Give MERV some text, a page, or ask it to look at itself." />
        )}
      </section>
    </div>
  )
}
