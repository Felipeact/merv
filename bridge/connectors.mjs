import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ensureKey, seal, unseal } from './desktop-secrets.mjs'

/**
 * Connectors (MCP servers) MERV can use, managed from Settings → Connectors.
 *
 * Three sources, merged into the servers each new conversation gets:
 *   - the ones in Claude Code's own config (~/.claude.json), as before, minus
 *     any you switch off here;
 *   - the ones you add here, kept in MERV_HOME/connectors.json (mode 600),
 *     with their keys and tokens sealed with MERV's secret key (the same
 *     AES-256-GCM as the vault), never in plain text;
 *   - optionally, the connectors on your claude.ai account (mail, calendar,
 *     drive…), which that account manages: they are added at claude.ai, and
 *     only switched on or off here.
 *
 * Adding one changes what MERV can run, so the bridge only allows it while
 * actions are on, and the audit log records which was added and by whom,
 * never a key. A change applies to the next conversation (reload the page).
 */

const NAME = /^[a-z][a-z0-9_-]{1,39}$/
const SECRET_NAME = /^[A-Za-z][\w-]{0,63}$/
const MAX_SECRET = 4096

export function makeConnectors({ file, keyPath, claudeServers = () => ({}), allowList, accountDefault = false }) {
  const aad = (server, kind, name) => `connector:${server}:${kind}:${name}`

  function read() {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      return { account: raw.account ?? null, off: Array.isArray(raw.off) ? raw.off : [], servers: raw.servers && typeof raw.servers === 'object' ? raw.servers : {} }
    } catch {
      return { account: null, off: [], servers: {} }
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
        return { type: s.type, url: s.url, ...(Object.keys(headers).length ? { headers } : {}) }
      }
      const env = open('env', s.env)
      return { type: 'stdio', command: s.command, args: s.args ?? [], ...(Object.keys(env).length ? { env } : {}) }
    } catch {
      return null
    }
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
      })
      return {
        account: this.account(),
        servers: [
          ...Object.entries(fromClaude()).map(([n, s]) => view(n, s, 'claude')),
          ...Object.entries(d.servers).map(([n, s]) => view(n, s, 'merv')),
        ],
      }
    },

    /**
     * Add (or replace) one of ours.
     * @param {{ name: string, type: 'http'|'sse'|'stdio', url?: string, command?: string, args?: string[], secrets?: Record<string,string> }} c
     *   secrets: header names (http) or environment variables (stdio), with their values.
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
      }
      const d = read()
      d.servers[name] = entry
      write(d)
      return { name, type }
    },

    remove(name) {
      const d = read()
      if (!Object.hasOwn(d.servers, name)) throw new Error('Only connectors added here can be removed here. Switch a Claude Code one off instead.')
      delete d.servers[name]
      write(d)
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
  }
}
