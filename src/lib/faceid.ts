/**
 * Face unlock: a face descriptor from the camera, for the bridge to compare.
 *
 * @vladmandic/human runs entirely in this page, with its models served from
 * our own /human-models/ (copied there by scripts/procs.mjs), so no picture
 * and no measurement of a face leaves the computer. Besides the descriptor it
 * runs two checks meant to tell a live face from a photo or a screen; a frame
 * that fails them is not sent at all. They help, they are not proof, which is
 * why the code always remains the lock (bridge/lock.mjs).
 */

import type { Human } from '@vladmandic/human'

let human: Human | null = null
let loading: Promise<Human> | null = null

/** Below these a frame is treated as a photo or a screen, and not sent. */
const REAL_MIN = 0.5
const LIVE_MIN = 0.5

async function load(): Promise<Human> {
  if (human) return human
  if (loading) return loading
  loading = (async () => {
    const { Human } = await import('@vladmandic/human')
    const config = {
      modelBasePath: new URL('human-models/', document.baseURI).href,
      backend: 'webgl' as const,
      debug: false,
      cacheSensitivity: 0,
      filter: { enabled: false },
      face: {
        enabled: true,
        detector: { maxDetected: 1, rotation: true, return: false },
        mesh: { enabled: true },
        iris: { enabled: false },
        attention: { enabled: false },
        emotion: { enabled: false },
        description: { enabled: true },
        antispoof: { enabled: true },
        liveness: { enabled: true },
        gear: { enabled: false },
      },
      body: { enabled: false },
      hand: { enabled: false },
      object: { enabled: false },
      gesture: { enabled: false },
      segmentation: { enabled: false },
    }
    // WebGL where there is one (every normal PC). Without it (a remote
    // desktop, a broken driver) the CPU: slow but it works, where Human's own
    // fallback would reach for WebAssembly files this app does not ship.
    const gl = document.createElement('canvas').getContext('webgl2')
    const h = new Human({ ...config, backend: gl ? 'webgl' : 'cpu' })
    await h.load()
    human = h
    return h
  })().finally(() => {
    loading = null
  })
  return loading
}

export type FaceScan =
  | { kind: 'none' }
  | { kind: 'spoof' }
  | { kind: 'face'; descriptor: number[] }

/** One look at the camera. */
export async function scan(video: HTMLVideoElement): Promise<FaceScan> {
  const h = await load()
  const res = await h.detect(video)
  const face = res.face[0]
  if (!face?.embedding?.length) return { kind: 'none' }
  if ((face.real ?? 0) < REAL_MIN || (face.live ?? 0) < LIVE_MIN) return { kind: 'spoof' }
  return { kind: 'face', descriptor: Array.from(face.embedding) }
}

export async function startCamera(video: HTMLVideoElement): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
    audio: false,
  })
  video.srcObject = stream
  await video.play()
  return stream
}

export function stopCamera(stream: MediaStream | null): void {
  for (const t of stream?.getTracks() ?? []) t.stop()
}

/** Start loading while the person types, so the first look is quick. */
export const preload = () => void load().catch(() => {})
