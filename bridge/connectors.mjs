import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ensureKey, seal, unseal } from './desktop-secrets.mjs'

/**
 * Connectors (MCP servers) MERV can use, managed from Settings → Connectors.
 *
 * Four sources, merged into the servers each new conversation gets:
 *   - the ones in Claude Code's own config (~/.claude.json), as before, minus
 *     any you switch off here;
 *   - the ones you add here, kept in MERV_HOME/connectors.json (mode 600),
 *     with their keys and tokens sealed with MERV's secret key (the same
 *     AES-256-GCM as the vault), never in plain text;
 *   - Gmail with an app password (mail.mjs), its password sealed here too;
 *   - optionally, the connectors on your claude.ai account (mail, calendar,
 *     drive…), which that account manages: they are added at claude.ai, and
 *     only switched on or off here.
 *
 * Adding one changes what MERV can run, so the bridge only allows it while
 * actions are on, and the audit log records which was added and by whom,
 * never a key. A change applies to the next conversation (reload the page).
 *
 * Connectors that sign in (OAuth: most hosted ones, see connector-catalog.mjs)
 * keep their registration and tokens here too, sealed the same way; the
 * sign-in itself is connector-oauth.mjs. One joins a conversation only while
 * it holds a token that has not run out: a connector that needs signing in
 * again is left out, never sent with a dead token.
 */

const NAME = /^[a-z][a-z0-9_-]{1,39}$/
const SECRET_NAME = /^[A-Za-z][\w-]{0,63}$/
const MAX_SECRET = 4096

