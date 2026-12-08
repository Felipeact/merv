import { BRIDGE_HTTP_URL } from '../config'

/**
 * The Network & Devices page's line to the bridge (bridge/network-http.mjs).
 * The same inventory, sessions and remote desktops MERV's network tools use.
 */

export type Access = 'merv-app' | 'verified' | 'enrolled' | 'service' | 'discovered'

export type NetDevice = {
  id: string
  name: string
  hostname: string | null
  addresses: string[]
  mac: string | null
  platform: string | null
  /** Phone, printer, TV…: guessed from which ports answered. */
  kind?: string | null
  platformVerified: boolean
  sources: string[]
  networks: string[]
  protocols: string[]
  status: 'online' | 'offline' | 'unknown'
  lastSeen: string | null
  access: Access
  self: boolean
  tailscale: { name: string; online: boolean; os: string } | null
  mervApp: { name: string; platform: string } | null
  capabilities: { terminal: boolean; terminalVerified: boolean; metrics: boolean; remoteDesktop: boolean; screenshot: boolean; inputControl: boolean; apps: boolean }
  enrolled: {
    name: string
    host: string
    platform: string | null
    network: string | null
    enrolledAt: string | null
    enrolledBy: string | null
    allowCommands: boolean
    ssh: { user: string; port: number } | null
    rdp: { user: string | null; port: number; certificatePinned: boolean } | null
    vnc: { port: number } | null
  } | null
}

export type NetSession = {
  id: string
  deviceId: string
  device: string
  protocol: string
  identity: string
  status: string
  startedAt: string
  lastActivity: string
  endedAt: string | null
  endReason: string | null
}

export type NetState = {
  at: string | null
  devices: NetDevice[]
  ranges: { cidr: string; kind: string; iface: string | null }[]
  skipped: string[]
  problems: string[]
  sessions: NetSession[]
  desktops: { deviceId: string; protocol: string; viewers: number; warning: string | null }[]
  writes: boolean
  settings: {
    discovery: { lan: boolean; tailscale: boolean; intervalSeconds: number; maxSweepHosts: number }
    remoteAccess: Record<string, boolean>
    limits: { maxConcurrentSessions: number; connectionTimeoutSeconds: number; sessionIdleTimeoutMinutes: number; commandTimeoutSeconds: number }
    security: { allowUnencryptedVnc: boolean; auditSessions: boolean }
  }
  /** Who may manage computers, and what about the Core's setup needs fixing. */
  security: {
    managers: string[]
    managersFrom: 'settings' | 'tailscale' | null
    problem: string | null
    credentials: string[]
    auditChained: boolean
    limits: { maxSessionMinutes: number; maxAuthFailures: number; authLockoutMinutes: number; maxViewersPerDesktop: number }
  } | null
}

export type AuditEvent = { at: string; event: string; device?: string; protocol?: string; [k: string]: unknown }

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${BRIDGE_HTTP_URL}${path}`, { cache: 'no-store' })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${r.status})`)
  return data as T
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${BRIDGE_HTTP_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${r.status})`)
  return data as T
}

export const net = {
  state: () => get<NetState>('/net/state'),
  audit: (n = 100) => get<{ events: AuditEvent[] }>(`/net/audit?n=${n}`),
  discover: (thorough: boolean) => post<NetState>('/net/discover', { thorough }),
  check: (id: string) =>
    post<{ probes: { address: string; services: string[] }[]; ssh: { ok: boolean; error?: string } | null; device: NetDevice }>('/net/check', { id }),
  metrics: (id: string) => post<{ summary: string }>('/net/metrics', { id }),
  connect: (id: string, protocol: 'ssh' | 'rdp' | 'vnc') => post<{ session: NetSession; reused: boolean; warning?: string | null }>('/net/connect', { id, protocol }),
  view: (id: string, control: boolean) => post<{ ticket: string; control: boolean; protocol: string; warning: string | null }>('/net/view', { id, control }),
  disconnect: (id: string) => post<{ closed: string[] }>('/net/disconnect', { id }),
}
