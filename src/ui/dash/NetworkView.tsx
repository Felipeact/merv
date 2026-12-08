import { useCallback, useEffect, useMemo, useState } from 'react'
import { useStore } from '../../store'
import { net, type Access, type AuditEvent, type NetDevice, type NetState } from '../../lib/network'
import { RemoteDesktop } from '../RemoteDesktop'
import { Icon } from './Icon'
import { Panel, ago, useNow } from './common'
import { Page } from './Views'

/**
 * Network & Devices: everything on the user's own networks (LAN, VPN,
 * Tailscale), the computers the administrator enrolled, and the MERV apps,
 * in one list — with what MERV can and cannot do with each kept visibly
 * apart. Being on the list never means MERV may control a device.
 *
 * The page enrolls nothing: that stays with the administrator on the Core
 * (merv-core enroll), and the page shows the command. Commands and taking
 * control of a remote desktop follow MERV's own rule: only with actions on.
 */

const POLL_MS = 5000

const ACCESS: Record<Access, { label: string; short: string; tone: string; rank: number }> = {
  'merv-app': { label: 'MERV app open', short: 'MERV APP', tone: 'ok', rank: 0 },
  verified: { label: 'Enrolled, access verified', short: 'VERIFIED', tone: 'ok', rank: 1 },
  enrolled: { label: 'Enrolled, not yet verified', short: 'ENROLLED', tone: 'c', rank: 2 },
  service: { label: 'Remote service found, not enrolled', short: 'SERVICE', tone: 'warn', rank: 3 },
  discovered: { label: 'Seen on the network only', short: 'SEEN', tone: 'dim', rank: 4 },
}

const SERVICE_NAME: Record<string, string> = { ssh: 'SSH', windowsOpenSSH: 'Windows OpenSSH', rdp: 'RDP', vnc: 'VNC', vpn: 'VPN ranges' }

const OS: Record<string, string> = { windows: 'Windows', mac: 'Mac', linux: 'Linux', ios: 'iPhone/iPad', android: 'Android' }
const KIND: Record<string, string> = { phone: 'Phone or tablet?', printer: 'Printer?', speaker: 'Speaker?', 'tv or speaker': 'TV or speaker?', router: 'Router?', computer: 'Computer?' }
const osOf = (d: NetDevice) =>
  d.platform ? `${OS[d.platform] ?? d.platform}${d.platformVerified ? '' : '?'}` : d.kind ? (KIND[d.kind] ?? `${d.kind}?`) : 'Unknown device'
const mainAddress = (d: NetDevice) => d.addresses.find((a) => !a.includes(':')) ?? d.addresses[0] ?? '—'

type Filter = 'all' | 'control' | 'managed' | 'service' | 'seen'
const FILTERS: { id: Filter; label: string; test: (d: NetDevice) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'control', label: 'MERV app', test: (d) => d.access === 'merv-app' },
  { id: 'managed', label: 'Managed', test: (d) => d.access === 'verified' || d.access === 'enrolled' },
  { id: 'service', label: 'Not enrolled', test: (d) => d.access === 'service' },
  { id: 'seen', label: 'Seen only', test: (d) => d.access === 'discovered' },
]

function useNetwork() {
  const [state, setState] = useState<NetState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      setState(await net.state())
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      await load()
      if (!gone) timer = setTimeout(tick, POLL_MS)
    }
    void tick()
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [load])
  return { state, setState, error, reload: load }
}

function AccessBadge({ access }: { access: Access }) {
  const a = ACCESS[access]
  return (
    <span className={`net-badge t-${a.tone}`} title={a.label}>
      {a.short}
    </span>
  )
}

function StatusDot({ status }: { status: NetDevice['status'] }) {
  return <i className={`net-dot s-${status}`} title={status} />
}

