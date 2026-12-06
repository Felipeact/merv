/**
 * Only your voice: speech from anyone else in the room is ignored.
 *
 * On when voice unlock is set up (and "Only answer my voice" is left on in
 * Lock settings). Each thing the microphone catches is turned into a speaker
 * embedding, the same as for voice unlock, and the bridge says how much it
 * sounds like the samples from setup (bridge/lock.mjs, VOICE_OWNER). A TV, a
 * call on speaker, or someone else saying "Merv" is dropped before it can wake
 * him or become part of a question.
 *
 * It errs towards hearing you: clips too short to judge (a bare "yes") pass,
 * and if the check itself fails the speech passes rather than MERV going deaf.
 * Only on this computer: the phone's microphone is close to your mouth and the
 * lock, with your samples, is for this computer only.
 */

import { lockStatus, voiceCheck } from './lock'
import { embed, preload } from './voiceid'
import { toSamples } from './whisper'

/** Under this, a clip is too short for the embedding to mean much. */
const MIN_SAMPLES = 16_000 * 0.8
const RECHECK_MS = 30_000

let on = false
let checkedAt = 0

async function enabled(): Promise<boolean> {
  if (Date.now() - checkedAt < RECHECK_MS) return on
  checkedAt = Date.now()
  const st = await lockStatus()
  const was = on
  on = Boolean(st?.enabled && !st.locked && st.voice && st.voiceOnly)
  if (on && !was) preload()
  return on
}

/** Ask again soon, e.g. after voice setup changed. */
export function refreshVoiceGate(): void {
  checkedAt = 0
}

export type GateVerdict = { ok: boolean; score?: number }

/** Is this recording the owner speaking? */
export async function fromOwner(blob: Blob): Promise<GateVerdict> {
  try {
    if (!(await enabled())) return { ok: true }
    const samples = await toSamples(blob)
    if (samples.length < MIN_SAMPLES) return { ok: true }
    const r = await voiceCheck(await embed(samples))
    if (!r.ok || typeof r.owner !== 'boolean') return { ok: true }
    return { ok: r.owner, score: r.score }
  } catch {
    return { ok: true }
  }
}

/** Start checking (and loading the voice model) before the first word. */
export const warmVoiceGate = () => void enabled().catch(() => {})
