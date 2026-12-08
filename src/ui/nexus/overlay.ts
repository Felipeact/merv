import { create } from 'zustand'

/** Which full-screen overlay is up: the launcher, settings, the system check or hand control. */
export type Overlay = 'apps' | 'settings' | 'scan' | 'gesture' | null
export const useOverlay = create<{ open: Overlay; set: (o: Overlay) => void }>((set) => ({
  open: null,
  set: (open) => set({ open }),
}))
export const openOverlay = (o: Overlay) => useOverlay.getState().set(o)
