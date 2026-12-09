import { BRIDGE_HTTP_URL, BRIDGE_WS_URL } from '../../../config'

/** The bridge's /os endpoints (bridge/os.mjs), for MERV's apps. */

export const bridgeUrl = (path: string) => `${BRIDGE_HTTP_URL}${path}`
export const bridgeWs = (path: string) => `${BRIDGE_WS_URL.replace(/\/+$/, '')}${path}`

async function parse<T>(r: Response): Promise<T> {
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((data as { error?: string }).error ?? (r.status === 423 ? 'MERV is locked.' : `Request failed (${r.status})`))
  return data as T
}

export const get = <T>(path: string) => fetch(bridgeUrl(path), { cache: 'no-store' }).then((r) => parse<T>(r))
export const post = <T>(path: string, body: unknown) =>
  fetch(bridgeUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => parse<T>(r))

export type FileItem = { name: string; dir: boolean; size: number; modified: string }
export type VaultKey = { name: string; label: string; saved: boolean; at: string | null; fromEnv: boolean }
export type Weather = {
  source: string
  place: string
  now: { temp: number; feels: number; humidity: number; wind: number; text: string; code: number }
  days: { date: string; max: number; min: number; text: string }[]
}
export type SearchResult = { title: string; url: string; snippet: string; image: string | null }
export type Video = { id: string; title: string; channel: string; length: string; views: string; thumb: string }
export type Profile = { username: string; fullName: string; assistantName: string; city: string }
/** A connector (MCP server) MERV can use: from Claude Code's config or added in Settings. Never a key's value. */
export type Connector = {
  name: string
  source: 'claude' | 'merv'
  type: string
  target: string
  secrets: string[]
  enabled: boolean
  catalogId: string | null
  auth: 'oauth' | 'none'
  connected?: boolean
  needsSignIn?: boolean
  ownClient?: boolean
}
/** Gmail with an app password (bridge/mail.mjs): the address only, never the password. */
export type MailSetup = { address: string; enabled: boolean }
/** The claude.ai account's connectors, as the last conversation saw them. */
export type AccountSeen = { at: number; servers: { name: string; status: string }[] }
export type Connectors = {
  account: boolean
  servers: Connector[]
  writes: boolean
  mail?: MailSetup | null
  accountSeen?: AccountSeen | null
  url?: string
  connected?: boolean
  tested?: boolean
}
/** A connector MERV knows (bridge/connector-catalog.mjs). */
export type CatalogEntry = {
  id: string
  name: string
  author: string
  category: string
  description: string
  url: string
  auth: 'oauth' | 'oauth-own-client' | 'token' | 'none'
  tokenHeader?: string
  tokenHint?: string
  setup?: string
  docs: string
  added: string | null
  /** The claude.ai account brings it: whether the last conversation saw it there. */
  viaClaude?: { seen: boolean; status: string | null }
  /** Gmail: works with a Google app password, no Google app needed. */
  appPassword?: boolean
}
/** One found in the official MCP Registry: not checked by MERV. */
export type RegistryHit = { name: string; title: string | null; description: string; url: string; type: 'http' | 'sse'; header: { name: string; description: string } | null; repository: string | null }

/** Something MERV learned about serving the user (bridge/lessons.mjs). */
export type Lesson = { id: string; text: string; why: string; from: 'correction' | 'preference' | 'worked'; at: string; times: number }
export type Lessons = { on: boolean; items: Lesson[] }

/** A frame of the script-running view (bridge/webview.mjs). */
export type WebShot = { id?: string; url: string; title: string; shot: string; width?: number; height?: number }
export type WebAct =
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; dy: number }
  | { type: 'type'; text: string }
  | { type: 'key'; key: string }
  | { type: 'back' | 'forward' | 'reload' | 'look' }
  | { type: 'goto'; url: string }

export type AiChoice = { model: string; effort: string; models: string[]; efforts: string[]; defaults: { model: string; effort: string } }
export type SyncState = { configured: boolean; remote: string | null; last: { at: string; commit: string; files: string[]; changed: boolean } | null; running: boolean }

const enc = encodeURIComponent

