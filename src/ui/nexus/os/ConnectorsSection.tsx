import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Check, Copy, ExternalLink, LogIn, Mail, Plug, Plus, Search, Trash2 } from 'lucide-react'
import { C, mono, raj } from '../theme'
import { notify } from '../data'
import { bridgeUrl, os, type AccountSeen, type CatalogEntry, type Connector, type Connectors, type RegistryHit } from './api'
import { Btn, Err, Spin, useLoad } from './ui'

/**
 * Settings → Connectors, like Claude's own: the ones you have, a catalog of
 * known ones to add in a tap (Browse, with a details page each), a search of
 * the official MCP Registry, and a custom one by address or command.
 *
 * Signing in happens on the service's own site, in a new tab: the bridge
 * (bridge/connector-oauth.mjs) gets the tokens back and keeps them sealed; this
 * page only ever learns "connected" or "sign in again".
 */

type Tab = 'yours' | 'browse' | 'search' | 'custom'
const SIGN_IN: Record<CatalogEntry['auth'], string> = { oauth: 'Required', 'oauth-own-client': 'Required, with your own app', token: 'A key', none: 'None' }

/** Where the service sends the browser back: the bridge, as this page reaches it. */
const callbackUrl = () => new URL(bridgeUrl('/os/connectors/callback'), location.href).href

/** One of the claude.ai account's connectors, as the last conversation saw it. */
function seenInClaude(seen: AccountSeen | null | undefined, name: string) {
  return (seen?.servers ?? []).find((s) => s.name.toLowerCase().includes(name.toLowerCase())) ?? null
}
const CLAUDE_CONNECTORS = 'https://claude.ai/settings/connectors'

export function ConnectorsSection() {
  const c = useLoad(() => os.connectors())
  const [data, setData] = useState<Connectors | null>(null)
  const [tab, setTab] = useState<Tab>('yours')
  const [detail, setDetail] = useState<CatalogEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const waiting = useRef<number | null>(null)
  useEffect(() => {
    if (c.data) setData(c.data)
  }, [c.data])
  useEffect(() => () => void (waiting.current && clearInterval(waiting.current)), [])
  if (!data) return c.error ? <Err text={c.error} /> : <Spin />

  async function act(body: Record<string, unknown>, done?: string) {
    setBusy(true)
    setError(null)
    try {
      const next = await os.connector(body)
      setData(next)
      if (done) notify({ type: 'success', title: done, message: 'Starts with the next conversation (reload the page).' })
      return next
    } catch (e) {
      setError((e as Error).message)
      return null
    } finally {
      setBusy(false)
    }
  }

  /**
   * Sign in to one: the service's page opens in a new tab (opened at once, so
   * the browser doesn't block it), and this page watches for "connected".
   */
  async function signIn(name: string) {
    const tabWin = window.open('', '_blank')
    const r = await act({ action: 'signin', name, callback: callbackUrl() })
    if (!r) return tabWin?.close()
    if (r.connected) {
      tabWin?.close()
      return notify({ type: 'success', title: `${name} is connected`, message: 'Starts with the next conversation.' })
    }
    if (!r.url) return tabWin?.close()
    if (tabWin) tabWin.location.href = r.url
    else location.href = r.url
    if (waiting.current) clearInterval(waiting.current)
    const until = Date.now() + 5 * 60_000
    waiting.current = window.setInterval(async () => {
      const now = await os.connectors().catch(() => null)
      const me = now?.servers.find((s) => s.name === name)
      if (now) setData(now)
      if (me?.connected || Date.now() > until) {
        if (waiting.current) clearInterval(waiting.current)
        waiting.current = null
        if (me?.connected) notify({ type: 'success', title: `${name} is connected`, message: 'MERV can use it from the next conversation (reload the page).' })
      }
    }, 2000)
  }

  const tabs: [Tab, string][] = [
    ['yours', 'YOURS'],
    ['browse', 'BROWSE'],
    ['search', 'SEARCH'],
    ['custom', 'CUSTOM'],
  ]

  return (
    <>
      <div className="st-sec">
        <Plug size={18} style={{ color: C.cyan }} />
        <div>
          <b style={{ ...raj }}>Connectors</b>
          <small style={{ ...mono }}>WHAT MERV CAN REACH · CHANGES APPLY TO THE NEXT CONVERSATION</small>
        </div>
      </div>
      <Err text={error ?? c.error} />
      {!data.writes && (
        <p className="ap-note" style={{ ...raj }}>
          Adding, signing in or switching on a connector needs actions on (on the Core: <code>merv-core actions on</code>; on a computer: MERV tray menu). Switching off always works.
        </p>
      )}
      {!detail && (
        <div className="cn-tabs" role="tablist">
          {tabs.map(([t, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} style={{ ...mono }}>
              {label}
            </button>
          ))}
        </div>
      )}

      {detail ? (
        <Details entry={detail} data={data} busy={busy} onBack={() => setDetail(null)} act={act} signIn={signIn} />
      ) : tab === 'yours' ? (
        <Yours data={data} busy={busy} act={act} signIn={signIn} onBrowse={() => setTab('browse')} />
      ) : tab === 'browse' ? (
        <Browse onOpen={setDetail} />
      ) : tab === 'search' ? (
        <RegistrySearch data={data} busy={busy} act={act} signIn={signIn} />
      ) : (
        <Custom data={data} busy={busy} act={act} signIn={signIn} done={() => setTab('yours')} />
      )}
    </>
  )
}