function DeviceRow({ d, selected, onSelect, live }: { d: NetDevice; selected: boolean; onSelect: () => void; live: boolean }) {
  return (
    <li className={`net-row ${selected ? 'on' : ''}`} onClick={onSelect}>
      <StatusDot status={d.status} />
      <span className="net-main">
        <b>
          {d.name}
          {d.self && <em> · this Core</em>}
        </b>
        <small>
          {osOf(d)} · {mainAddress(d)}
          {d.networks.length ? ` · ${d.networks.join(' + ')}` : ''}
        </small>
      </span>
      <span className="net-protos">
        {live && <span className="net-proto live">LIVE</span>}
        {d.protocols.map((p) => (
          <span key={p} className="net-proto">
            {p.toUpperCase()}
          </span>
        ))}
      </span>
      <AccessBadge access={d.access} />
    </li>
  )
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="net-fact">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** What the administrator types on the Core to enroll this device. */
function enrollCommand(d: NetDevice) {
  const name = (d.hostname ?? d.name).split('.')[0].replace(/[^A-Za-z0-9._-]/g, '-') || 'computer'
  const addr = d.addresses.find((a) => a.startsWith('100.')) ?? mainAddress(d)
  const platform = d.platform && ['windows', 'linux', 'mac'].includes(d.platform) ? d.platform : 'windows'
  const via = [
    d.protocols.includes('ssh') ? '--ssh USER' : null,
    d.protocols.includes('rdp') ? '--rdp --rdp-user USER' : null,
    d.protocols.includes('vnc') ? '--vnc' : null,
  ].filter(Boolean)
  return `merv-core enroll ${name} ${addr} --platform ${platform} ${via.length ? via.join(' ') : '--ssh USER'}`
}

function Detail({ d, state, onChanged }: { d: NetDevice; state: NetState; onChanged: () => void }) {
  const setError = useStore((s) => s.setError)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [view, setView] = useState<{ ticket: string; control: boolean; protocol: string } | null>(null)
  const sessions = state.sessions.filter((s) => s.deviceId === d.id && s.status !== 'closed')
  const desktop = state.desktops.find((x) => x.deviceId === d.id)
  const c = d.capabilities
  const e = d.enrolled
  const canDesktop = c.remoteDesktop && !d.mervApp

  // A different device: start clean.
  useEffect(() => {
    setNote(null)
    setView(null)
  }, [d.id])

  const run = async (what: string, fn: () => Promise<string | void>) => {
    setBusy(what)
    try {
      const msg = await fn()
      if (msg) setNote(msg)
      onChanged()
    } catch (err) {
      setNote(null)
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const check = () =>
    run('check', async () => {
      const r = await net.check(d.id)
      const svc = r.probes.map((p) => `${p.address}: ${p.services.length ? p.services.map((s) => s.toUpperCase()).join(', ') : 'nothing answered'}`)
      const ssh = r.ssh ? (r.ssh.ok ? 'SSH sign-in works (key and host identity checked).' : `SSH sign-in failed: ${r.ssh.error}`) : ''
      return [...svc, ssh].filter(Boolean).join('\n') || 'No address to check.'
    })
  const metrics = () => run('metrics', async () => (await net.metrics(d.id)).summary)
  const connectSsh = () =>
    run('ssh', async () => {
      const r = await net.connect(d.id, 'ssh')
      return `${r.reused ? 'Already connected' : 'Connected'} over SSH (session ${r.session.id}).`
    })
  const openView = (control: boolean) =>
    run('view', async () => {
      const r = await net.view(d.id, control)
      setView({ ticket: r.ticket, control: r.control, protocol: r.protocol })
      return r.warning ? `Note: ${r.warning}` : undefined
    })
  const disconnect = () =>
    run('disconnect', async () => {
      setView(null)
      const r = await net.disconnect(d.id)
      return `Disconnected (${r.closed.join(' and ')}).`
    })

  return (
    <Panel
      title={
        <>
          <StatusDot status={d.status} /> {d.name}
        </>
      }
      right={<AccessBadge access={d.access} />}
      className="net-detail"
    >
      <dl className="net-facts">
        <Fact k="Status">
          {d.status} · last seen {d.lastSeen ? ago(d.lastSeen) : 'never'}
        </Fact>
        <Fact k="OS">
          {osOf(d)}
          {!d.platformVerified && <small> (estimated until MERV signs in or its app connects)</small>}
        </Fact>
        <Fact k="Addresses">{d.addresses.join(', ') || '—'}</Fact>
        {(d.hostname || d.mac) && (
          <Fact k="Identity">
            {[d.hostname, d.mac && `MAC ${d.mac}`].filter(Boolean).join(' · ')}
          </Fact>
        )}
        <Fact k="Seen through">
          {d.sources.join(', ')}
          {d.tailscale && ` (Tailscale: ${d.tailscale.name}, ${d.tailscale.online ? 'online' : 'offline'})`}
        </Fact>
        <Fact k="Services">{d.protocols.length ? d.protocols.map((p) => p.toUpperCase()).join(', ') : 'none found'}</Fact>
        <Fact k="Access">{ACCESS[d.access].label}</Fact>
        {e && (
          <Fact k="Enrolled">
            as {e.name} → {e.host}
            {e.ssh && ` · SSH ${e.ssh.user}@${e.ssh.port}`}
            {e.rdp && ` · RDP ${e.rdp.user ?? '?'}@${e.rdp.port}${e.rdp.certificatePinned ? ' (certificate pinned)' : ' (no certificate pinned!)'}`}
            {e.vnc && ` · VNC ${e.vnc.port}`}
            {e.enrolledAt && ` · since ${e.enrolledAt.slice(0, 10)}`}
            {!e.allowCommands && ' · no commands'}
          </Fact>
        )}
      </dl>

      <div className="net-caps">
        {[
          ['Apps & camera', c.apps],
          ['Screenshots', c.screenshot],
          ['Remote desktop', c.remoteDesktop],
          ['Mouse & keyboard', c.inputControl && state.writes],
          ['Terminal', c.terminal],
          ['Metrics', c.metrics],
        ].map(([label, on]) => (
          <span key={label as string} className={`net-cap ${on ? 'yes' : 'no'}`}>
            <Icon name={on ? 'check' : 'close'} size={11} /> {label}
          </span>
        ))}
      </div>

      {!e && !d.mervApp && (
        <div className="net-hint">
          <Icon name="shield" size={14} />
          <span>
            {d.protocols.length
              ? 'MERV may not control this device: it is not enrolled. To manage it, the administrator enrolls it on the Core:'
              : 'No remote-access service answered. Turn on its SSH server or Remote Desktop, then the administrator enrolls it on the Core:'}
            <code>{enrollCommand(d)}</code>
          </span>
        </div>
      )}
      {d.mervApp && (
        <div className="net-hint">
          <Icon name="info" size={14} />
          <span>The MERV app is open on it: apps, screenshots, camera and live view work by voice (“show me what {d.name} is doing”).</span>
        </div>
      )}

      <div className="net-actions">
        <button className="btn" disabled={!!busy || d.self} onClick={() => void check()}>
          <Icon name="target" size={14} /> {busy === 'check' ? 'Checking…' : 'Check now'}
        </button>
        {c.metrics && (
          <button className="btn" disabled={!!busy} onClick={() => void metrics()}>
            <Icon name="cpu" size={14} /> {busy === 'metrics' ? 'Reading…' : 'Metrics'}
          </button>
        )}
        {c.terminal && (
          <button className="btn" disabled={!!busy} onClick={() => void connectSsh()}>
            <Icon name="code" size={14} /> {busy === 'ssh' ? 'Connecting…' : 'Connect SSH'}
          </button>
        )}
        {canDesktop && (
          <button className="btn-primary" disabled={!!busy} onClick={() => void openView(state.writes)}>
            <Icon name="live" size={14} /> {busy === 'view' ? 'Opening…' : state.writes ? 'Remote desktop' : 'Watch desktop'}
          </button>
        )}
        {(sessions.length > 0 || desktop) && (
          <button className="btn" disabled={!!busy} onClick={() => void disconnect()}>
            <Icon name="close" size={14} /> Disconnect
          </button>
        )}
      </div>

      {note && <pre className="net-note">{note}</pre>}

      {view && (
        <div className="net-desktop" id={`net-desktop-${d.id}`}>
          <RemoteDesktop ticket={view.ticket} control={view.control} />
          <div className="net-desktop-tools">
            <button
              className="dicon box"
              title="Full screen"
              onClick={() => {
                const el = document.getElementById(`net-desktop-${d.id}`)
                if (document.fullscreenElement) void document.exitFullscreen()
                else void el?.requestFullscreen?.()
              }}
            >
              <Icon name="expand" size={14} />
            </button>
            <button className="dicon box" title="Close the view (the session stays until Disconnect or idle)" onClick={() => setView(null)}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>
      )}
      {canDesktop && !state.writes && (
        <p className="net-small">Watching only: taking control of a remote desktop needs MERV's actions on (merv-core actions on).</p>
      )}
    </Panel>
  )
}

const EVENT_LABEL: Record<string, string> = {
  discovery: 'Network scan',
  enrollment: 'Enrolled',
  unenrollment: 'Unenrolled',
  'auth-success': 'Signed in',
  'auth-failure': 'Sign-in refused',
  'connection-failure': 'Connection failed',
  'hostkey-mismatch': 'IDENTITY CHANGED',
  'session-open': 'Session opened',
  'session-end': 'Session closed',
  terminal: 'Command',
  'terminal-result': 'Command finished',
  'terminal-open': 'Terminal opened',
  'terminal-close': 'Terminal closed',
  'desktop-open': 'Remote desktop',
  screenshot: 'Screenshot',
  'remote-input': 'Mouse/keyboard',
  'live-view': 'Live view',
  'credential-change': 'Password changed',
}

function auditDetail(e: AuditEvent): string {
  const bits: string[] = []
  if (e.protocol) bits.push(String(e.protocol).toUpperCase())
  if (e.user) bits.push(String(e.user))
  if (e.command) bits.push(`“${String(e.command).slice(0, 80)}”`)
  if (e.actions) bits.push(String(e.actions))
  if (e.reason) bits.push(String(e.reason))
  if (e.exit !== undefined) bits.push(`exit ${e.exit}`)
  if (e.control !== undefined) bits.push(e.control ? 'with control' : 'view only')
  if (e.devices !== undefined) bits.push(`${e.devices} devices`)
  return bits.join(' · ')
}

function AuditPanel() {
  const [events, setEvents] = useState<AuditEvent[]>([])
  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const r = await net.audit(60)
        if (!gone) setEvents(r.events)
      } catch {
        /* the device list shows connection problems */
      }
      if (!gone) timer = setTimeout(tick, 10_000)
    }
    void tick()
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [])
  return (
    <Panel title="Audit log" className="net-audit">
      <ul className="net-events">
        {events.map((e, i) => (
          <li key={`${e.at}-${i}`} className={/failure|mismatch/.test(e.event) ? 'bad' : ''}>
            <time>{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
            <b>{EVENT_LABEL[e.event] ?? e.event}</b>
            <span>
              {e.device ? `${e.device}${auditDetail(e) ? ' · ' : ''}` : ''}
              {auditDetail(e)}
            </span>
          </li>
        ))}
        {!events.length && <li className="empty">Nothing yet.</li>}
      </ul>
    </Panel>
  )
}

export function NetworkView() {
  const setError = useStore((s) => s.setError)
  const { state, setState, error, reload } = useNetwork()
  const [selected, setSelected] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [scanning, setScanning] = useState<null | 'quick' | 'thorough'>(null)
  useNow(30_000)

  const devices = useMemo(() => state?.devices ?? [], [state])
  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!
    const needle = q.trim().toLowerCase()
    return devices
      .filter(f.test)
      .filter((d) => !needle || [d.name, d.hostname, ...d.addresses, d.mac, d.platform].some((v) => v?.toLowerCase().includes(needle)))
  }, [devices, filter, q])
  const current = devices.find((d) => d.id === selected) ?? null

  const scan = async (thorough: boolean) => {
    setScanning(thorough ? 'thorough' : 'quick')
    try {
      setState(await net.discover(thorough))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setScanning(null)
    }
  }

  const count = (test: (d: NetDevice) => boolean) => devices.filter(test).length
  const open = state?.sessions.filter((s) => s.status !== 'closed') ?? []
  const recent = state?.sessions.filter((s) => s.status === 'closed').slice(-6).reverse() ?? []

  return (
    <Page
      title="Network & Devices"
      sub="Every device on your own networks, and exactly what MERV can do with each. Being found never means being controlled."
      actions={
        <>
          <button className="btn" disabled={!!scanning} onClick={() => void scan(false)}>
            <Icon name="wifi" size={14} /> {scanning === 'quick' ? 'Looking…' : 'Refresh'}
          </button>
          <button className="btn-primary" disabled={!!scanning} onClick={() => void scan(true)} title="Probe every address in the authorized ranges (slower)">
            <Icon name="search" size={14} /> {scanning === 'thorough' ? 'Scanning…' : 'Thorough scan'}
          </button>
        </>
      }
    >
      {error && !state && (
        <Panel>
          <p className="empty">The network list is not available: {error}</p>
        </Panel>
      )}

      <div className="net-stats">
        {[
          ['Devices', devices.length, ''],
          ['Online', count((d) => d.status === 'online'), 'ok'],
          ['MERV app', count((d) => d.access === 'merv-app'), 'ok'],
          ['Managed', count((d) => d.access === 'verified' || d.access === 'enrolled'), 'c'],
          ['Not enrolled', count((d) => d.access === 'service'), 'warn'],
          ['Open sessions', open.length, open.length ? 'live' : ''],
        ].map(([label, n, tone]) => (
          <div key={label as string} className={`net-stat t-${tone}`}>
            <b>{n}</b>
            <small>{label}</small>
          </div>
        ))}
      </div>

      <div className="net-grid">
        <Panel
          title={`Devices · ${shown.length}`}
          right={<small className="net-small">{state?.at ? `updated ${ago(state.at)}` : ''}</small>}
          className="net-list"
        >
          <div className="net-tools">
            <div className="net-filters">
              {FILTERS.map((f) => (
                <button key={f.id} className={filter === f.id ? 'on' : ''} onClick={() => setFilter(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
            <input className="net-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, address, MAC…" />
          </div>
          <ul className="net-rows">
            {shown
              .slice()
              .sort((a, b) => ACCESS[a.access].rank - ACCESS[b.access].rank || Number(b.status === 'online') - Number(a.status === 'online') || a.name.localeCompare(b.name))
              .map((d) => (
                <DeviceRow
                  key={d.id}
                  d={d}
                  selected={d.id === selected}
                  onSelect={() => setSelected(d.id)}
                  live={Boolean(state?.desktops.some((x) => x.deviceId === d.id) || open.some((s) => s.deviceId === d.id))}
                />
              ))}
            {!shown.length && <li className="empty">{state ? 'No devices match.' : 'Loading…'}</li>}
          </ul>
        </Panel>

        {current && state ? (
          <Detail d={current} state={state} onChanged={() => void reload()} />
        ) : (
          <Panel title="Device" className="net-detail">
            <p className="empty">Pick a device to see what it is, how it was found, and what MERV can do with it.</p>
            <ul className="net-legend">
              {(Object.keys(ACCESS) as Access[]).map((a) => (
                <li key={a}>
                  <AccessBadge access={a} /> {ACCESS[a].label}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>

      <div className="cols2">
        <Panel title={`Sessions · ${open.length} open`}>
          <ul className="net-events">
            {[...open, ...recent].map((s) => (
              <li key={s.id} className={s.status === 'closed' ? 'dim' : ''}>
                <time>{new Date(s.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                <b>
                  {s.device} · {s.protocol.toUpperCase()}
                </b>
                <span>
                  {s.status === 'closed' ? `closed (${s.endReason ?? 'ended'})` : `${s.status}, active ${ago(s.lastActivity)}`} · {s.identity}
                </span>
              </li>
            ))}
            {!open.length && !recent.length && <li className="empty">No remote sessions.</li>}
          </ul>
          {state && (
            <p className="net-small">
              At most {state.settings.limits.maxConcurrentSessions} at a time; each closes after {state.settings.limits.sessionIdleTimeoutMinutes} minutes idle.
            </p>
          )}
        </Panel>
        <AuditPanel />
      </div>

      {state && (
        <Panel title="Scope">
          <dl className="net-facts">
            <Fact k="Looked at">
              {state.ranges.map((r) => `${r.cidr} (${r.kind}${r.iface ? `, ${r.iface}` : ''})`).join(' · ') || 'no LAN ranges'}
              {state.settings.discovery.tailscale ? ' · Tailscale' : ''}
            </Fact>
            {state.skipped.length > 0 && <Fact k="Skipped">{state.skipped.join('; ')}</Fact>}
            <Fact k="Remote access">
              {Object.entries(state.settings.remoteAccess)
                .map(([k, v]) => `${SERVICE_NAME[k] ?? k} ${v ? 'on' : 'off'}`)
                .join(' · ')}
              {state.settings.security.allowUnencryptedVnc ? ' · unencrypted VNC allowed off Tailscale' : ''}
            </Fact>
            <Fact k="MERV's actions">{state.writes ? 'on: commands and remote-desktop control allowed' : 'off: looking only'}</Fact>
            {state.problems.length > 0 && <Fact k="Notes">{state.problems.join(' ')}</Fact>}
            {state.security && (
              <>
                <Fact k="Who may manage">
                  {state.security.managers.length
                    ? state.security.managers.map((m) => (m === '*' ? 'anyone on your tailnet' : m)).join(', ') +
                      (state.security.managersFrom === 'tailscale' ? " (this Core's Tailscale user)" : '')
                    : 'nobody from another device (security.managers is empty and Tailscale did not say)'}
                  {' · and anyone at the Core itself'}
                </Fact>
                <Fact k="Limits">
                  {`${state.settings.limits.maxConcurrentSessions} sessions at once · ${state.settings.limits.sessionIdleTimeoutMinutes} min idle · ${state.security.limits.maxSessionMinutes / 60} h at most · ` +
                    `${state.security.limits.maxAuthFailures} failed sign-ins lock a computer out for ${state.security.limits.authLockoutMinutes} min · ` +
                    `${state.security.limits.maxViewersPerDesktop} viewer${state.security.limits.maxViewersPerDesktop === 1 ? '' : 's'} per desktop`}
                </Fact>
                {(state.security.problem || state.security.credentials.length > 0) && (
                  <Fact k="Needs fixing">
                    <span className="net-warn">{[state.security.problem, ...state.security.credentials].filter(Boolean).join(' ')}</span>
                  </Fact>
                )}
              </>
            )}
          </dl>
          <p className="net-small">
            Only private, VPN and Tailscale addresses are ever looked at. Every action is in the audit log, hash-chained
            (merv-core audit verify). Settings: merv-core network edit; a full check: merv-core doctor, on the Core.
          </p>
        </Panel>
      )}
    </Page>
  )
}
