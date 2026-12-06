import { useEffect, useRef } from 'react'
import { useStore, type Phase } from '../store'

/**
 * The orb: MERV's "I'm here" signal on the command centre and on a phone.
 *
 * The full-screen reactor already says this in the core view, but on the
 * dashboard (which is what a phone shows) MERV waking up was a status word in a
 * panel, easy to miss from arm's length. This is the assistant-orb convention
 * people already read without thinking: a glowing sphere rises at the bottom of
 * the screen when he hears his name, breathes with your voice while listening,
 * swirls while thinking, and fades away when he's done.
 *
 * Colour follows the phase so the state is legible without reading anything:
 * cyan listening, violet thinking, amber running a tool, white-cyan speaking.
 *
 * `pointer-events: none` throughout, and not as a nicety. Hand control aims by
 * elementFromPoint, and a fixed overlay that catches hits silently breaks every
 * pinch under it (see the long note in Ignition.tsx).
 *
 * The mic level changes every frame, so it is written straight to a CSS
 * variable rather than through React state: re-rendering at 60 Hz to move one
 * scale factor would be all cost and no benefit.
 */

const AWAKE: Phase[] = ['waking', 'listening', 'thinking', 'tooling', 'speaking']

const LABEL: Partial<Record<Phase, string>> = {
  waking: 'MERV',
  listening: 'Listening',
  thinking: 'Thinking',
  tooling: 'Working',
  speaking: 'MERV',
}

export function Orb() {
  const phase = useStore((s) => s.phase)
  const ref = useRef<HTMLDivElement>(null)
  const awake = AWAKE.includes(phase)

  useEffect(() => {
    if (!awake) return
    let smooth = 0
    // Eased toward the live level so the orb swells and settles rather than
    // jittering with every syllable.
    return useStore.subscribe((s) => {
      smooth += (s.level - smooth) * 0.35
      ref.current?.style.setProperty('--orb-level', smooth.toFixed(3))
    })
  }, [awake])

  return (
    <div className="orb-wrap" data-awake={awake ? '1' : '0'} data-phase={phase} aria-hidden>
      <div className="orb-edge" />
      <div className="orb" ref={ref}>
        <span className="orb-blob orb-blob-a" />
        <span className="orb-blob orb-blob-b" />
        <span className="orb-blob orb-blob-c" />
        <span className="orb-shine" />
      </div>
      <div className="orb-label">{LABEL[phase] ?? ''}</div>
    </div>
  )
}
