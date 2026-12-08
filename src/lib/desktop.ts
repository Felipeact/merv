/**
 * What the desktop app hands the page (desktop/preload.cjs). Absent in a
 * browser, so every use is behind a null check.
 */

export type UpdateOffer = { version: string; current: string }

type Desktop = {
  /** Called when a newer MERV is ready to offer. */
  onUpdateOffer(fn: (offer: UpdateOffer) => void): void
  /** MERV has asked about this version; the app won't offer it again today. */
  updateOffered(version: string): void
  /** Install the offered update, as a terminal for MERV Core (see TERMINAL). */
  installUpdate(): Promise<{ ok: boolean; version?: string; error?: string; already?: boolean }>
  /** The window was shown (true) or hidden/minimised (false). */
  onWindowShown(fn: (shown: boolean) => void): void
  /** This computer, for the brain to act on (desktop/device.cjs). Null when
   *  app control is off. Missing on apps older than 0.1.23. */
  deviceInfo?(): Promise<{ name: string; platform: string; terminal?: boolean } | null>
  /** A shell on this computer, for the Terminal app (desktop/terminal.cjs). */
  termOpen?(tid: string, cols: number, rows: number): void
  termWrite?(tid: string, d: string): void
  termClose?(tid: string): void
  onTerm?(fn: (kind: 'data' | 'end', tid: string, text: string, code?: number) => void): void
  deviceOp?(op: string, args: Record<string, unknown>): Promise<{ text?: string; error?: string; data?: string; mimeType?: string }>
}

export const desktop: Desktop | null =
  (globalThis as { mervDesktop?: Desktop }).mervDesktop ?? null

/**
 * The desktop app as a terminal for MERV Core: its page comes from the Core
 * over Tailscale (https), not from its own loopback server (http). The brain
 * is on the Core then, so it can't install this app's updates; the page does.
 */
export const TERMINAL = desktop !== null && typeof location !== 'undefined' && location.protocol === 'https:'

/**
 * Whether the desktop app's window is showing, for anything that only matters
 * while someone can see it. One subscription to the app, shared, so components
 * that mount and unmount don't pile listeners up on it.
 */
const shownListeners = new Set<(shown: boolean) => void>()
let shownNow = true
desktop?.onWindowShown((shown) => {
  shownNow = shown
  for (const fn of shownListeners) fn(shown)
})

export function watchWindowShown(fn: (shown: boolean) => void): () => void {
  shownListeners.add(fn)
  fn(shownNow)
  return () => shownListeners.delete(fn)
}
