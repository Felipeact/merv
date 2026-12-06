/**
 * Voice unlock: a speaker embedding (what a voice sounds like, not what it
 * says) for the bridge to compare.
 *
 * WavLM fine-tuned for speaker verification, run in this page with
 * transformers.js, like Whisper. A one-time download (about 100 MB), then it
 * works offline and the recording never leaves the computer. A recording of
 * the person can fool it, which is why the code always remains the lock.
 */

import { toSamples } from './whisper'

const MODEL = 'Xenova/wavlm-base-plus-sv'

type Extractor = (samples: Float32Array) => Promise<number[]>
let extractor: Extractor | null = null
let loading: Promise<Extractor> | null = null

async function load(): Promise<Extractor> {
  if (extractor) return extractor
  if (loading) return loading
  loading = (async () => {
    const { loadRuntimeLocally } = await import('./onnx')
    await loadRuntimeLocally()
    const { AutoProcessor, WavLMForXVector } = await import('@huggingface/transformers')
    const processor = await AutoProcessor.from_pretrained(MODEL)
    // On the graphics chip when there is one, like Whisper: several times
    // faster, which matters now that it runs on what you say to MERV.
    let model
    try {
      if (!('gpu' in navigator)) throw new Error('no WebGPU')
      model = await WavLMForXVector.from_pretrained(MODEL, { device: 'webgpu', dtype: 'fp32' })
    } catch {
      model = await WavLMForXVector.from_pretrained(MODEL, { dtype: 'q8' })
    }
    extractor = async (samples) => {
      const inputs = await processor(samples)
      const out = (await model(inputs)) as { embeddings: { data: Float32Array } }
      return Array.from(out.embeddings.data)
    }
    return extractor
  })().finally(() => {
    loading = null
  })
  return loading
}

export const preload = () => void load().catch(() => {})

/** The speaker embedding of 16 kHz mono samples. */
export async function embed(samples: Float32Array): Promise<number[]> {
  return (await load())(samples)
}

/** Record `ms` of the microphone and return its speaker embedding. */
export async function listen(ms = 3500, onLevel?: (level: number) => void): Promise<number[]> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  try {
    const ready = load()
    const rec = new MediaRecorder(stream)
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => chunks.push(e.data)
    const done = new Promise<void>((r) => (rec.onstop = () => r()))
    // A simple level meter, so the person can see it is hearing them.
    const ctx = new AudioContext()
    const an = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Uint8Array(an.fftSize)
    const meter = setInterval(() => {
      an.getByteTimeDomainData(buf)
      let peak = 0
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128)
      onLevel?.(peak)
    }, 60)
    rec.start()
    await new Promise((r) => setTimeout(r, ms))
    rec.stop()
    await done
    clearInterval(meter)
    void ctx.close()
    const samples = await toSamples(new Blob(chunks, { type: rec.mimeType }))
    return (await ready)(samples)
  } finally {
    for (const t of stream.getTracks()) t.stop()
  }
}
