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
  /** The window was shown (true) or hidden/minimised (false). */
  onWindowShown(fn: (shown: boolean) => void): void
}

export const desktop: Desktop | null =
  (globalThis as { mervDesktop?: Desktop }).mervDesktop ?? null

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
