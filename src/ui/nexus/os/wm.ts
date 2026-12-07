/**
 * MERV's windows: several apps open at once, each one draggable, resizable,
 * minimisable and closable, with the last one touched on top. Where each app's
 * window was is remembered, so it opens where it was left.
 *
 * On a phone there is no room to overlap: a window fills the screen between
 * the top bar and the dock, and the others wait minimised.
 */
import { create } from 'zustand'

export type Rect = { x: number; y: number; w: number; h: number }

export type Win = Rect & {
  /** The app's id; one window per app. */
  id: string
  z: number
  min: boolean
  max: boolean
  /** Asked for by whoever opened it ("open this page", "this device"). */
  arg?: unknown
  /** Bumped when it is opened again with a new arg, so the app can follow. */
  rev: number
}

type WM = {
  wins: Win[]
  top: number
  open: (id: string, arg?: unknown, size?: Partial<Rect>) => void
  close: (id: string) => void
  focus: (id: string) => void
  minimize: (id: string) => void
  toggleMax: (id: string) => void
  place: (id: string, r: Partial<Rect>) => void
  closeTop: () => boolean
}

const KEY = 'merv.wm.rects'
function saved(): Record<string, Rect> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Rect>
  } catch {
    return {}
  }
}
function remember(id: string, r: Rect) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...saved(), [id]: { x: r.x, y: r.y, w: r.w, h: r.h } }))
  } catch {
    /* private mode */
  }
}

/** Keeps a window reachable: its title bar on screen, never bigger than it. */
export function clampRect(r: Rect): Rect {
  const vw = typeof window === 'undefined' ? 1440 : window.innerWidth
  const vh = typeof window === 'undefined' ? 900 : window.innerHeight
  const w = Math.max(300, Math.min(r.w, vw - 16))
  const h = Math.max(220, Math.min(r.h, vh - 90))
  const x = Math.max(8 - w + 120, Math.min(r.x, vw - 120))
  const y = Math.max(56, Math.min(r.y, vh - 60))
  return { x, y, w, h }
}

/** Each app's preferred size, filled in by the registry. */
export const defaultSizes: Record<string, { w: number; h: number }> = {}

function firstRect(id: string, size_: Partial<Rect> | undefined, n: number): Rect {
  const size: Partial<Rect> | undefined = size_ ?? defaultSizes[id]
  const s = saved()[id]
  if (s) return clampRect(s)
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = size?.w ?? Math.min(880, vw - 80)
  const h = size?.h ?? Math.min(620, vh - 220)
  // Each new window a little down and right of the last, like a desk.
  const off = (n % 6) * 28
  return clampRect({ x: size?.x ?? (vw - w) / 2 + off - 70, y: size?.y ?? 84 + off, w, h })
}

export const useWM = create<WM>((set, get) => ({
  wins: [],
  top: 10,
  open: (id, arg, size) => {
    const { wins, top } = get()
    const had = wins.find((w) => w.id === id)
    if (had) {
      set({
        top: top + 1,
        wins: wins.map((w) =>
          w.id === id ? { ...w, min: false, z: top + 1, ...(arg !== undefined ? { arg, rev: w.rev + 1 } : {}) } : w,
        ),
      })
      return
    }
    const r = firstRect(id, size, wins.length)
    set({ top: top + 1, wins: [...wins, { id, ...r, z: top + 1, min: false, max: false, arg, rev: 0 }] })
  },
  close: (id) => set({ wins: get().wins.filter((w) => w.id !== id) }),
  focus: (id) => {
    const { wins, top } = get()
    const w = wins.find((x) => x.id === id)
    if (!w || w.z === top) return
    set({ top: top + 1, wins: wins.map((x) => (x.id === id ? { ...x, z: top + 1 } : x)) })
  },
  minimize: (id) => set({ wins: get().wins.map((w) => (w.id === id ? { ...w, min: true } : w)) }),
  toggleMax: (id) => set({ wins: get().wins.map((w) => (w.id === id ? { ...w, max: !w.max } : w)) }),
  place: (id, r) =>
    set({
      wins: get().wins.map((w) => {
        if (w.id !== id) return w
        const next = { ...w, ...clampRect({ x: r.x ?? w.x, y: r.y ?? w.y, w: r.w ?? w.w, h: r.h ?? w.h }) }
        remember(id, next)
        return next
      }),
    }),
  /** Escape: the window on top goes. False when there is none. */
  closeTop: () => {
    const open = get().wins.filter((w) => !w.min)
    if (!open.length) return false
    const top = open.reduce((a, b) => (b.z > a.z ? b : a))
    get().close(top.id)
    return true
  },
}))

export const openApp = (id: string, arg?: unknown) => useWM.getState().open(id, arg)
