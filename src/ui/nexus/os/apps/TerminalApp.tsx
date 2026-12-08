import { useEffect, useRef, useState } from 'react'
import { Plug, PlugZap, RefreshCw, Terminal as TermIcon } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { net, type NetDevice } from '../../../../lib/network'
import { usePhone } from '../../data'
import { mono, raj } from '../../theme'
import { bridgeWs, get, post } from '../api'
import { Bar, Btn, Empty, Err, Spin, useLoad } from '../ui'
import type { AppProps } from '../registry'

type Ticket = { ticket: string; device: string; user: string; platform: string | null }
type Targets = { writes: boolean; core: boolean; apps: { id: string; name: string; platform: string | null; allowed: boolean }[] }
/** Somewhere a shell can open: MERV Core, a computer with the MERV app, or one enrolled for SSH. */
type Target = { id: string; name: string; kind: 'core' | 'app' | 'ssh'; detail: string; ready: boolean; why?: string }

/** Keys a phone keyboard doesn't have. */
const KEYS: [string, string][] = [
  ['ESC', '\x1b'],
  ['TAB', '\t'],
  ['CTRL-C', '\x03'],
  ['CTRL-D', '\x04'],
  ['CTRL-L', '\x0c'],
  ['↑', '\x1b[A'],
  ['↓', '\x1b[B'],
  ['←', '\x1b[D'],
  ['→', '\x1b[C'],
  ['|', '|'],
  ['~', '~'],
  ['/', '/'],
]

/**
 * A shell, typed into here (bridge/terminal.mjs): on MERV Core itself, on a
 * computer with the MERV app open whose owner turned the Terminal on there,
 * or on a computer enrolled with SSH and command access. Only while the Core
 * allows actions.
 */
