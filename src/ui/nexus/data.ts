import { create } from 'zustand'
import { useEffect, useState } from 'react'
import { useStore } from '../../store'

/**
 * Small bits of state only the command centre needs: a short history of the
 * system figures for the sparklines, and the toasts in the corner.
 */

const KEEP = 25

type Hist = { cpu: number[]; ram: number[]; disk: number[]; lat: number[] }
export const useHistory = create<Hist>(() => ({ cpu: [], ram: [], disk: [], lat: [] }))

let lastAt = 0
useStore.subscribe((s) => {
  const d = s.dash
  if (!d || d.now === lastAt) return
  lastAt = d.now
  const push = (a: number[], v: number) => [...a, v].slice(-KEEP)
  useHistory.setState((h) => ({
    cpu: push(h.cpu, d.system.cpu),
    ram: push(h.ram, d.system.ram),
    disk: push(h.disk, d.system.disk),
    lat: push(h.lat, d.system.network.latencyMs ?? 0),
  }))
})

export type Toast = { id: string; type: 'info' | 'success' | 'warning' | 'error'; title: string; message: string }
type Toasts = { items: Toast[]; push: (t: Omit<Toast, 'id'>) => void; drop: (id: string) => void }

export const useToasts = create<Toasts>((set) => ({
  items: [],
  push: (t) => {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    set((s) => ({ items: [...s.items.slice(-3), { ...t, id }] }))
    setTimeout(() => set((s) => ({ items: s.items.filter((x) => x.id !== id) })), 6000)
  },
  drop: (id) => set((s) => ({ items: s.items.filter((x) => x.id !== id) })),
}))

export const notify = (t: Omit<Toast, 'id'>) => useToasts.getState().push(t)

/** Whether the screen is phone-sized. */
export function usePhone() {
  const q = '(max-width: 760px)'
  const [phone, setPhone] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setPhone(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return phone
}

export const fmtUptime = (s: number) => {
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : `${h}h ${m}m`
}
