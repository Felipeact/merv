import { useEffect, useState } from 'react'
import { Hash, MessageCircle, RefreshCw, Send, Sparkles } from 'lucide-react'
import { mono, raj } from '../../theme'
import { jsonBlock, os, withoutJson } from '../api'
import { AskBox, Btn, Empty, Err, Markdown, Spin } from '../ui'
import type { AppProps } from '../registry'

type Item = { from: string; channel: string; text: string; date: string }

/**
 * Messages from Slack and the other connectors MERV has, read through MERV.
 * MERV only sends when you press SEND and confirm.
 */
export default function CommsApp({ arg, rev }: AppProps) {
  const [items, setItems] = useState<Item[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [channel, setChannel] = useState<string>('')
  const [answer, setAnswer] = useState('')
  const [to, setTo] = useState('')
  const [text, setText] = useState('')

  async function load(about = '') {
    setBusy('list')
    setError(null)
    try {
      const r = await os.ask(
        about ? `Show my recent messages about or from: ${about}.` : 'List my most recent messages and mentions across my messaging connectors (up to 30), newest first.',
        'comms',
      )
      const list = jsonBlock<Item[]>(r.text)
      setItems(list ?? [])
      setNote(withoutJson(r.text))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => {
    void load(typeof arg === 'string' ? arg : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  const channels = [...new Set(items.map((i) => i.channel).filter(Boolean))]
  const shown = channel ? items.filter((i) => i.channel === channel) : items

  async function ask(q: string) {
    setBusy('ask')
    setError(null)
    try {
      const r = await os.ask(`${q}\n(Answer in prose; no json block needed.)`, 'comms')
      setAnswer(withoutJson(r.text))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function send() {
    if (!to.trim() || !text.trim()) return
    if (!confirm(`Send this to ${to}?\n\n${text}`)) return
    setBusy('send')
    setError(null)
    try {
      const r = await os.ask(`I am asking you now to SEND this message to ${to}, exactly as written: ${JSON.stringify(text)}. Tell me whether it went.`, 'comms')
      setAnswer(withoutJson(r.text))
      setText('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="ap-split comms">
      <aside className="ap-side">
        <div className="ap-row">
          <span className="ap-label" style={{ ...mono }}>
            CHANNELS
          </span>
          <span style={{ flex: 1 }} />
          <Btn small tone="ghost" onClick={() => void load()} disabled={!!busy} title="Refresh">
            <RefreshCw size={13} className={busy === 'list' ? 'ap-rot' : ''} />
          </Btn>
        </div>
        <button className={`cm-chan ${channel ? '' : 'on'}`} onClick={() => setChannel('')} style={{ ...raj }}>
          <MessageCircle size={13} /> Everything
        </button>
        {channels.map((c) => (
          <button key={c} className={`cm-chan ${channel === c ? 'on' : ''}`} onClick={() => setChannel(c)} style={{ ...raj }}>
            <Hash size={13} /> {c}
          </button>
        ))}
        <div className="cm-send">
          <span className="ap-label" style={{ ...mono }}>
            SEND A MESSAGE
          </span>
          <input className="ap-input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="To (person or #channel)" style={{ ...raj }} />
          <textarea className="ap-textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" style={{ ...raj }} />
          <Btn small tone="green" disabled={!!busy || !to.trim() || !text.trim()} onClick={() => void send()}>
            <Send size={13} /> SEND
          </Btn>
        </div>
      </aside>
      <section className="ap-col pad">
        <Err text={error} />
        {busy === 'list' && <Spin label="READING YOUR MESSAGES" />}
        {shown.length > 0 ? (
          <div className="cm-feed">
            {shown.map((m, i) => (
              <div key={i} className="cm-msg">
                <span className="cm-av" style={{ ...raj }}>
                  {m.from.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <b style={{ ...raj }}>{m.from}</b>
                  <small style={{ ...mono }}>
                    {m.channel && `#${m.channel} · `}
                    {m.date}
                  </small>
                  <p style={{ ...raj }}>{m.text}</p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          !busy && (note ? <Markdown text={note} /> : <Empty icon={<MessageCircle size={22} />} title="No messages yet" sub="Comms reads through MERV's connectors, such as Slack." />)
        )}
        {answer && (
          <div className="ap-answer">
            <Markdown text={answer} />
          </div>
        )}
        <AskBox placeholder="Ask about your messages: what did I miss? summarise #general…" onAsk={(q) => void ask(q)} busy={busy === 'ask'} />
        <div className="ap-row wrap">
          {['What did I miss today?', 'Anything urgent?', 'Who is waiting on a reply from me?'].map((c) => (
            <Btn key={c} small tone="ghost" disabled={!!busy} onClick={() => void ask(c)}>
              <Sparkles size={12} /> {c}
            </Btn>
          ))}
        </div>
      </section>
    </div>
  )
}
