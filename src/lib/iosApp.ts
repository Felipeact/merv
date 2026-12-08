/**
 * The MERV iPhone app shows this page in a web view and listens on a
 * "merv" message channel. In Safari or the desktop app none of this exists
 * and every helper does nothing.
 */
type Action = 'ready' | 'voice' | 'settings' | 'reload'

interface Channel {
  postMessage(body: unknown): void
}

function channel(): Channel | null {
  if (typeof navigator === 'undefined' || !navigator.userAgent.includes('MERV-iOS')) return null
  const w = window as unknown as { webkit?: { messageHandlers?: { merv?: Channel } } }
  return w.webkit?.messageHandlers?.merv ?? null
}

/** True inside the iPhone app (a version that has the message channel). */
export const inIosApp = channel() !== null

export function postToApp(action: Action, extra: Record<string, unknown> = {}): boolean {
  const c = channel()
  if (!c) return false
  try {
    c.postMessage({ action, ...extra })
    return true
  } catch {
    return false
  }
}
