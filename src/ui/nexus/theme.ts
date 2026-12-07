import type { CSSProperties } from 'react'
import type { Phase } from '../../store'

/**
 * The look of the command centre: a dark glass interface with one colour per
 * kind of thing — cyan for MERV himself, purple for memory, green for live and
 * healthy, amber for work in progress, sky for search and the network.
 */

export const C = {
  cyan: '#00f5ff',
  purple: '#a855f7',
  green: '#22c55e',
  amber: '#f59e0b',
  sky: '#0ea5e9',
  pink: '#ec4899',
  red: '#ef4444',
  slate: '#64748b',
} as const

export const orb: CSSProperties = { fontFamily: 'Orbitron, sans-serif' }
export const mono: CSSProperties = { fontFamily: '"Share Tech Mono", monospace' }
export const raj: CSSProperties = { fontFamily: 'Rajdhani, sans-serif' }

/** The glass every panel sits in, edged in the panel's own colour. */
export const glass = (accent: string): CSSProperties => ({
  background: 'rgba(0, 10, 28, 0.65)',
  backdropFilter: 'blur(20px)',
  WebkitBackdropFilter: 'blur(20px)',
  border: `1px solid ${accent}20`,
  borderRadius: 16,
  boxShadow: '0 0 30px rgba(0,0,0,0.4), inset 0 0 20px rgba(0,0,0,0.3)',
})

export type CoreLook = { color: string; label: string; sub: string; pulse: number; glow: string; ring: string; busy: boolean }

const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** How the core looks in each of MERV's phases. */
export function coreLook(phase: Phase, tool: string | null, accent?: string | null): CoreLook {
  const base: Record<Phase, Omit<CoreLook, 'glow' | 'ring'>> = {
    offline: { color: '#3a8fa3', label: 'OFFLINE', sub: 'TAP THE CORE TO INITIALISE', pulse: 4, busy: false },
    boot: { color: C.cyan, label: 'BOOTING', sub: 'RUNNING SYSTEM CHECKS', pulse: 0.8, busy: true },
    dormant: { color: C.cyan, label: 'STANDBY', sub: 'SAY “HEY MERV” OR TAP THE CORE', pulse: 3, busy: false },
    waking: { color: C.cyan, label: 'ONLINE', sub: 'MERV CORE ONLINE', pulse: 1.2, busy: false },
    listening: { color: C.green, label: 'LISTENING', sub: 'VOICE RECOGNITION ACTIVE', pulse: 0.8, busy: false },
    thinking: { color: C.amber, label: 'PROCESSING', sub: 'THINKING IT THROUGH', pulse: 0.4, busy: true },
    tooling: { color: C.amber, label: 'WORKING', sub: tool ? `RUNNING ${tool.replace(/^mcp__\w+__/, '').toUpperCase()}` : 'RUNNING A TOOL', pulse: 0.4, busy: true },
    speaking: { color: C.purple, label: 'RESPONDING', sub: 'SPEAKING', pulse: 0.6, busy: false },
  }
  const b = base[phase]
  const color = accent ?? b.color
  return { ...b, color, glow: rgba(color, phase === 'dormant' || phase === 'offline' ? 0.5 : 0.6), ring: rgba(color, 0.4) }
}

/** `#rrggbb` → `r, g, b`, for the few places that need a translucent tint. */
export const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`
}
