import { NONE } from './common'
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../../store'
import { AGENTS, agentFor } from '../../lib/agents'
import { api, type Memory, type Task, type Workflow } from '../../lib/dash'
import { say } from '../../lib/actions'
import { Icon } from './Icon'
import { Modal, Panel, ago, fromLocal, hhmm, localIn, useNow, until } from './common'
import { Constellation, FeedRow, ProviderGrid } from './CommandCenter'

/** Wraps an async action and reports failures where the user will see them. */
function useAct() {
  const setError = useStore((s) => s.setError)
  return (p: Promise<unknown>) => p.catch((e: Error) => setError(e.message))
}

export function Page({ title, sub, children, actions }: { title: string; sub?: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <div className="page-actions">{actions}</div>
      </header>
      <div className="page-body">{children}</div>
    </div>
  )
}

/* -------------------------------------------------------------------- tasks */

export function NewTaskModal({ onClose }: { onClose: () => void }) {
  const act = useAct()
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const [priority, setPriority] = useState<Task['priority']>('normal')
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    void act(api.addTask(title, fromLocal(due), priority)).then(onClose)
  }
  return (
    <Modal title="New Task" onClose={onClose}>
      <form className="dform" onSubmit={submit}>
        <label>
          Task
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Review the quarterly report" />
        </label>
        <div className="row">
          <label>
            Due
            <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <label>
            Priority
            <select value={priority} onChange={(e) => setPriority(e.target.value as Task['priority'])}>
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
            </select>
          </label>
        </div>
        <button className="btn-primary" type="submit">
          <Icon name="plus" /> Add Task
        </button>
      </form>
    </Modal>
  )
}