export default function TerminalApp({ arg }: AppProps) {
  const phone = usePhone()
  const state = useLoad(() => net.state(), [])
  const where = useLoad(() => get<Targets>('/net/terminals').catch(() => null), [])
  const usable: Target[] = [
    ...(where.data?.core ? [{ id: 'core', name: 'MERV Core', kind: 'core' as const, detail: 'this server', ready: true }] : []),
    ...(where.data?.apps ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      kind: 'app' as const,
      detail: 'MERV app',
      ready: a.allowed,
      why: a.allowed ? undefined : `The Terminal is off on ${a.name}. Turn it on there: MERV tray menu → Let MERV open a terminal here.`,
    })),
    ...(state.data?.devices ?? [])
      .filter((d: NetDevice) => d.enrolled?.ssh && d.enrolled.allowCommands)
      .map((d: NetDevice) => ({ id: d.id, name: d.name, kind: 'ssh' as const, detail: `ssh · ${d.enrolled?.ssh?.user ?? ''}${d.status === 'online' ? '' : ' (offline)'}`, ready: true })),
  ]
  const [pick, setPick] = useState<string>('')
  const [live, setLive] = useState<Ticket | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ended, setEnded] = useState<string | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const sock = useRef<WebSocket | null>(null)
  const term = useRef<Terminal | null>(null)

  // "Open the terminal on the server": the device MERV was asked for.
  useEffect(() => {
    if (!usable.length || pick) return
    const want = String(arg ?? '').toLowerCase()
    const d = (want && usable.find((x) => x.name.toLowerCase().includes(want))) || usable[0]
    setPick(d.id)
  }, [usable, arg, pick])

  async function connect(d: Target) {
    setBusy(true)
    setError(null)
    setEnded(null)
    try {
      const t = new Terminal({
        fontFamily: "'Share Tech Mono', 'JetBrains Mono', monospace",
        fontSize: phone ? 12 : 14,
        cursorBlink: true,
        allowProposedApi: false,
        theme: { background: '#00060f', foreground: '#cfe9ee', cursor: '#00f5ff', selectionBackground: '#00f5ff44', cyan: '#00f5ff', blue: '#0ea5e9', magenta: '#a855f7', green: '#22c55e', yellow: '#f59e0b', red: '#ef4444' },
      })
      const fit = new FitAddon()
      t.loadAddon(fit)
      if (!host.current) throw new Error('no terminal area')
      host.current.innerHTML = ''
      t.open(host.current)
      fit.fit()
      const tk = await post<Ticket>('/net/terminal', { id: d.id, cols: t.cols, rows: t.rows })
      const ws = new WebSocket(bridgeWs(`/term?ticket=${encodeURIComponent(tk.ticket)}`))
      ws.onmessage = (e) => t.write(typeof e.data === 'string' ? e.data : '')
      ws.onclose = (e) => {
        setEnded(e.reason || 'The terminal closed.')
        setLive(null)
      }
      t.onData((data) => ws.readyState === 1 && ws.send(JSON.stringify({ d: data })))
      t.focus()
      term.current?.dispose()
      term.current = t
      sock.current?.close()
      sock.current = ws
      setLive(tk)
      // The window can be resized: the text reflows; the shell keeps the size
      // it started with (reconnect to take the new one).
      const ro = new ResizeObserver(() => {
        try {
          fit.fit()
        } catch {
          /* closed */
        }
      })
      ro.observe(host.current)
      ws.addEventListener('close', () => ro.disconnect())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function disconnect() {
    sock.current?.close()
    sock.current = null
  }

  useEffect(
    () => () => {
      sock.current?.close()
      term.current?.dispose()
    },
    [],
  )

  const send = (s: string) => {
    if (sock.current?.readyState === 1) sock.current.send(JSON.stringify({ d: s }))
    term.current?.focus()
  }

  if (state.loading && !state.data && where.loading) return <Spin label="READING THE NETWORK" />
  const writes = where.data?.writes ?? state.data?.writes
  const reload = () => {
    state.reload()
    where.reload()
  }
  const chosen = usable.find((d) => d.id === pick)

  return (
    <div className="ap-col">
      <Bar>
        <TermIcon size={14} style={{ color: '#00f5ff' }} />
        <select value={pick} onChange={(e) => setPick(e.target.value)} disabled={Boolean(live)} style={{ ...raj }}>
          {usable.length === 0 && <option value="">No computers with a terminal</option>}
          {usable.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.detail}
              {d.ready ? '' : ' (terminal off)'}
            </option>
          ))}
        </select>
        {live ? (
          <Btn tone="red" onClick={disconnect}>
            <PlugZap size={13} /> DISCONNECT
          </Btn>
        ) : (
          <Btn onClick={() => chosen && void connect(chosen)} disabled={!chosen || busy || !writes || !chosen.ready}>
            <Plug size={13} /> {busy ? 'CONNECTING…' : 'CONNECT'}
          </Btn>
        )}
        <Btn tone="ghost" small onClick={reload} title="Refresh">
          <RefreshCw size={13} />
        </Btn>
        {live && (
          <span className="ap-live-tag" style={{ ...mono }}>
            ● {live.user}@{live.device}
          </span>
        )}
      </Bar>
      <Err text={error || (chosen && !chosen.ready && chosen.why) || state.error} />
      {!writes && (
        <Err text="The Terminal needs actions on. On the Core: merv-core actions on" />
      )}
      {usable.length === 0 && !live && (
        <Empty icon={<TermIcon size={30} />} title="No computer has a terminal yet" sub="ON THE CORE: merv-core enroll office-pc 192.168.1.25 --platform windows --ssh admin">
          <small style={{ ...raj, opacity: 0.6, maxWidth: 420, textAlign: 'center' }}>
            A terminal opens on MERV Core, on computers with the MERV app (turn it on in their tray menu), and on computers enrolled with SSH and command access. Every session is in the audit log (who and when; never what is typed).
          </small>
        </Empty>
      )}
      <div className="ap-term" ref={host} style={{ display: live || ended ? 'block' : 'none' }} />
      {ended && !live && (
        <div className="ap-note" style={{ ...mono }}>
          {ended} <button onClick={() => chosen && void connect(chosen)}>RECONNECT</button>
        </div>
      )}
      {phone && live && (
        <div className="ap-keys">
          {KEYS.map(([label, seq]) => (
            <button key={label} onClick={() => send(seq)} style={{ ...mono }}>
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
