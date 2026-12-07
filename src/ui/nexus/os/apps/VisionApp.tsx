import { useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, Eye, ImageDown, ScanFace, Boxes } from 'lucide-react'
import { FaceDetector, FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision'
import { cameraStream, grabFrame, holdCamera, releaseCamera } from '../../../../lib/camera'
import { mono, raj } from '../../theme'
import { os } from '../api'
import { AskBox, Bar, Btn, Empty, Err, Markdown } from '../ui'
import { notify } from '../../data'

const OBJECT_MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite'
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite'

type Box = { x: number; y: number; w: number; h: number; label: string; score: number; face?: boolean }
type Mode = 'objects' | 'faces' | 'off'

let detectors: Promise<{ objects: ObjectDetector; faces: FaceDetector }> | null = null
function loadDetectors() {
  detectors ??= (async () => {
    const vision = await FilesetResolver.forVisionTasks('/mediapipe')
    const [objects, faces] = await Promise.all([
      ObjectDetector.createFromOptions(vision, { baseOptions: { modelAssetPath: OBJECT_MODEL, delegate: 'GPU' }, runningMode: 'VIDEO', scoreThreshold: 0.4, maxResults: 12 }),
      FaceDetector.createFromOptions(vision, { baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' }, runningMode: 'VIDEO', minDetectionConfidence: 0.5 }),
    ])
    return { objects, faces }
  })().catch((e) => {
    detectors = null
    throw e
  })
  return detectors
}

/**
 * The camera, with what is in front of it labelled live (on this device; no
 * picture leaves it for that), and MERV answering about a frame when asked.
 * The camera turns on only when the button is pressed, and off when the
 * window closes or is minimised.
 */
export default function VisionApp() {
  const [on, setOn] = useState(false)
  const [mode, setMode] = useState<Mode>('objects')
  const [boxes, setBoxes] = useState<Box[]>([])
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<string>('')
  const [asking, setAsking] = useState(false)
  const [fps, setFps] = useState(0)
  const vid = useRef<HTMLVideoElement>(null)
  const held = useRef(false)

  async function start() {
    setError(null)
    try {
      await holdCamera()
      held.current = true
      const s = cameraStream()
      if (vid.current && s) {
        vid.current.srcObject = s
        await vid.current.play().catch(() => {})
      }
      setOn(true)
    } catch (e) {
      setError(`The camera did not open: ${(e as Error).message}`)
    }
  }
  function stop() {
    if (held.current) releaseCamera()
    held.current = false
    setOn(false)
    setBoxes([])
  }
  useEffect(() => () => {
    if (held.current) releaseCamera()
  }, [])

  // Detection loop, about ten times a second.
  useEffect(() => {
    if (!on || mode === 'off') {
      setBoxes([])
      return
    }
    let stopped = false
    let last = 0
    let frames = 0
    let since = performance.now()
    let raf = 0
    loadDetectors()
      .then((d) => {
        const tick = () => {
          if (stopped) return
          const v = vid.current
          const now = performance.now()
          if (v && v.readyState >= 2 && now - last > 95) {
            last = now
            const out: Box[] = []
            if (mode === 'objects') {
              const r = d.objects.detectForVideo(v, now)
              for (const det of r.detections) {
                const b = det.boundingBox
                const c = det.categories[0]
                if (b && c) out.push({ x: b.originX / v.videoWidth, y: b.originY / v.videoHeight, w: b.width / v.videoWidth, h: b.height / v.videoHeight, label: c.categoryName, score: c.score })
              }
            } else {
              const r = d.faces.detectForVideo(v, now)
              for (const det of r.detections) {
                const b = det.boundingBox
                if (b) out.push({ x: b.originX / v.videoWidth, y: b.originY / v.videoHeight, w: b.width / v.videoWidth, h: b.height / v.videoHeight, label: 'face', score: det.categories[0]?.score ?? 0, face: true })
              }
            }
            setBoxes(out)
            frames++
            if (now - since > 1000) {
              setFps(frames)
              frames = 0
              since = now
            }
          }
          raf = requestAnimationFrame(tick)
        }
        tick()
      })
      .catch((e) => setError(`Detection could not start: ${(e as Error).message}`))
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
    }
  }, [on, mode])

  async function ask(q: string) {
    if (!on) return
    setAsking(true)
    setAnswer('')
    try {
      const f = grabFrame()
      const seen = boxes.length ? ` (On-device detection sees: ${[...new Set(boxes.map((b) => b.label))].join(', ')}.)` : ''
      const r = await os.ask(q + seen, 'vision', f)
      setAnswer(r.text)
    } catch (e) {
      setAnswer(`**Could not ask MERV:** ${(e as Error).message}`)
    } finally {
      setAsking(false)
    }
  }

  async function snapshot() {
    try {
      const f = grabFrame()
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))
      const name = `Vision/snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`
      await os.upload(0, name, new Blob([bytes], { type: f.mimeType }))
      notify({ type: 'success', title: 'Snapshot saved', message: `In Files: ${name}` })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const counts = boxes.reduce<Record<string, number>>((m, b) => ((m[b.label] = (m[b.label] ?? 0) + 1), m), {})
  const top = boxes.reduce((m, b) => Math.max(m, b.score), 0)

  return (
    <div className="ap-split">
      <div className="ap-col">
        <Bar>
          {on ? (
            <Btn tone="red" onClick={stop}>
              <CameraOff size={13} /> CAMERA OFF
            </Btn>
          ) : (
            <Btn onClick={() => void start()}>
              <Camera size={13} /> TURN ON CAMERA
            </Btn>
          )}
          <Btn tone={mode === 'objects' ? 'cyan' : 'ghost'} small onClick={() => setMode('objects')} title="Objects">
            <Boxes size={13} /> OBJECTS
          </Btn>
          <Btn tone={mode === 'faces' ? 'purple' : 'ghost'} small onClick={() => setMode('faces')} title="Faces">
            <ScanFace size={13} /> FACES
          </Btn>
          <Btn tone="ghost" small onClick={() => void snapshot()} disabled={!on} title="Save a snapshot to Files">
            <ImageDown size={13} />
          </Btn>
          {on && (
            <span className="ap-live red" style={{ ...mono }}>
              ● CAMERA ON · {fps} FPS
            </span>
          )}
        </Bar>
        <Err text={error} />
        <div className="vi-stage">
          <video ref={vid} muted playsInline className="vi-video" style={{ display: on ? 'block' : 'none' }} />
          {on &&
            boxes.map((b, i) => (
              <div
                key={i}
                className={`vi-box ${b.face ? 'face' : ''}`}
                style={{ left: `${(1 - b.x - b.w) * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
              >
                <span style={{ ...mono }}>
                  {b.label.toUpperCase()} {Math.round(b.score * 100)}%
                </span>
              </div>
            ))}
          {on && <div className="vi-scan" />}
          {!on && (
            <Empty icon={<Eye size={34} />} title="The camera is off" sub="IT TURNS ON ONLY WHEN YOU PRESS THE BUTTON">
              <small style={{ ...raj, opacity: 0.6, maxWidth: 380, textAlign: 'center' }}>
                Objects and faces are found on this device. A picture goes to MERV only when you ask him about it.
              </small>
            </Empty>
          )}
        </div>
      </div>
      <aside className="ap-side">
        <div className="ap-label" style={{ ...mono }}>DETECTED</div>
        <div className="vi-counts">
          {Object.keys(counts).length === 0 && <small style={{ ...mono, opacity: 0.4 }}>{on ? 'NOTHING YET' : '—'}</small>}
          {Object.entries(counts).map(([k, n]) => (
            <span key={k} style={{ ...raj }}>
              {k} <b>×{n}</b>
            </span>
          ))}
        </div>
        <div className="ap-label" style={{ ...mono }}>CONFIDENCE</div>
        <div className="ap-meter">
          <i style={{ width: `${Math.round(top * 100)}%` }} />
        </div>
        <div className="ap-label" style={{ ...mono }}>ASK MERV ABOUT THIS</div>
        <AskBox placeholder={on ? 'What am I holding? Read this label…' : 'Turn the camera on first'} onAsk={(q) => void ask(q)} busy={asking} />
        <div className="ap-answer">{answer ? <Markdown text={answer} /> : asking ? <small style={{ ...mono }}>MERV IS LOOKING…</small> : null}</div>
      </aside>
    </div>
  )
}
