import { useEffect, useState, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import { AlertTriangle, Check, Copy, Loader2 } from 'lucide-react'
import { mono, raj } from '../theme'
import { openApp } from './wm'

/** Pieces every app shares, so they all look like one system. */

export function Bar({ children }: { children: ReactNode }) {
  return <div className="ap-bar">{children}</div>
}

export function Btn({
  children,
  onClick,
  tone = 'cyan',
  disabled,
  title,
  small,
  type = 'button',
}: {
  children: ReactNode
  onClick?: () => void
  tone?: 'cyan' | 'purple' | 'green' | 'amber' | 'red' | 'ghost'
  disabled?: boolean
  title?: string
  small?: boolean
  type?: 'button' | 'submit'
}) {
  return (
    <motion.button
      type={type}
      whileTap={{ scale: 0.95 }}
      className={`ap-btn ${tone} ${small ? 'small' : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
    >
      {children}
    </motion.button>
  )
}

export function Spin({ label }: { label?: string }) {
  return (
    <div className="ap-spin">
      <Loader2 size={18} className="ap-rot" />
      {label && <span style={{ ...mono }}>{label}</span>}
    </div>
  )
}

export function Err({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <div className="ap-err">
      <AlertTriangle size={14} /> <span>{text}</span>
    </div>
  )
}

export function Empty({ icon, title, sub, children }: { icon: ReactNode; title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="ap-empty">
      <span className="ap-empty-icon">{icon}</span>
      <b style={{ ...raj }}>{title}</b>
      {sub && <small style={{ ...mono }}>{sub}</small>}
      {children}
    </div>
  )
}

/** Loads once (and again when `deps` change), with loading and error states. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    fn()
      .then((d) => live && setData(d))
      .catch((e: Error) => live && setError(e.message))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n])
  return { data, error, loading, reload: () => setN((x) => x + 1), setData }
}

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="md-copy"
      onClick={() => {
        void navigator.clipboard?.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
      aria-label="Copy"
    >
      {done ? <Check size={12} /> : <Copy size={12} />}
    </button>
  )
}

/** Inline markdown: `code`, **bold**, *italic*, [links](https://…). */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    const k = `${key}-${i++}`
    if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>)
    else if (t.startsWith('**')) out.push(<b key={k}>{t.slice(2, -2)}</b>)
    else if (t.startsWith('*')) out.push(<i key={k}>{t.slice(1, -1)}</i>)
    else {
      const l = /^\[([^\]]+)\]\((.+)\)$/.exec(t)
      if (l)
        out.push(
          <a key={k} href={l[2]} onClick={(e) => (e.preventDefault(), openApp('web', l[2]))}>
            {l[1]}
          </a>,
        )
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/**
 * MERV's answers, rendered as React elements (never as HTML): headings,
 * lists, quotes, code blocks with a copy button. Links open in MervWeb.
 */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  const lines = text.replace(/\r/g, '').split('\n')
  let i = 0
  let n = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = /^```(\w+)?\s*$/.exec(line)
    if (fence) {
      const code: string[] = []
      i++
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++])
      i++
      const body = code.join('\n')
      blocks.push(
        <div className="md-code" key={n++}>
          <div className="md-code-head" style={{ ...mono }}>
            <span>{fence[1] ?? 'code'}</span>
            <CopyBtn text={body} />
          </div>
          <pre>
            <code>{body}</code>
          </pre>
        </div>,
      )
      continue
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) {
      blocks.push(
        <div className={`md-h h${h[1].length}`} key={n++}>
          {inline(h[2], `h${n}`)}
        </div>,
      )
      i++
      continue
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const items: string[] = []
      const ordered = /^\s*\d/.test(line)
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ''))
      const L = ordered ? 'ol' : 'ul'
      blocks.push(
        <L className="md-list" key={n++}>
          {items.map((t, j) => (
            <li key={j}>{inline(t, `l${n}-${j}`)}</li>
          ))}
        </L>,
      )
      continue
    }
    if (/^>\s?/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''))
      blocks.push(
        <blockquote className="md-q" key={n++}>
          {inline(q.join(' '), `q${n}`)}
        </blockquote>,
      )
      continue
    }
    if (!line.trim()) {
      i++
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|>\s?|\s*([-*•]|\d+[.)])\s+)/.test(lines[i])) para.push(lines[i++])
    blocks.push(
      <p className="md-p" key={n++}>
        {inline(para.join(' '), `p${n}`)}
      </p>,
    )
  }
  return <div className="md">{blocks}</div>
}

/** A question box: Enter sends, Shift+Enter a new line. */
export function AskBox({ placeholder, onAsk, busy, rows = 2 }: { placeholder: string; onAsk: (q: string) => void; busy: boolean; rows?: number }) {
  const [q, setQ] = useState('')
  const send = () => {
    const t = q.trim()
    if (!t || busy) return
    onAsk(t)
    setQ('')
  }
  return (
    <div className="ap-ask">
      <textarea
        rows={rows}
        value={q}
        placeholder={placeholder}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            send()
          }
        }}
      />
      <Btn onClick={send} disabled={busy || !q.trim()}>
        {busy ? <Loader2 size={14} className="ap-rot" /> : 'SEND'}
      </Btn>
    </div>
  )
}