export function makeConnectors({ file, keyPath, claudeServers = () => ({}), allowList, accountDefault = false, now = () => Date.now() }) {
  const aad = (server, kind, name) => `connector:${server}:${kind}:${name}`

  function read() {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      return {
        account: raw.account ?? null,
        off: Array.isArray(raw.off) ? raw.off : [],
        servers: raw.servers && typeof raw.servers === 'object' ? raw.servers : {},
        mail: raw.mail && typeof raw.mail === 'object' ? raw.mail : null,
      }
    } catch {
      return { account: null, off: [], servers: {}, mail: null }
    }
  }
  function write(data) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
    try {
      chmodSync(file, 0o600)
    } catch {}
  }

  /** Claude Code's servers, narrowed by MERV_MCP_SERVERS if it is set. */
  function fromClaude() {
    const all = claudeServers()
    if (allowList === undefined) return all
    const wanted = new Set(allowList.split(',').map((s) => s.trim()).filter(Boolean))
    return Object.fromEntries(Object.entries(all).filter(([n]) => wanted.has(n)))
  }

  /** One of ours, as the SDK wants it, keys unsealed. Null if a key will not open. */
  function resolve(name, s) {
    const key = ensureKey(keyPath)
    const open = (kind, boxes) => {
      const out = {}
      for (const [k, box] of Object.entries(boxes ?? {})) out[k] = unseal(key, aad(name, kind, k), box)
      return out
    }
    try {
      if (s.type === 'http' || s.type === 'sse') {
        const headers = open('header', s.headers)
        if (s.auth === 'oauth') {
          const o = s.oauth ?? {}
          if (!o.tokens || o.needsSignIn || (o.expiresAt && o.expiresAt <= now())) return null
          const t = JSON.parse(unseal(key, aad(name, 'oauth', 'tokens'), o.tokens))
          if (!t?.access_token) return null
          headers.Authorization = `Bearer ${t.access_token}`
        }
        return { type: s.type, url: s.url, ...(Object.keys(headers).length ? { headers } : {}) }
      }
      const env = open('env', s.env)
      return { type: 'stdio', command: s.command, args: s.args ?? [], ...(Object.keys(env).length ? { env } : {}) }
    } catch {
      return null
    }
  }

  /** For the page: signed in or not, never a token. */
  function oauthStatus(o = {}) {
    const expired = Boolean(o.expiresAt && o.expiresAt <= now())
    return { connected: Boolean(o.tokens) && !o.needsSignIn && !expired, needsSignIn: Boolean(o.needsSignIn) || !o.tokens || expired, ownClient: Boolean(o.ownClient) }
  }

  return {
    /** Every server the next conversation gets. */
    servers() {
      const d = read()
      const out = {}
      for (const [n, s] of Object.entries(fromClaude())) if (!d.off.includes(n)) out[n] = s
      for (const [n, s] of Object.entries(d.servers)) {
        if (s.enabled === false) continue
        const r = resolve(n, s)
        if (r) out[n] = r
      }
      return out
    },

    /** Whether the claude.ai account's connectors join too. */
    account() {
      const a = read().account
      return a === null ? accountDefault : a === true
    },

    /** For Settings: names, kinds and addresses; which keys are set, never their values. */
    list() {
      const d = read()
      const view = (n, s, source) => ({
        name: n,
        source,
        type: s.type ?? (s.url ? 'http' : 'stdio'),
        target: s.url ?? [s.command, ...(s.args ?? [])].filter(Boolean).join(' '),
        secrets: source === 'merv' ? [...Object.keys(s.headers ?? {}), ...Object.keys(s.env ?? {})] : [],
        enabled: source === 'merv' ? s.enabled !== false : !d.off.includes(n),
        catalogId: source === 'merv' ? (s.catalogId ?? null) : null,
        auth: s.auth === 'oauth' ? 'oauth' : 'none',
        ...(s.auth === 'oauth' ? oauthStatus(s.oauth) : {}),
      })
      return {
        account: this.account(),
        mail: this.mailStatus(),
        servers: [
          ...Object.entries(fromClaude()).map(([n, s]) => view(n, s, 'claude')),
          ...Object.entries(d.servers).map(([n, s]) => view(n, s, 'merv')),
        ],
      }
    },

    /**
     * Add (or replace) one of ours.
     * @param {{ name: string, type: 'http'|'sse'|'stdio', url?: string, command?: string, args?: string[], secrets?: Record<string,string>,
     *   auth?: 'oauth' | 'none', client?: { client_id?: string, client_secret?: string }, catalogId?: string }} c
     *   secrets: header names (http) or environment variables (stdio), with their values.
     *   auth 'oauth': it signs in (connector-oauth.mjs); client: an OAuth client
     *   made by hand, for a server that lets no app register itself.
     */
    add(c) {
      const name = String(c?.name ?? '').trim().toLowerCase()
      if (!NAME.test(name)) throw new Error('Name it with lowercase letters, digits, - or _ (2 to 40 characters), starting with a letter.')
      if (name.startsWith('merv_') || name.startsWith('merv-')) throw new Error('Names starting with "merv" are MERV\'s own.')
      if (Object.hasOwn(fromClaude(), name)) throw new Error(`There is already a connector called ${name} in Claude Code's config.`)
      const type = c.type === 'stdio' ? 'stdio' : c.type === 'sse' ? 'sse' : 'http'
      const key = ensureKey(keyPath)
      const boxes = {}
      const kind = type === 'stdio' ? 'env' : 'header'
      for (const [k, v] of Object.entries(c.secrets ?? {})) {
        if (!SECRET_NAME.test(k)) throw new Error(`"${k}" is not a header or variable name.`)
        const value = String(v ?? '').trim()
        if (!value) continue
        if (value.length > MAX_SECRET || /[\r\n\0]/.test(value)) throw new Error(`The value for ${k} does not look like a key.`)
        boxes[k] = seal(key, aad(name, kind, k), value)
      }
      /** @type {any} */
      let entry
      if (type === 'stdio') {
        const command = String(c.command ?? '').trim()
        if (!command || command.length > 300 || /[\r\n\0]/.test(command)) throw new Error('Give the command that starts it, e.g. npx.')
        const args = (Array.isArray(c.args) ? c.args : []).map((a) => String(a)).filter((a) => a.length <= 500 && !/[\r\n\0]/.test(a)).slice(0, 40)
        entry = { type, command, args, env: boxes, enabled: true, at: new Date().toISOString() }
      } else {
        let url
        try {
          url = new URL(String(c.url ?? '').trim())
        } catch {
          throw new Error('Give the connector\'s address, starting with https://')
        }
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))) {
          throw new Error('A connector address must be https:// (http:// only for one on this machine).')
        }
        entry = { type, url: url.href, headers: boxes, enabled: true, at: new Date().toISOString() }
        if (c.auth === 'oauth') {
          entry.auth = 'oauth'
          entry.oauth = { needsSignIn: true }
          const id = String(c.client?.client_id ?? '').trim()
          const secret = String(c.client?.client_secret ?? '').trim()
          if (id || secret) {
            if (!id || id.length > 512 || /[\r\n\0\s]/.test(id)) throw new Error('Give the OAuth client ID from the developer console.')
            if (secret.length > 1024 || /[\r\n\0]/.test(secret)) throw new Error('That client secret does not look right.')
            entry.oauth.ownClient = true
            entry.oauth.client = seal(key, aad(name, 'oauth', 'client'), JSON.stringify({ client_id: id, ...(secret ? { client_secret: secret } : {}) }))
          }
        }
      }
      if (c.catalogId) entry.catalogId = String(c.catalogId).slice(0, 40)
      const d = read()
      d.servers[name] = entry
      write(d)
      return { name, type }
    },

    remove(name) {
      const d = read()
      if (!Object.hasOwn(d.servers, name)) throw new Error('Only connectors added here can be removed here. Switch a Claude Code one off instead.')
      const gone = d.servers[name]
      delete d.servers[name]
      write(d)
      return gone
    },

    /**
     * A signing-in connector's OAuth state, keys unsealed: for connector-oauth.mjs
     * only, never for the page. Null if there is no such connector.
     */
    oauthGet(name) {
      const s = read().servers[name]
      if (!s || s.auth !== 'oauth') return null
      const key = ensureKey(keyPath)
      const o = s.oauth ?? {}
      const open = (k) => {
        if (!o[k]) return undefined
        try {
          return JSON.parse(unseal(key, aad(name, 'oauth', k), o[k]))
        } catch {
          return undefined
        }
      }
      return {
        url: s.url,
        client: open('client'),
        tokens: open('tokens'),
        discovery: o.discovery,
        redirectUrl: o.redirectUrl,
        ownClient: Boolean(o.ownClient),
        expiresAt: o.expiresAt ?? null,
        needsSignIn: Boolean(o.needsSignIn),
      }
    },

    /** Change it: client and tokens (objects, sealed here, null to forget), and the rest as given. */
    oauthPut(name, patch) {
      const d = read()
      const s = d.servers[name]
      if (!s || s.auth !== 'oauth') throw new Error('No connector by that name signs in.')
      const key = ensureKey(keyPath)
      const o = { ...(s.oauth ?? {}) }
      for (const k of ['client', 'tokens']) {
        if (!(k in patch)) continue
        if (patch[k] === null || patch[k] === undefined) delete o[k]
        else o[k] = seal(key, aad(name, 'oauth', k), JSON.stringify(patch[k]))
      }
      for (const k of ['discovery', 'redirectUrl', 'expiresAt', 'needsSignIn']) {
        if (!(k in patch)) continue
        if (patch[k] === undefined) delete o[k]
        else o[k] = patch[k]
      }
      if ('tokens' in patch && !patch.tokens) delete o.expiresAt
      s.oauth = o
      write(d)
    },

    /** The names of every connector that signs in. */
    oauthNames() {
      return Object.entries(read().servers)
        .filter(([, s]) => s.auth === 'oauth')
        .map(([n]) => n)
    },

    /** Switch one on or off, whichever source it is from. */
    toggle(name, enabled) {
      const d = read()
      if (Object.hasOwn(d.servers, name)) d.servers[name].enabled = Boolean(enabled)
      else if (Object.hasOwn(fromClaude(), name)) {
        d.off = d.off.filter((n) => n !== name)
        if (!enabled) d.off.push(name)
      } else throw new Error('No connector by that name.')
      write(d)
    },

    setAccount(on) {
      const d = read()
      d.account = Boolean(on)
      write(d)
    },

    /**
     * Gmail with an app password (mail.mjs): the address, and the password
     * sealed like every other key. mailGet opens it for a connection, and
     * only while it is switched on; mailStatus is what the page sees.
     */
    mailGet() {
      const m = read().mail
      if (!m?.address || !m.password || m.enabled === false) return null
      try {
        return { address: m.address, password: unseal(ensureKey(keyPath), aad('mail', 'password', 'gmail'), m.password) }
      } catch {
        return null
      }
    },
    mailStatus() {
      const m = read().mail
      return m?.address ? { address: m.address, enabled: m.enabled !== false } : null
    },
    mailSet(address, password) {
      const d = read()
      d.mail = { address, password: seal(ensureKey(keyPath), aad('mail', 'password', 'gmail'), password), enabled: true }
      write(d)
    },
    mailToggle(on) {
      const d = read()
      if (!d.mail) throw new Error('Gmail with an app password is not set up.')
      d.mail.enabled = Boolean(on)
      write(d)
    },
    mailRemove() {
      const d = read()
      d.mail = null
      write(d)
    },
  }
}
