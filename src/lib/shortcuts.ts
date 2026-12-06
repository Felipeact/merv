/**
 * Running an Apple Shortcut from the page.
 *
 * The bridge decides to run one (bridge/phone.mjs) and pushes the name here,
 * because only the device the interface is open on can open its own Shortcuts
 * app. On an iPhone, iPad or Mac, `shortcuts://` hands the Shortcut over; iOS
 * asks once whether this page may open Shortcuts, and switches apps to run it.
 *
 * Anywhere else the URL would silently do nothing, which reads as MERV saying
 * he did something he didn't, so that case is reported instead.
 */

export function canRunShortcuts(): boolean {
  const ua = navigator.userAgent
  // iPadOS reports itself as a Mac; the touch points give it away. Either way
  // both have Shortcuts, so the distinction does not matter here.
  return /iPhone|iPad|iPod|Macintosh|Mac OS X/.test(ua)
}

export function shortcutUrl(name: string, input = ''): string {
  const q = new URLSearchParams({ name })
  if (input) {
    q.set('input', 'text')
    q.set('text', input)
  }
  // URLSearchParams writes spaces as '+', which Shortcuts takes literally in a
  // name ("Call+Mom" is not "Call Mom"). Percent-encoding is what it expects.
  return `shortcuts://run-shortcut?${q.toString().replace(/\+/g, '%20')}`
}

/** Returns an error message, or null once the hand-off has been made. */
export function runShortcut(name: string, input = ''): string | null {
  if (!canRunShortcuts()) {
    return `"${name}" is an Apple Shortcut — open MERV on your iPhone to run it.`
  }
  window.location.href = shortcutUrl(name, input)
  return null
}
