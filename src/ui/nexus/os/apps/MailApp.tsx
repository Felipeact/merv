import { useEffect, useState } from 'react'
import { Inbox, Mail, PenSquare, RefreshCw, Reply, Search, Send, Sparkles, X } from 'lucide-react'
import { mono, raj } from '../../theme'
import { jsonBlock, os, withoutJson } from '../api'
import { Btn, Empty, Err, Markdown, Spin } from '../ui'
import type { AppProps } from '../registry'

type Msg = { from: string; subject: string; snippet: string; date: string; id: string; unread?: boolean }
type Draft = { to: string; subject: string; body: string }
const CACHE = 'merv.mail.list'

/**
 * Mail, read and written through MERV's email connector (the same one the
 * voice uses), so there is no password here. Nothing is sent unless you
 * press SEND and confirm.
 */
export default function MailApp({ arg, rev }: AppProps) {
  const [list, setList] = useState<Msg[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(CACHE) ?? '[]') as Msg[]
    } catch {
      return []
    }
  })
  const [note, setNote] = useState('')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Msg | null>(null)
  const [body, setBody] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)

  async function fetchList(search = '') {
    setBusy('list')
    setError(null)
    try {
      const ask = search
        ? `Search my email for: ${search}. List up to 25 matching messages, newest first.`
        : 'List the 25 most recent messages in my inbox, newest first.'
      const r = await os.ask(ask, 'mail')
      const items = jsonBlock<Msg[]>(r.text)
      if (!items) {
        setNote(withoutJson(r.text))
        setList([])
      } else {
        setNote(withoutJson(r.text))
        setList(items)
        if (!search) sessionStorage.setItem(CACHE, JSON.stringify(items))
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    if (typeof arg === 'string' && arg.trim()) {
      setQ(arg)
      void fetchList(arg)
    } else if (!list.length) void fetchList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])

  async function read(m: Msg) {
    setOpen(m)
    setBody('')
    setBusy('read')
    setError(null)
    try {
      const r = await os.ask(
        `Open the email with id ${JSON.stringify(m.id)} (from ${m.from}, subject ${JSON.stringify(m.subject)}). Show its full text in markdown, then a one-line summary and any action it asks of me. Do not list other messages.`,
        'mail',
      )
      setBody(withoutJson(r.text))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function write(instruction: string, base: Draft) {
    setBusy('draft')
    setError(null)
    try {
      const r = await os.ask(
        `Write an email for me; do not send or save it. ${instruction}\nCurrent draft: ${JSON.stringify(base)}\nAnswer with only one fenced \`\`\`json block: {"to","subject","body"}.`,
        'mail',
      )
      const d = jsonBlock<Draft>(r.text)
      if (d) setDraft({ to: d.to ?? base.to, subject: d.subject ?? base.subject, body: d.body ?? base.body })
      else setError('MERV did not return a draft. Try again.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function deliver(how: 'send' | 'save') {
    if (!draft) return
    if (how === 'send' && !confirm(`Send this email to ${draft.to}?`)) return
    setBusy(how)
    setError(null)
    try {
      const r = await os.ask(
        how === 'send'
          ? `I am asking you now to SEND this email, exactly as written: ${JSON.stringify(draft)}. Send it and tell me whether it went.`
          : `Save this as a draft in my email, without sending it: ${JSON.stringify(draft)}.`,
        'mail',
      )
      setNote(withoutJson(r.text))
      setDraft(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="ap-split mail">
      <aside className="ap-side">
        <form
          className="ap-search"
          onSubmit={(e) => {
            e.preventDefault()
            void fetchList(q.trim())
          }}
        >
          <Search size={13} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search mail" style={{ ...raj }} />
        </form>
        <div className="ap-row">
          <Btn small tone="ghost" onClick={() => void fetchList(q.trim())} disabled={!!busy} title="Refresh">
            <RefreshCw size={13} className={busy === 'list' ? 'ap-rot' : ''} />
          </Btn>
          <Btn small tone="purple" onClick={() => setDraft({ to: '', subject: '', body: '' })}>
            <PenSquare size={13} /> COMPOSE
          </Btn>
        </div>
        {busy === 'list' && <Spin label="READING YOUR INBOX" />}
        <div className="ml-list">
          {list.map((m) => (
            <button key={m.id} className={`ml-item ${m.unread ? 'unread' : ''} ${open?.id === m.id ? 'on' : ''}`} onClick={() => void read(m)}>
              <b style={{ ...raj }}>{m.from}</b>
              <small style={{ ...mono }}>{m.date}</small>
              <span style={{ ...raj }}>{m.subject}</span>
              <em style={{ ...raj }}>{m.snippet}</em>
            </button>
          ))}
        </div>
        {!busy && !list.length && note && (
          <div className="ap-note">
            <Markdown text={note} />
          </div>
        )}
      </aside>
      <section className="ap-col pad">
        <Err text={error} />
        {draft ? (
          <div className="ml-compose">
            <div className="ap-row">
              <b style={{ ...raj }}>New message</b>
              <span style={{ flex: 1 }} />
              <button className="ap-x" onClick={() => setDraft(null)} aria-label="Discard">
                <X size={14} />
              </button>
            </div>
            <input className="ap-input" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} placeholder="To" style={{ ...raj }} />
            <input className="ap-input" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} placeholder="Subject" style={{ ...raj }} />
            <textarea className="ap-textarea" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder="Write, or tell MERV what to say and press WRITE IT" rows={10} style={{ ...raj }} />
            <div className="ap-row wrap">
              <Btn small tone="purple" disabled={!!busy} onClick={() => void write(draft.body ? `Turn my notes into a clear, friendly email: ${draft.body}` : 'Write it from the subject.', draft)}>
                <Sparkles size={13} /> WRITE IT
              </Btn>
              <Btn small tone="ghost" disabled={!!busy || !draft.body} onClick={() => void write('Make it shorter and clearer.', draft)}>
                SHORTER
              </Btn>
              <Btn small tone="ghost" disabled={!!busy || !draft.body} onClick={() => void write('Make it more formal.', draft)}>
                FORMAL
              </Btn>
              <span style={{ flex: 1 }} />
              <Btn small tone="ghost" disabled={!!busy || !draft.body} onClick={() => void deliver('save')}>
                SAVE DRAFT
              </Btn>
              <Btn small tone="green" disabled={!!busy || !draft.to || !draft.body} onClick={() => void deliver('send')}>
                <Send size={13} /> SEND
              </Btn>
            </div>
            {busy && busy !== 'list' && <Spin label={busy === 'send' ? 'SENDING' : 'WRITING'} />}
          </div>
        ) : open ? (
          <div className="ml-read">
            <h3 style={{ ...raj }}>{open.subject}</h3>
            <small style={{ ...mono }}>
              {open.from} · {open.date}
            </small>
            {busy === 'read' ? <Spin label="OPENING" /> : <Markdown text={body} />}
            <div className="ap-row">
              <Btn small tone="purple" disabled={!!busy} onClick={() => setDraft({ to: open.from, subject: `Re: ${open.subject}`, body: '' })}>
                <Reply size={13} /> REPLY
              </Btn>
              <Btn
                small
                tone="ghost"
                disabled={!!busy || !body}
                onClick={() => void write(`Draft a reply to this email: ${body.slice(0, 4000)}`, { to: open.from, subject: `Re: ${open.subject}`, body: '' })}
              >
                <Sparkles size={13} /> DRAFT A REPLY
              </Btn>
            </div>
          </div>
        ) : note && list.length ? (
          <Markdown text={note} />
        ) : (
          <Empty icon={busy === 'list' ? <Inbox size={22} /> : <Mail size={22} />} title="Pick a message" sub="Mail comes through MERV's email connector. If none is connected, MERV will say how to add one." />
        )}
      </section>
    </div>
  )
}