type Act = (body: Record<string, unknown>, done?: string) => Promise<Connectors | null>

function Status({ s }: { s: Connector }) {
  if (!s.enabled) return <span className="cn-chip off">OFF</span>
  if (s.auth !== 'oauth') return <span className="cn-chip ok">ON</span>
  return s.connected ? <span className="cn-chip ok">CONNECTED</span> : <span className="cn-chip warn">SIGN IN</span>
}

function Yours({ data, busy, act, signIn, onBrowse }: { data: Connectors; busy: boolean; act: Act; signIn: (n: string) => void; onBrowse: () => void }) {
  return (
    <div className="nx-card st-conn">
      <div className="nx-kv">
        <span>
          Your claude.ai connectors
          <small style={{ display: 'block', opacity: 0.6, ...raj }}>The ones on MERV's claude.ai account (added at claude.ai → Settings → Connectors)</small>
        </span>
        <Btn small tone={data.account ? 'green' : 'ghost'} disabled={busy} onClick={() => void act({ action: 'account', on: !data.account }, data.account ? undefined : 'claude.ai connectors on')}>
          {data.account ? 'ON' : 'OFF'}
        </Btn>
      </div>
      {data.account && (
        <div className="nx-kv">
          <small style={{ ...mono, opacity: 0.6 }}>
            {data.accountSeen?.servers.length
              ? `SEEN LAST CONVERSATION: ${data.accountSeen.servers.map((x) => `${x.name.replace(/^claude\.ai /i, '')}${x.status === 'needs-auth' ? ' (sign in at claude.ai)' : x.status === 'failed' ? ' (failed)' : ''}`).join(' · ')}`
              : 'NONE SEEN YET: START A CONVERSATION, OR ADD THEM AT CLAUDE.AI → SETTINGS → CONNECTORS'}
          </small>
        </div>
      )}
      {data.mail && (
        <div className="nx-kv">
          <span style={{ minWidth: 0 }}>
            <b style={{ ...raj }}>Gmail</b> {data.mail.enabled ? <span className="cn-chip ok">ON</span> : <span className="cn-chip off">OFF</span>}{' '}
            <small style={{ ...mono, opacity: 0.55 }}>APP PASSWORD · IMAP/SMTP</small>
            <small style={{ display: 'block', opacity: 0.5, ...mono }}>{data.mail.address}</small>
          </span>
          <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
            {data.mail.enabled && (
              <Btn small tone="ghost" disabled={busy} onClick={() => void act({ action: 'mail-test' }, 'Gmail answered')}>
                TEST
              </Btn>
            )}
            <Btn small tone={data.mail.enabled ? 'green' : 'ghost'} disabled={busy} onClick={() => void act({ action: 'mail-toggle', on: !data.mail?.enabled })}>
              {data.mail.enabled ? 'ON' : 'OFF'}
            </Btn>
            <Btn small tone="red" disabled={busy} title="Remove" onClick={() => confirm('Remove Gmail? The app password is deleted from MERV. Delete it at Google too: myaccount.google.com/apppasswords.') && void act({ action: 'mail-remove' })}>
              <Trash2 size={12} />
            </Btn>
          </span>
        </div>
      )}
      {data.servers.length === 0 && (
        <div className="nx-kv">
          <span style={{ opacity: 0.6 }}>No connectors yet.</span>
          <Btn small onClick={onBrowse}>
            <Search size={12} /> BROWSE
          </Btn>
        </div>
      )}
      {data.servers.map((s) => (
        <div key={`${s.source}:${s.name}`} className="nx-kv">
          <span style={{ minWidth: 0 }}>
            <b style={{ ...raj }}>{s.name}</b> <Status s={s} />{' '}
            <small style={{ ...mono, opacity: 0.55 }}>
              {s.source === 'claude' ? 'CLAUDE CODE' : s.catalogId ? 'FROM THE CATALOG' : 'ADDED HERE'} · {s.type.toUpperCase()}
              {s.auth === 'oauth' ? ' · SIGNS IN' : s.secrets.length ? ` · KEY: ${s.secrets.join(', ')} ••••` : ''}
            </small>
            <small style={{ display: 'block', opacity: 0.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...mono }}>{s.target}</small>
          </span>
          <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
            {s.auth === 'oauth' && s.enabled && (
              <Btn small tone={s.connected ? 'ghost' : 'amber'} disabled={busy || !data.writes} title={s.connected ? 'Sign in again' : 'Sign in'} onClick={() => signIn(s.name)}>
                <LogIn size={12} /> {s.connected ? 'AGAIN' : 'SIGN IN'}
              </Btn>
            )}
            <Btn small tone={s.enabled ? 'green' : 'ghost'} disabled={busy} onClick={() => void act({ action: 'toggle', name: s.name, enabled: !s.enabled })}>
              {s.enabled ? 'ON' : 'OFF'}
            </Btn>
            {s.source === 'merv' && (
              <Btn small tone="red" disabled={busy} title="Remove" onClick={() => confirm(`Remove the connector ${s.name}? Its keys and sign-in are deleted with it.`) && void act({ action: 'remove', name: s.name })}>
                <Trash2 size={12} />
              </Btn>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}

function Browse({ onOpen }: { onOpen: (c: CatalogEntry) => void }) {
  const cat = useLoad(() => os.connectorCatalog())
  const [filter, setFilter] = useState('')
  if (!cat.data) return cat.error ? <Err text={cat.error} /> : <Spin />
  const f = filter.trim().toLowerCase()
  const shown = cat.data.catalog.filter((c) => !f || `${c.name} ${c.author} ${c.category} ${c.description}`.toLowerCase().includes(f))
  return (
    <>
      <input className="ap-input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter: Notion, payments, GitHub…" style={{ ...raj }} />
      <div className="cn-grid">
        {shown.map((c) => (
          <button key={c.id} className="cn-card" onClick={() => onOpen(c)}>
            <span className="cn-icon" style={{ ...raj }}>{c.name[0]}</span>
            <span style={{ minWidth: 0 }}>
              <b style={{ ...raj }}>{c.name}</b>
              <small style={{ ...mono }}>
                {c.category.toUpperCase()}
                {c.added ? ' · ADDED' : ''}
                {c.appPassword && cat.data?.mail ? ' · APP PASSWORD' : ''}
                {c.viaClaude?.seen && cat.data?.account ? ' · VIA CLAUDE' : ''}
              </small>
              <em style={{ ...raj }}>{c.description}</em>
            </span>
          </button>
        ))}
      </div>
    </>
  )
}

/** One catalog entry, like Claude's "Connector details". */
function Details({ entry, data, busy, onBack, act, signIn }: { entry: CatalogEntry; data: Connectors; busy: boolean; onBack: () => void; act: Act; signIn: (n: string) => void }) {
  const [token, setToken] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const mine = data.servers.find((s) => s.source === 'merv' && (s.catalogId === entry.id || s.name === entry.id))
  const redirect = callbackUrl()

  async function connect() {
    if (mine) return mine.auth === 'oauth' ? signIn(mine.name) : undefined
    const r = await act({ action: 'add-catalog', id: entry.id, token, clientId, clientSecret }, entry.auth.startsWith('oauth') ? undefined : `${entry.name} added`)
    if (r && entry.auth.startsWith('oauth')) signIn(entry.id)
  }
  const copy = (t: string) => void navigator.clipboard?.writeText(t).then(() => notify({ type: 'success', title: 'Copied', message: t }))
  const ready = entry.auth === 'token' ? Boolean(token.trim()) : entry.auth === 'oauth-own-client' && !mine ? Boolean(clientId.trim()) : true

  return (
    <div className="cn-detail">
      <div className="ap-row">
        <Btn small tone="ghost" onClick={onBack}>
          <ArrowLeft size={12} /> BACK
        </Btn>
      </div>
      <div className="cn-head">
        <span className="cn-icon big" style={{ ...raj }}>{entry.name[0]}</span>
        <div>
          <b style={{ ...raj }}>{entry.name}</b>
          <p style={{ ...raj }}>{entry.description}</p>
        </div>
      </div>
      <small className="cn-label" style={{ ...mono }}>DETAILS</small>
      <div className="nx-card cn-rows">
        <div className="nx-kv">
          <span>Author</span>
          <span>{entry.author}</span>
        </div>
        <div className="nx-kv">
          <span>Category</span>
          <span>{entry.category}</span>
        </div>
        <div className="nx-kv">
          <span>Sign-in</span>
          <span>{entry.appPassword ? 'App password, or through Claude' : entry.viaClaude ? 'Through Claude, or your own app' : SIGN_IN[entry.auth]}</span>
        </div>
        <div className="nx-kv">
          <span style={{ minWidth: 0 }}>
            Connector URL
            <small style={{ display: 'block', opacity: 0.55, overflow: 'hidden', textOverflow: 'ellipsis', ...mono }}>{entry.url}</small>
          </span>
          <Btn small tone="ghost" title="Copy" onClick={() => copy(entry.url)}>
            <Copy size={12} />
          </Btn>
        </div>
        <a className="nx-kv cn-link" href={entry.docs} target="_blank" rel="noreferrer noopener">
          <span>Documentation</span>
          <ExternalLink size={14} />
        </a>
      </div>

      {entry.appPassword && <AppPassword data={data} busy={busy} act={act} />}
      {entry.viaClaude && <ThroughClaude entry={entry} data={data} busy={busy} act={act} />}

      {(entry.appPassword || entry.viaClaude) && <OwnApp>{ownApp()}</OwnApp>}
      {!(entry.appPassword || entry.viaClaude) && ownApp()}
    </div>
  )

  function ownApp() {
    return (
      <>
        {!mine && entry.auth === 'oauth-own-client' && (
          <div className="nx-card st-form">
            <p className="ap-note" style={{ ...raj }}>{entry.setup}</p>
            <label>
              <small style={{ ...mono }}>REDIRECT URI TO REGISTER</small>
              <span className="ap-row">
                <input className="ap-input" readOnly value={redirect} style={{ flex: 1 }} />
                <Btn small tone="ghost" onClick={() => copy(redirect)}>
                  <Copy size={12} />
                </Btn>
              </span>
            </label>
            <label>
              <small style={{ ...mono }}>CLIENT ID</small>
              <input className="ap-input" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
            </label>
            <label>
              <small style={{ ...mono }}>CLIENT SECRET</small>
              <input className="ap-input" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" />
            </label>
          </div>
        )}
        {!mine && (entry.auth === 'token' || (entry.auth === 'none' && entry.tokenHeader)) && (
          <div className="nx-card st-form">
            <label>
              <small style={{ ...mono }}>{entry.auth === 'token' ? 'KEY' : 'KEY (OPTIONAL)'}</small>
              <input className="ap-input" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
            </label>
            <p className="ap-note" style={{ ...raj }}>{entry.tokenHint} It is encrypted on MERV's bridge and can't be read back.</p>
          </div>
        )}

        <div className="ap-row">
          <span style={{ flex: 1, opacity: 0.6, fontSize: 12, ...raj }}>
            {mine ? (mine.auth === 'oauth' ? (mine.connected ? 'Connected.' : 'Added: sign in to finish.') : 'Added.') : entry.auth.startsWith('oauth') ? `You sign in on ${entry.author}'s own page.` : ''}
          </span>
          {mine && mine.auth !== 'oauth' ? (
            <Btn small tone="green" disabled>
              <Check size={13} /> CONNECTED
            </Btn>
          ) : (
            <Btn small disabled={busy || !data.writes || !ready} onClick={() => void connect()}>
              {mine?.connected ? 'SIGN IN AGAIN' : 'CONNECT'}
            </Btn>
          )}
        </div>
      </>
    )
  }
}

/** The Google way that needs a Google Cloud app: kept, but folded away. */
function OwnApp({ children }: { children: ReactNode }) {
  return (
    <details className="cn-more">
      <summary style={{ ...mono }}>OR USE YOUR OWN GOOGLE APP (CLIENT ID)</summary>
      {children}
    </details>
  )
}

/** Gmail with a Google app password: IMAP and SMTP, nothing registered anywhere. */
function AppPassword({ data, busy, act }: { data: Connectors; busy: boolean; act: Act }) {
  const [address, setAddress] = useState(data.mail?.address ?? '')
  const [password, setPassword] = useState('')
  const ready = /.+@.+\..+/.test(address.trim()) && password.replace(/\s+/g, '').length === 16
  async function save() {
    const r = await act({ action: 'mail-set', address: address.trim(), password }, 'Gmail is connected')
    if (r) setPassword('')
  }
  return (
    <div className="nx-card st-form">
      <b style={{ ...raj }}>
        <Mail size={14} style={{ verticalAlign: -2 }} /> Use an app password {data.mail?.enabled && <span className="cn-chip ok">CONNECTED</span>}
      </b>
      <p className="ap-note" style={{ ...raj }}>
        No Google app or client ID. Make an app password at{' '}
        <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer noopener">
          myaccount.google.com/apppasswords
        </a>{' '}
        (it needs 2-Step Verification on) and paste its 16 letters here. MERV can then search, read and draft your mail; sending needs actions on, and every mail waits on the screen for your SEND. It reaches all your mail: delete the app password at Google whenever you like.
      </p>
      <label>
        <small style={{ ...mono }}>GMAIL ADDRESS</small>
        <input className="ap-input" type="email" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" placeholder="you@gmail.com" />
      </label>
      <label>
        <small style={{ ...mono }}>APP PASSWORD</small>
        <input className="ap-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" placeholder="xxxx xxxx xxxx xxxx" />
      </label>
      <div className="ap-row">
        <span style={{ flex: 1, opacity: 0.6, fontSize: 12, ...raj }}>MERV signs in to Gmail once to check it, then keeps it encrypted.</span>
        <Btn small disabled={busy || !data.writes || !ready} onClick={() => void save()}>
          {data.mail ? 'REPLACE' : 'CONNECT'}
        </Btn>
      </div>
    </div>
  )
}

/** The claude.ai account's own Google connection, which needs nothing set up here. */
function ThroughClaude({ entry, data, busy, act }: { entry: CatalogEntry; data: Connectors; busy: boolean; act: Act }) {
  const seen = seenInClaude(data.accountSeen, entry.name)
  const state = !data.account
    ? null
    : seen && seen.status !== 'needs-auth' && seen.status !== 'failed'
      ? 'ok'
      : seen?.status === 'needs-auth'
        ? 'auth'
        : 'unseen'
  return (
    <div className="nx-card st-form">
      <b style={{ ...raj }}>
        Use your Claude connection {state === 'ok' && <span className="cn-chip ok">CONNECTED THROUGH CLAUDE</span>}
      </b>
      <p className="ap-note" style={{ ...raj }}>
        {state === null && `If ${entry.name} is connected in Claude (claude.ai → Settings → Connectors), MERV can use it through MERV's claude.ai account: no client ID, no second sign-in. This brings in all of that account's connectors.`}
        {state === 'ok' && `MERV reaches ${entry.name} through the claude.ai account.`}
        {state === 'auth' && `${entry.name} is on the claude.ai account but needs signing in again there.`}
        {state === 'unseen' && `The claude.ai connectors are on, but the last conversation did not bring ${entry.name}. Connect it at claude.ai → Settings → Connectors, then start a new conversation (reload the page).`}
      </p>
      <div className="ap-row">
        <a className="cn-link" href={CLAUDE_CONNECTORS} target="_blank" rel="noreferrer noopener" style={{ flex: 1, fontSize: 12, ...raj }}>
          claude.ai connectors <ExternalLink size={12} style={{ verticalAlign: -2 }} />
        </a>
        {!data.account && (
          <Btn small disabled={busy || !data.writes} onClick={() => void act({ action: 'account', on: true }, 'claude.ai connectors on')}>
            CONNECT
          </Btn>
        )}
      </div>
    </div>
  )
}

/** The official MCP Registry: anyone can publish there. */
function RegistrySearch({ data, busy, act, signIn }: { data: Connectors; busy: boolean; act: Act; signIn: (n: string) => void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<RegistryHit[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [keys, setKeys] = useState<Record<string, string>>({})

  async function find() {
    setLoading(true)
    setError(null)
    try {
      setHits((await os.connectorRegistry(q)).results)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  const nameFor = (h: RegistryHit) =>
    (h.name.split('/').pop() ?? 'connector')
      .toLowerCase()
      .replace(/^mcp[-_]?|[-_]?mcp$/g, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .slice(0, 40) || 'connector'

  async function add(h: RegistryHit, auth: 'oauth' | 'none') {
    const name = nameFor(h)
    const key = keys[h.url]?.trim()
    const r = await act({ action: 'add', name, type: h.type, url: h.url, auth, secrets: h.header && key ? { [h.header.name]: key } : {} }, auth === 'oauth' ? undefined : `${name} added`)
    if (r && auth === 'oauth') signIn(name)
  }

  return (
    <>
      <p className="ap-note" style={{ ...raj }}>
        The official MCP Registry lists thousands of connectors, published by anyone. MERV hasn't checked these: add only ones from companies or people you trust.
      </p>
      <form
        className="ap-row"
        onSubmit={(e) => {
          e.preventDefault()
          void find()
        }}
      >
        <input className="ap-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search: weather, jira, spotify…" style={{ flex: 1, ...raj }} />
        <Btn small type="submit" disabled={loading || q.trim().length < 2}>
          <Search size={12} /> SEARCH
        </Btn>
      </form>
      <Err text={error} />
      {loading && <Spin />}
      {hits && hits.length === 0 && <p className="ap-note">Nothing found with an address MERV can reach.</p>}
      <div className="nx-card st-conn">
        {(hits ?? []).map((h) => (
          <div key={`${h.name}:${h.url}`} className="nx-kv" style={{ alignItems: 'flex-start' }}>
            <span style={{ minWidth: 0 }}>
              <b style={{ ...raj }}>{h.title ?? h.name}</b> <span className="cn-chip off">NOT CHECKED</span>
              <small style={{ display: 'block', opacity: 0.7, ...raj }}>{h.description}</small>
              <small style={{ display: 'block', opacity: 0.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...mono }}>{h.url}</small>
              {h.header && (
                <input
                  className="ap-input"
                  type="password"
                  autoComplete="off"
                  placeholder={`${h.header.name}: ${h.header.description || 'its key'}`}
                  value={keys[h.url] ?? ''}
                  onChange={(e) => setKeys((k) => ({ ...k, [h.url]: e.target.value }))}
                  style={{ marginTop: 6 }}
                />
              )}
            </span>
            <span style={{ display: 'grid', gap: 6, flex: 'none' }}>
              <Btn small disabled={busy || !data.writes || Boolean(h.header && !keys[h.url]?.trim())} onClick={() => void add(h, 'none')}>
                <Plus size={12} /> ADD
              </Btn>
              {!h.header && (
                <Btn small tone="ghost" disabled={busy || !data.writes} title="For one that asks you to sign in" onClick={() => void add(h, 'oauth')}>
                  <LogIn size={12} /> SIGN IN
                </Btn>
              )}
              {h.repository && (
                <a className="cn-mini" href={h.repository} target="_blank" rel="noreferrer noopener">
                  SOURCE
                </a>
              )}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

/** A connector by hand: an address (with a key, or a sign-in) or a command. */
function Custom({ data, busy, act, signIn, done }: { data: Connectors; busy: boolean; act: Act; signIn: (n: string) => void; done: () => void }) {
  const empty = { name: '', type: 'http', url: '', command: '', args: '', access: 'none', secretName: '', secretValue: '', clientId: '', clientSecret: '' }
  const [f, setF] = useState(empty)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))
  const oauth = f.type === 'http' && f.access === 'oauth'

  async function add() {
    const secrets = !oauth && f.secretName.trim() && f.secretValue.trim() ? { [f.secretName.trim()]: f.secretValue } : {}
    const r = await act(
      {
        action: 'add',
        name: f.name,
        type: f.type,
        url: f.url,
        command: f.command,
        // Split on spaces, keeping "quoted words" together.
        args: (f.args.match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/^"|"$/g, '')),
        secrets,
        auth: oauth ? 'oauth' : 'none',
        client: oauth && f.clientId.trim() ? { client_id: f.clientId, client_secret: f.clientSecret } : undefined,
      },
      oauth ? undefined : `Connector ${f.name} added`,
    )
    if (!r) return
    if (oauth) signIn(f.name.trim().toLowerCase())
    setF(empty)
    done()
  }

  return (
    <div className="nx-card st-form">
      <label>
        <small style={{ ...mono }}>NAME</small>
        <input className="ap-input" value={f.name} onChange={set('name')} placeholder="my-tools" />
      </label>
      <label>
        <small style={{ ...mono }}>KIND</small>
        <select className="ap-input" value={f.type} onChange={set('type')}>
          <option value="http">Remote (an https:// address)</option>
          <option value="stdio">Local (a command this machine runs)</option>
        </select>
      </label>
      {f.type === 'http' ? (
        <>
          <label>
            <small style={{ ...mono }}>ADDRESS</small>
            <input className="ap-input" value={f.url} onChange={set('url')} placeholder="https://example.com/mcp" />
          </label>
          <label>
            <small style={{ ...mono }}>ACCESS</small>
            <select className="ap-input" value={f.access} onChange={set('access')}>
              <option value="none">None, or a key</option>
              <option value="oauth">Sign in (OAuth)</option>
            </select>
          </label>
        </>
      ) : (
        <>
          <label>
            <small style={{ ...mono }}>COMMAND</small>
            <input className="ap-input" value={f.command} onChange={set('command')} placeholder="npx" />
          </label>
          <label>
            <small style={{ ...mono }}>ARGUMENTS</small>
            <input className="ap-input" value={f.args} onChange={set('args')} placeholder="-y @some/mcp-server" />
          </label>
        </>
      )}
      {oauth ? (
        <>
          <p className="ap-note" style={{ ...raj }}>
            Most services let MERV register itself: leave these empty. If yours doesn't, create an OAuth app there with the redirect URI <code>{callbackUrl()}</code> and paste its ID and secret.
          </p>
          <label>
            <small style={{ ...mono }}>CLIENT ID (OPTIONAL)</small>
            <input className="ap-input" value={f.clientId} onChange={set('clientId')} autoComplete="off" />
          </label>
          <label>
            <small style={{ ...mono }}>CLIENT SECRET (OPTIONAL)</small>
            <input className="ap-input" type="password" value={f.clientSecret} onChange={set('clientSecret')} autoComplete="off" />
          </label>
        </>
      ) : (
        <>
          <label>
            <small style={{ ...mono }}>{f.type === 'http' ? 'KEY HEADER (OPTIONAL)' : 'KEY VARIABLE (OPTIONAL)'}</small>
            <input className="ap-input" value={f.secretName} onChange={set('secretName')} placeholder={f.type === 'http' ? 'Authorization' : 'API_KEY'} />
          </label>
          <label>
            <small style={{ ...mono }}>KEY VALUE</small>
            <input className="ap-input" type="password" autoComplete="off" value={f.secretValue} onChange={set('secretValue')} placeholder={f.type === 'http' ? 'Bearer …' : '…'} />
          </label>
        </>
      )}
      <p className="ap-note" style={{ ...raj }}>
        Keys and sign-ins are encrypted on MERV's bridge and can't be read back. A local connector runs that command on {location.hostname === 'localhost' ? 'this computer' : 'MERV Core'}: only add ones you trust.
      </p>
      <div className="ap-row">
        <span style={{ flex: 1 }} />
        <Btn small disabled={busy || !data.writes || !f.name || (f.type === 'http' ? !f.url : !f.command)} onClick={() => void add()}>
          <Check size={13} /> {oauth ? 'ADD AND SIGN IN' : 'ADD CONNECTOR'}
        </Btn>
      </div>
    </div>
  )
}
