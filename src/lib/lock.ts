/**
 * The page's side of the lock (bridge/lock.mjs does the deciding).
 *
 * The bridge refuses the brain and the dashboard to this computer's pages
 * while locked, so this file only asks, shows, and sends what the person
 * typed, or what their face or voice measured, for the bridge to judge.
 */

import { BRIDGE_HTTP_URL } from '../config'

export type LockStatus = {
  enabled: boolean
  locked: boolean
  face: boolean
  voice: boolean
  retryInMs: number
  idleMinutes: number
  /** Only answer the voice that was set up (src/lib/voicegate.ts). */
  voiceOnly: boolean
}

/** What a page the lock does not cover (the phone) is told. */
const NO_LOCK: LockStatus = {
  enabled: false,
  locked: false,
  face: false,
  voice: false,
  retryInMs: 0,
  idleMinutes: 0,
  voiceOnly: false,
}

export type LockReply = {
  ok: boolean
  error?: string
  score?: number
  owner?: boolean
  retryInMs?: number
  samples?: number
  status?: LockStatus
}

async function post(path: string, body: unknown): Promise<LockReply> {
  const res = await fetch(`${BRIDGE_HTTP_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await res.json().catch(() => ({ ok: false, error: `Bridge answered ${res.status}` }))) as LockReply
}

export async function lockStatus(): Promise<LockStatus | null> {
  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/lock`, { cache: 'no-store' })
    // The phone: the lock is this computer's only, and the bridge says so with
    // a 404. That is an answer (no lock here), not a bridge still starting.
    if (res.status === 404) return NO_LOCK
    if (!res.ok) return null
    return (await res.json()) as LockStatus
  } catch {
    return null // bridge not up yet
  }
}

export const unlockWithCode = (code: string) => post('/lock/unlock', { kind: 'code', code })
export const unlockWith = (kind: 'face' | 'voice', sample: number[]) => post('/lock/unlock', { kind, sample })
export const setCode = (code: string, current?: string) => post('/lock/setup', { code, current })
export const enroll = (kind: 'face' | 'voice', sample: number[], replace = false) =>
  post('/lock/enroll', { kind, sample, replace })
export const forget = (kind: 'face' | 'voice') => post('/lock/forget', { kind })
export const lockNow = () => post('/lock/now', {})
/** How much a speaker embedding sounds like the owner. Opens nothing. */
export const voiceCheck = (sample: number[]) => post('/lock/voice-check', { sample })
export const setPrefs = (prefs: { voiceOnly?: boolean }) => post('/lock/prefs', prefs)

let lastTouch = 0
/** Activity for the idle lock. Throttled: the bridge only needs it now and then. */
export function touch(): void {
  if (Date.now() - lastTouch < 30_000) return
  lastTouch = Date.now()
  void post('/lock/touch', {}).catch(() => {})
}
