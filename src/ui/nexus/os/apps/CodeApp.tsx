import { useEffect, useRef, useState } from 'react'
import { Bot, Code2, Trash2, User } from 'lucide-react'
import { mono, raj } from '../../theme'
import { os } from '../api'
import { AskBox, Btn, Empty, Err, Markdown, Spin } from '../ui'
import type { AppProps } from '../registry'

type Turn = { who: 'you' | 'merv'; text: string }
const KEY = 'merv.code.chat'
const STARTERS = ['Explain what this regex does: ^(?=.*\\d)(?=.*[a-z]).{8,}$', 'Write a Python script that renames photos by the date they were taken', 'What does the bridge in this workspace do?', 'Find bugs in the code I paste next']

/**
 * A coding conversation with MERV. It keeps the last few turns as context,
 * and can read the workspace's files through MERV's own tools.
 */
export default function CodeApp({ arg, rev }: AppProps) {
  const [turns, setTurns] = useState<Turn[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as Turn[]
    } catch {
      return []
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    sessionStorage.setItem(KEY, JSON.stringify(turns.slice(-40)))
    end.current?.scrollIntoView({ behavior: 'smooth' })
  }, [turns])

  async function ask(q: string) {
    const before = turns.slice(-8)
    setTurns((t) => [...t, { who: 'you', text: q }])
    setBusy(true)
    setError(null)
    try {
      const context = before.length ? `Our conversation so far:\n${before.map((t) => `${t.who === 'you' ? 'ME' : 'YOU'}: ${t.text.slice(0, 3000)}`).join('\n\n')}\n\nNow: ` : ''
      const r = await os.ask(context + q, 'code')
      setTurns((t) => [...t, { who: 'merv', text: r.text }])
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (typeof arg === 'string' && arg.trim()) void ask(arg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  return (
    <div className="ap-col code">
      <div className="co-feed">
        {turns.length === 0 && (
          <Empty icon={<Code2 size={22} />} title="Code with MERV" sub="Ask, paste code, or point at a file in the workspace.">
            <div className="ap-row wrap center">
              {STARTERS.map((s) => (
                <Btn key={s} small tone="ghost" onClick={() => void ask(s)}>
                  {s}
                </Btn>
              ))}
            </div>
          </Empty>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`co-turn ${t.who}`}>
            <span className="co-who">{t.who === 'you' ? <User size={13} /> : <Bot size={13} />}</span>
            <div className="co-text">{t.who === 'you' ? <pre style={{ ...raj }}>{t.text}</pre> : <Markdown text={t.text} />}</div>
          </div>
        ))}
        {busy && <Spin label="THINKING" />}
        <Err text={error} />
        <div ref={end} />
      </div>
      <div className="co-foot">
        {turns.length > 0 && (
          <button className="ap-x" onClick={() => setTurns([])} title="Clear" aria-label="Clear the conversation">
            <Trash2 size={13} />
          </button>
        )}
        <div style={{ flex: 1 }}>
          <AskBox placeholder="Ask about code, or paste some. Shift+Enter for a new line." onAsk={(q) => void ask(q)} busy={busy} rows={3} />
        </div>
      </div>
      <small className="co-hint" style={{ ...mono }}>
        MERV CAN READ THE WORKSPACE · IT CHANGES FILES ONLY WHEN WRITES ARE ON AND YOU ASK
      </small>
    </div>
  )
}