export const os = {
  roots: () => get<{ roots: { i: number; name: string; path: string }[] }>('/os/files'),
  list: (root: number, path: string) => get<{ path: string; items: FileItem[] }>(`/os/files?root=${root}&path=${enc(path)}`),
  raw: (root: number, path: string, download = false) => bridgeUrl(`/os/files/raw?root=${root}&path=${enc(path)}${download ? '&download=1' : ''}`),
  text: (root: number, path: string) => get<{ text: string; size: number }>(`/os/files/text?root=${root}&path=${enc(path)}`),
  fileOp: (root: number, path: string, op: 'mkdir' | 'delete' | 'rename' | 'write', extra: Record<string, unknown> = {}) =>
    post<{ ok: true }>('/os/files', { root, path, op, ...extra }),
  upload: (root: number, path: string, file: Blob, replace = false) =>
    fetch(bridgeUrl(`/os/files/upload?root=${root}&path=${enc(path)}${replace ? '&replace=1' : ''}`), { method: 'PUT', body: file }).then((r) => parse<{ ok: true }>(r)),
  storage: () => get<{ disk: { total: number; free: number } | null; parts: { name: string; bytes: number }[]; home: string }>('/os/storage'),
  vault: () => get<{ keys: VaultKey[] }>('/os/vault'),
  setKey: (name: string, value: string | null) => post<{ keys: VaultKey[] }>('/os/vault', { name, value }),
  ai: () => get<AiChoice>('/os/ai'),
  setAi: (c: { model?: string | null; effort?: string | null }) => post<AiChoice>('/os/ai', c),
  connectors: () => get<Connectors>('/os/connectors'),
  lessons: () => get<Lessons>('/os/lessons'),
  lesson: (c: Record<string, unknown>) => post<Lessons>('/os/lessons', c),
  connector: (c: Record<string, unknown>) => post<Connectors>('/os/connectors', c),
  connectorCatalog: () => get<{ catalog: CatalogEntry[]; account: boolean; accountSeen: AccountSeen | null; mail: MailSetup | null }>('/os/connectors/catalog'),
  connectorRegistry: (q: string) => get<{ results: RegistryHit[] }>(`/os/connectors/registry?q=${enc(q)}`),
  webview: () => get<{ enabled: boolean; open: number }>('/os/webview'),
  webOpen: (url: string, width: number, height: number) => post<WebShot & { id: string }>('/os/webview', { action: 'open', url, width, height }),
  webAct: (id: string, act: WebAct) => post<WebShot>('/os/webview', { action: 'act', id, act }),
  webClose: (id: string) => post<{ ok: true }>('/os/webview', { action: 'close', id }),
  profile: () => get<Profile>('/os/profile'),
  saveProfile: (p: Profile) => post<Profile>('/os/profile', p),
  weather: (q: string) => get<Weather>(`/os/weather?q=${enc(q)}`),
  weatherAt: (lat: number, lon: number) => get<Weather>(`/os/weather?lat=${lat}&lon=${lon}`),
  search: (q: string) => get<{ q: string; source: string; results: SearchResult[] }>(`/os/search?q=${enc(q)}`),
  videos: (q: string) => get<{ q: string; results: Video[] }>(`/os/videos?q=${enc(q)}`),
  geo: (q: string) => get<{ results: { name: string; lat: number; lon: number; type: string; bbox: number[] | null }[] }>(`/os/geo?q=${enc(q)}`),
  tileUrl: () => bridgeUrl('/os/tile/{z}/{x}/{y}.png'),
  sync: () => get<SyncState>('/os/sync'),
  syncNow: () => post<SyncState & { error?: string }>('/os/sync', {}),
  devices: () => get<{ devices: { name: string; platform: string }[] }>('/os/device'),
  device: (op: 'media' | 'power' | 'open_app', args: Record<string, unknown>, device = '') =>
    post<{ device: string; text?: string; error?: string }>('/os/device', { op, args, device }),
  ask: (q: string, mode: 'code' | 'mail' | 'comms' | 'analyze' | 'page' | 'vision' | 'general' = 'general', image?: { data: string; mimeType: string }) =>
    post<{ text: string }>('/os/ask', { q, mode, image }),
  /** A remote image or page through the bridge, as the page's policy requires. */
  img: (url: string) => bridgeUrl(`/img?url=${enc(url)}`),
  page: (url: string, mode: 'reader' | 'live') => bridgeUrl(`/page?mode=${mode}&url=${enc(url)}`),
}

export const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`

/** The last ```json block in an answer, parsed, or null. */
export function jsonBlock<T>(text: string): T | null {
  const all = [...text.matchAll(/```json\s*([\s\S]*?)```/g)]
  const last = all.at(-1)?.[1]
  if (!last) return null
  try {
    return JSON.parse(last) as T
  } catch {
    return null
  }
}
export const withoutJson = (text: string) => text.replace(/```json\s*[\s\S]*?```/g, '').trim()
