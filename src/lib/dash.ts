import { BRIDGE_HTTP_URL } from '../config'
import { useStore } from '../store'

/**
 * The dashboard's line to the bridge: one poll of /dash/state every couple of
 * seconds, and small POSTs for the things you can change by hand. Everything
 * here is also reachable by voice through the `merv_dash` tools — the two
 * meet in the same JSON files on the bridge.
 */

export type Task = {
  id: string
  title: string
  due: string | null
  priority: 'low' | 'normal' | 'high'
  done: boolean
  createdAt: string
  doneAt?: string
}
export type CalEvent = { id: string; title: string; start: string; end: string; notes?: string }
export type Memory = { id: string; text: string; tags: string[]; at: string }
export type Workflow = { id: string; name: string; prompt: string }
export type FeedItem = {
  id: string
  kind: 'info' | 'warn' | 'tip' | 'live' | 'error'
  title: string
  sub: string
  source: string
  action?: string
  at: number
}
export type Provider = { id: string; name: string; ok: boolean; status: string }
export type SystemStats = {
  cpu: number
  ram: number
  ramUsedGb: number
  ramTotalGb: number
  disk: number
  diskFreeGb: number
  network: { label: string; latencyMs: number | null }
  host: string
  platform: string
  cores: number
  load: number
  uptime: number
}
export type DashState = {
  revision: number
  now: number
  system: SystemStats
  activity: {
    sessions: number
    clients: number
    turns: number
    toolCalls: number
    lastTool: { name: string; at: number } | null
    brain: 'starting' | 'ready' | 'error'
    model: string
    uptimeS: number
    /** How long the last answers took, in ms, oldest first. */
    answerMs?: number[]
  }
  tasks: Task[]
  taskCounts: { open: number; overdue: number; done: number }
  schedule: CalEvent[]
  memoryCount: number
  memoryRecent: Memory[]
  workflows: Workflow[]
  feed: FeedItem[]
  providers: Provider[]
  config: {
    model: string
    effort: string
    writes: boolean
    disabled: string[]
    mcpServers: string[]
    accountConnectors: boolean
    voice: string
    home: string
    workspace: string
  }
}

const POLL_MS = 2000
let timer: ReturnType<typeof setTimeout> | null = null

async function poll() {
  try {
    const r = await fetch(`${BRIDGE_HTTP_URL}/dash/state`, { cache: 'no-store' })
    if (!r.ok) throw new Error(String(r.status))
    useStore.getState().setDash((await r.json()) as DashState, true)
  } catch {
    useStore.getState().setDash(null, false)
  }
  timer = setTimeout(poll, POLL_MS)
}

/** Start polling. Safe to call more than once. */
export function startDash() {
  if (timer) return
  void poll()
}

/** Ask for a fresh snapshot now, after a change. */
export function refreshDash() {
  if (timer) clearTimeout(timer)
  void poll()
}

async function post<T = unknown>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${BRIDGE_HTTP_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${r.status})`)
  refreshDash()
  return data as T
}

export const api = {
  addTask: (title: string, due?: string, priority?: Task['priority']) => post<Task>('/dash/tasks', { op: 'add', title, due, priority }),
  setDone: (id: string, done: boolean) => post('/dash/tasks', { op: 'done', id, done }),
  removeTask: (id: string) => post('/dash/tasks', { op: 'remove', id }),
  addEvent: (title: string, start: string, end?: string, notes?: string) => post<CalEvent>('/dash/schedule', { op: 'add', title, start, end, notes }),
  removeEvent: (id: string) => post('/dash/schedule', { op: 'remove', id }),
  remember: (text: string, tags?: string[]) => post<Memory>('/dash/memory', { op: 'add', text, tags }),
  forget: (id: string) => post('/dash/memory', { op: 'remove', id }),
  saveWorkflow: (w: Partial<Workflow>) => post<Workflow>('/dash/workflows', { op: 'save', ...w }),
  removeWorkflow: (id: string) => post('/dash/workflows', { op: 'remove', id }),
  clearFeed: () => post('/dash/feed/clear', {}),
  async searchMemory(q: string): Promise<Memory[]> {
    const r = await fetch(`${BRIDGE_HTTP_URL}/dash/memory?q=${encodeURIComponent(q)}`)
    return ((await r.json()) as { items: Memory[] }).items
  },
  async knowledge(): Promise<{ roots: string[]; items: { root: string; name: string; path: string; dir: boolean; size: number; modified: string }[] }> {
    const r = await fetch(`${BRIDGE_HTTP_URL}/dash/knowledge`)
    return r.json()
  },
}
