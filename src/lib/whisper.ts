/**
 * Speech recognition on this machine: Whisper, run in the page.
 *
 * MERV has two other ways to hear. ElevenLabs Scribe, through the bridge,
 * needs a key. The browser's own SpeechRecognition needs Chrome or Edge, because
 * it is Google's cloud service behind a browser API, and in particular it does
 * not work in the desktop app: Electron is Chromium without Google's keys, so
 * the recogniser exists, starts, and fails every time with a 'network' error.
 *
 * This is the third way, and it needs nothing: Whisper (base.en) via
 * transformers.js, the same runtime Kokoro already uses for MERV's voice. A
 * one-time model download of about 80 MB, cached afterwards; then nothing
 * leaves the computer. It works on the clips the voice-activity detector
 * already cuts (vad.ts), exactly where Scribe would.
 */

type Asr = (
  audio: Float32Array,
  opts?: Record<string, unknown>,
) => Promise<{ text?: string } | Array<{ text?: string }>>

const MODEL = 'onnx-community/whisper-base.en'
const RATE = 16_000

let asr: Asr | null = null
let loading: Promise<Asr | null> | null = null
let failed = false
let progress = 0

export const loadProgress = () => progress
export const isReady = () => asr !== null
export const isUnavailable = () => failed
export let lastError = ''

/** Start the download early (during boot) so the first sentence isn't waiting. */
export async function load(): Promise<Asr | null> {
  if (asr) return asr
  if (failed) return null
  if (loading) return loading

  loading = (async () => {
    // Imported here, not at the top, so the tests can load this file in Node.
    const { loadRuntimeLocally } = await import('./onnx')
    await loadRuntimeLocally()
    const { pipeline } = await import('@huggingface/transformers')
    const progress_callback = (p: unknown) => {
      const pct = (p as { progress?: number })?.progress
      if (typeof pct === 'number') progress = pct / 100
    }
    // WebGPU when there is one: several times faster, which is the difference
    // between an answer that starts promptly and one that visibly lags. WASM
    // otherwise, which is slower but runs everywhere.
    const webgpu = 'gpu' in navigator
    for (const device of webgpu ? ['webgpu', 'wasm'] : ['wasm']) {
      try {
        const p = await pipeline('automatic-speech-recognition', MODEL, {
          device: device as 'webgpu' | 'wasm',
          dtype: device === 'webgpu' ? 'fp32' : 'q8',
          progress_callback,
        })
        progress = 1
        asr = p as unknown as Asr
        return asr
      } catch (err) {
        lastError = String((err as Error)?.message ?? err)
        console.warn(`[merv] local speech recognition failed on ${device}:`, err)
      }
    }
    failed = true
    return null
  })().finally(() => {
    loading = null
  })

  return loading
}

/**
 * Whisper was trained on subtitles, and on silence or a cough it will
 * cheerfully produce the words subtitles end with. The VAD keeps most silence
 * out; this catches the rest, plus the bracketed sound tags it emits.
 */
const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|you|(bye[ ,.!-]*)+|\.+)$/i

export function cleanTranscript(text: string): string {
  const t = text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return HALLUCINATIONS.test(t) ? '' : t
}

/** Decode a recorded clip (webm/opus, mp4/aac) to 16 kHz mono samples. */
export async function toSamples(blob: Blob): Promise<Float32Array> {
  const bytes = await blob.arrayBuffer()
  // decodeAudioData resamples to the context's own rate, so asking for a 16 kHz
  // context does the resampling Whisper needs in one step.
  const ctx = new OfflineAudioContext(1, 1, RATE)
  const audio = await ctx.decodeAudioData(bytes)
  if (audio.numberOfChannels === 1) return audio.getChannelData(0)
  const out = new Float32Array(audio.length)
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c)
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / audio.numberOfChannels
  }
  return out
}

/** One clip in, its words out. Throws if the model cannot be loaded. */
export async function transcribe(blob: Blob): Promise<string> {
  const model = await load()
  if (!model) throw new Error(lastError || 'local speech recognition is unavailable')
  const samples = await toSamples(blob)
  const out = await model(samples)
  const text = Array.isArray(out) ? out.map((o) => o.text ?? '').join(' ') : (out.text ?? '')
  return cleanTranscript(text)
}