function TaskRow({ t, now }: { t: Task; now: number }) {
  const act = useAct()
  const overdue = !t.done && t.due && Date.parse(t.due) < now
  return (
    <li className={`trow ${t.done ? 'done' : ''} ${overdue ? 'overdue' : ''} pr-${t.priority}`}>
      <button className="tcheck" onClick={() => void act(api.setDone(t.id, !t.done))} aria-label="Toggle done">
        {t.done && <Icon name="check" size={13} />}
      </button>
      <span className="tmain">
        <b>{t.title}</b>
        <small>
          {t.due ? `${overdue ? 'Overdue · ' : 'Due '}${new Date(t.due).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : 'No due date'}
          {t.priority !== 'normal' && ` · ${t.priority} priority`}
        </small>
      </span>
      <button className="dicon" onClick={() => void act(api.removeTask(t.id))} aria-label="Delete">
        <Icon name="trash" size={14} />
      </button>
    </li>
  )
}

export function TasksView() {
  const tasks = useStore((s) => s.dash?.tasks ?? NONE)
  const now = useNow(30_000)
  const [adding, setAdding] = useState(false)
  const open = tasks.filter((t) => !t.done).sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9'))
  const done = tasks.filter((t) => t.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))
  return (
    <Page
      title="Tasks"
      sub="Your task board. MERV can add and complete these by voice — “remind me to call the bank tomorrow at nine”."
      actions={
        <button className="btn-primary" onClick={() => setAdding(true)}>
          <Icon name="plus" /> New Task
        </button>
      }
    >
      <div className="cols2">
        <Panel title={`Open · ${open.length}`}>
          <ul className="tlist">
            {open.map((t) => (
              <TaskRow key={t.id} t={t} now={now} />
            ))}
            {!open.length && <li className="empty">Nothing open. Clear skies.</li>}
          </ul>
        </Panel>
        <Panel title={`Done · ${done.length}`}>
          <ul className="tlist">
            {done.slice(0, 50).map((t) => (
              <TaskRow key={t.id} t={t} now={now} />
            ))}
            {!done.length && <li className="empty">Completed tasks land here.</li>}
          </ul>
        </Panel>
      </div>
      {adding && <NewTaskModal onClose={() => setAdding(false)} />}
    </Page>
  )
}

/* ----------------------------------------------------------------- calendar */

export function CalendarView() {
  const act = useAct()
  const schedule = useStore((s) => s.dash?.schedule ?? NONE)
  const now = useNow(30_000)
  const [title, setTitle] = useState('')
  const [start, setStart] = useState(localIn(60))
  const [mins, setMins] = useState(30)
  const days = useMemo(() => {
    const d0 = new Date(now)
    d0.setHours(0, 0, 0, 0)
    return Array.from({ length: 7 }, (_, i) => {
      const a = d0.getTime() + i * 86400000
      return { at: a, items: schedule.filter((e) => Date.parse(e.start) >= a && Date.parse(e.start) < a + 86400000) }
    })
  }, [schedule, now])
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    const s = fromLocal(start)
    if (!title.trim() || !s) return
    void act(api.addEvent(title, s, new Date(Date.parse(s) + mins * 60000).toISOString())).then(() => setTitle(''))
  }
  return (
    <Page title="Calendar" sub="The mission timeline for the next seven days. Say “block out two hours tomorrow morning for writing”.">
      <form className="dform inline" onSubmit={add}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Event title" />
        <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        <select value={mins} onChange={(e) => setMins(Number(e.target.value))}>
          {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => (
            <option key={m} value={m}>
              {m < 60 ? `${m} min` : `${m / 60} h`}
            </option>
          ))}
        </select>
        <button className="btn-primary" type="submit">
          <Icon name="plus" /> Add
        </button>
      </form>
      <div className="week">
        {days.map((d) => (
          <Panel key={d.at} title={new Date(d.at).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}>
            <ul className="tl">
              {d.items.map((e) => (
                <li key={e.id} className={until(e.start, e.end, now) === 'Done' ? 'done' : ''}>
                  <time>{hhmm(e.start)}</time>
                  <span className="tl-dot" />
                  <span className="tl-main">
                    <b>{e.title}</b>
                    <small>
                      {hhmm(e.start)}–{hhmm(e.end)}
                    </small>
                  </span>
                  <button className="dicon" onClick={() => void act(api.removeEvent(e.id))} aria-label="Delete">
                    <Icon name="trash" size={13} />
                  </button>
                </li>
              ))}
              {!d.items.length && <li className="empty">Free</li>}
            </ul>
          </Panel>
        ))}
      </div>
    </Page>
  )
}

/* ------------------------------------------------------------------- memory */

export function MemoryView() {
  const act = useAct()
  const rev = useStore((s) => s.dash?.revision)
  const [q, setQ] = useState('')
  const [items, setItems] = useState<Memory[]>([])
  const [text, setText] = useState('')
  useEffect(() => {
    const id = setTimeout(() => void api.searchMemory(q).then(setItems).catch(() => {}), 200)
    return () => clearTimeout(id)
  }, [q, rev])
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    void act(api.remember(text)).then(() => setText(''))
  }
  return (
    <Page title="Memory" sub="Long-term facts MERV keeps about you, stored on this machine. Say “remember that…” or “forget that…”.">
      <div className="cols2 mem-page">
        <Panel title="Memory Map">
          <Constellation ids={items.map((m) => m.id)} w={480} h={260} />
        </Panel>
        <Panel title="Add a memory">
          <form className="dform" onSubmit={add}>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="e.g. I prefer meetings after 10am." />
            <button className="btn-primary" type="submit">
              <Icon name="plus" /> Remember
            </button>
          </form>
        </Panel>
      </div>
      <Panel title={`Stored · ${items.length}`} right={<input className="dsearch" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memory…" />}>
        <ul className="mlist">
          {items.map((m) => (
            <li key={m.id}>
              <span>
                {m.text}
                <small>
                  {ago(m.at)}
                  {m.tags.length ? ` · ${m.tags.join(', ')}` : ''}
                </small>
              </span>
              <button className="dicon" onClick={() => void act(api.forget(m.id))} aria-label="Forget">
                <Icon name="trash" size={14} />
              </button>
            </li>
          ))}
          {!items.length && <li className="empty">{q ? 'No match.' : 'No memories yet.'}</li>}
        </ul>
      </Panel>
    </Page>
  )
}

/* ------------------------------------------------------------ conversations */

export function ConversationsView() {
  const turns = useStore((s) => s.turns)
  const [text, setText] = useState('')
  const send = (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    say(text.trim())
    setText('')
  }
  return (
    <Page title="Conversations" sub="This session’s exchange with MERV. Type here or just talk.">
      <Panel className="convo-panel">
        <ul className="convo">
          {turns.map((t) => (
            <li key={t.id} className={`msg ${t.role}`}>
              <b>{t.role === 'user' ? 'YOU' : 'MERV'}</b>
              <p>{t.text || '…'}</p>
            </li>
          ))}
          {!turns.length && <li className="empty">No conversation yet. Say “Hey MERV”.</li>}
        </ul>
        <form className="dform inline" onSubmit={send}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message MERV…" />
          <button className="btn-primary" type="submit">
            <Icon name="play" /> Send
          </button>
        </form>
      </Panel>
    </Page>
  )
}

/* ------------------------------------------------------------ knowledge base */

export function KnowledgeView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.knowledge>> | null>(null)
  const [err, setErr] = useState('')
  const load = () =>
    api
      .knowledge()
      .then(setData)
      .catch((e: Error) => setErr(e.message))
  useEffect(() => {
    void load()
  }, [])
  const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)
  return (
    <Page
      title="Knowledge Base"
      sub="Files MERV may read: its workspace plus any folders in MERV_FILE_ROOTS. Drop documents into the workspace to make them available."
      actions={
        <button className="btn" onClick={() => void load()}>
          Refresh
        </button>
      }
    >
      {err && <div className="empty">{err}</div>}
      {data && (
        <>
          <div className="roots">
            {data.roots.map((r) => (
              <code key={r}>
                <Icon name="folder" size={13} /> {r}
              </code>
            ))}
          </div>
          <Panel title={`Files · ${data.items.length}`}>
            <ul className="flist">
              {data.items.map((f) => (
                <li key={f.path}>
                  <Icon name={f.dir ? 'folder' : 'file'} size={15} />
                  <span>
                    <b>{f.name}</b>
                    <small>
                      {f.dir ? 'folder' : kb(f.size)} · {ago(f.modified)}
                    </small>
                  </span>
                  <button className="chip-btn" onClick={() => say(`${f.dir ? 'Look through the folder' : 'Read the file'} ${f.path} and summarise it for me.`)}>
                    Ask MERV
                  </button>
                </li>
              ))}
              {!data.items.length && <li className="empty">The workspace is empty.</li>}
            </ul>
          </Panel>
        </>
      )}
    </Page>
  )
}

/* ------------------------------------------------------------ tools & skills */

const ENV_HINTS: Record<string, string> = {
  claude: 'sign in once with `claude` (your Claude subscription), or set ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY or an openrouter MCP server',
  ollama: 'run `ollama serve` (OLLAMA_HOST to change)',
  'claude-code': 'install Claude Code and run `claude` once to log in',
  cursor: 'install Cursor',
  copilot: 'install GitHub Copilot',
}

export function ToolsView() {
  const connected = useStore((s) => s.connected)
  const d = useStore((s) => s.dash)
  const cfg = d?.config
  return (
    <Page title="Tools & Skills" sub="What MERV can reach, and how the bridge is configured.">
      <div className="cols2">
        <Panel title="Brain">
          <dl className="kv">
            <dt>Model</dt>
            <dd>{cfg?.model ?? '—'}</dd>
            <dt>Effort</dt>
            <dd>{cfg?.effort ?? '—'}</dd>
            <dt>Writes</dt>
            <dd className={cfg?.writes ? 'tone-warn' : 'tone-ok'}>{cfg ? (cfg.writes ? 'ENABLED' : 'Read-only') : '—'}</dd>
            <dt>Voice</dt>
            <dd>{cfg?.voice ?? '—'}</dd>
            <dt>Account connectors</dt>
            <dd>{cfg ? (cfg.accountConnectors ? 'On' : 'Off') : '—'}</dd>
            <dt>Disabled</dt>
            <dd>{cfg?.disabled.join(', ') || 'none'}</dd>
            <dt>Data folder</dt>
            <dd>
              <code>{cfg?.home ?? '—'}</code>
            </dd>
          </dl>
        </Panel>
        <Panel title={`MCP Servers · ${connected.length}`}>
          <ul className="chips">
            {connected.map((c) => (
              <li key={c}>{c}</li>
            ))}
            {!connected.length && <li className="empty">None reported yet — they appear after MERV initialises.</li>}
          </ul>
          <p className="note">
            Built in: <code>merv</code> (blades), <code>merv_ui</code> (interface), <code>merv_dash</code> (tasks, schedule, memory), <code>merv_chrome</code> (your browser), <code>merv_eyes</code> (camera). Plus Read, Grep, Glob, WebSearch, WebFetch
            {cfg?.writes ? ', Bash, Write, Edit' : ''}.
          </p>
        </Panel>
      </div>
      <Panel title="LLM Providers">
        <ProviderGrid />
        <ul className="hints">
          {(d?.providers ?? []).filter((p) => !p.ok).map((p) => (
            <li key={p.id}>
              <b>{p.name}</b> — set <code>{ENV_HINTS[p.id]}</code>
            </li>
          ))}
        </ul>
        <p className="note">Detection only checks whether a key is set or a tool is installed. Keys are never sent to the browser. MERV itself thinks with Claude Code.</p>
      </Panel>
    </Page>
  )
}

/* ---------------------------------------------------------------- workflows */

export function WorkflowsView() {
  const act = useAct()
  const workflows = useStore((s) => s.dash?.workflows ?? NONE)
  const [edit, setEdit] = useState<Partial<Workflow> | null>(null)
  return (
    <Page
      title="Workflows"
      sub="Saved instructions you can run with one click. Each one is sent to MERV as a request."
      actions={
        <button className="btn-primary" onClick={() => setEdit({ name: '', prompt: '' })}>
          <Icon name="plus" /> New Workflow
        </button>
      }
    >
      <div className="wf-grid">
        {workflows.map((w) => (
          <Panel key={w.id} title={w.name}>
            <p className="wf-prompt">{w.prompt}</p>
            <div className="wf-actions">
              <button className="btn-primary" onClick={() => say(w.prompt)}>
                <Icon name="play" /> Run
              </button>
              <button className="btn" onClick={() => setEdit(w)}>
                Edit
              </button>
              <button className="dicon" onClick={() => void act(api.removeWorkflow(w.id))} aria-label="Delete">
                <Icon name="trash" size={14} />
              </button>
            </div>
          </Panel>
        ))}
      </div>
      {edit && (
        <Modal title={edit.id ? 'Edit Workflow' : 'New Workflow'} onClose={() => setEdit(null)}>
          <form
            className="dform"
            onSubmit={(e) => {
              e.preventDefault()
              void act(api.saveWorkflow(edit)).then(() => setEdit(null))
            }}
          >
            <label>
              Name
              <input autoFocus value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </label>
            <label>
              Instruction for MERV
              <textarea rows={5} value={edit.prompt ?? ''} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })} />
            </label>
            <button className="btn-primary" type="submit">
              Save
            </button>
          </form>
        </Modal>
      )}
    </Page>
  )
}

/* ------------------------------------------------------------------- agents */

export function AgentsView() {
  const hits = useStore((s) => s.agentHits)
  const activeTool = useStore((s) => s.activeTool)
  const cfg = useStore((s) => s.dash?.config)
  const busy = activeTool ? agentFor(activeTool) : null
  return (
    <Page title="Agents" sub="MERV is one agent with many tools. They are grouped here by the kind of work they do.">
      <div className="wf-grid">
        {AGENTS.map((a) => (
          <Panel key={a.id} title={a.name} right={<span className={busy === a.id ? 'tone-ok small' : 'tone-dim small'}>● {busy === a.id ? 'Active' : 'Standby'}</span>}>
            <div className="agent-card" style={{ ['--ag' as string]: a.colour }}>
              <p>{a.blurb}</p>
              <code>{a.tools}</code>
              {a.id === 'coding' && !cfg?.writes && <p className="note">Read-only: start the bridge with <code>--writes</code> for shell and edits.</p>}
              <b className="agent-big">{hits[a.id]}</b>
              <small>tool calls this session</small>
            </div>
          </Panel>
        ))}
      </div>
    </Page>
  )
}

/* ------------------------------------------------------------- intelligence */

export function IntelView() {
  const act = useAct()
  const feed = useStore((s) => s.dash?.feed ?? NONE)
  return (
    <Page
      title="Intelligence Feed"
      sub="Everything MERV has noticed: tool activity, overdue tasks, upcoming events and system alerts."
      actions={
        <button className="btn" onClick={() => void act(api.clearFeed())}>
          Clear
        </button>
      }
    >
      <Panel>
        <ul className="feed">
          {feed.map((f) => (
            <FeedRow key={f.id} f={f} />
          ))}
          {!feed.length && <li className="empty">Quiet.</li>}
        </ul>
      </Panel>
    </Page>
  )
}
