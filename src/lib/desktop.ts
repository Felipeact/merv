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
}

export const desktop: Desktop | null =
  (globalThis as { mervDesktop?: Desktop }).mervDesktop ?? null
