/**
 * What both launchers (start.mjs and remote.mjs) share: the hand-tracking
 * runtime copy, and running several long-lived children as one app that stops
 * together.
 */

import { spawn } from 'node:child_process'
import process from 'node:process'
import { cpSync, existsSync, mkdirSync } from 'node:fs'

/**
 * Put MediaPipe's WebAssembly where the page can actually load it.
 *
 * Hand tracking needs a WASM runtime, and the usual recipe fetches it from a
 * CDN. That fails here twice over. The page's CSP names no CDN in `script-src`,
 * and the runtime arrives as a script — so it is blocked, and the failure
 * surfaces as gesture control simply never starting. And a CDN import is a live
 * supply-chain dependency: executable code, re-resolved on every load, that we
 * do not control and cannot pin against being changed under us.
 *
 * Copying it out of node_modules solves both. It is served from our own origin,
 * so `'self'` covers it; and it is the exact bytes of the version in the
 * lockfile. It stays out of git — 34 MB of build output does not belong in a
 * repository — and is re-copied whenever it is missing, which costs nothing
 * after the first run.
 */
export function vendorWasm() {
  vendorSpeechRuntime()
  vendorFaceModels()
  const from = 'node_modules/@mediapipe/tasks-vision/wasm'
  const to = 'public/mediapipe'
  if (!existsSync(from)) return // gesture control is optional; carry on without it
  if (existsSync(`${to}/vision_wasm_internal.wasm`)) return
  try {
    mkdirSync(to, { recursive: true })
    cpSync(from, to, { recursive: true })
    console.log('  vendored the hand-tracking runtime into public/mediapipe.')
  } catch (err) {
    console.warn(`  could not vendor the hand-tracking runtime: ${err.message}`)
  }
}

/**
 * The same, for the ONNX runtime behind MERV's local voice (Kokoro) and local
 * hearing (Whisper). transformers.js points the runtime at a CDN by default;
 * the page's CSP refuses scripts from it, so both engines quietly failed to
 * load (and the error said to add an ElevenLabs key). Served from /ort/
 * instead; src/lib/onnx.ts points the runtime there.
 */
function vendorSpeechRuntime() {
  const from = 'node_modules/onnxruntime-web/dist'
  const to = 'public/ort'
  const files = [
    'ort-wasm-simd-threaded.mjs',
    'ort-wasm-simd-threaded.wasm',
    'ort-wasm-simd-threaded.jsep.mjs',
    'ort-wasm-simd-threaded.jsep.wasm',
  ]
  if (!existsSync(from)) return
  try {
    mkdirSync(to, { recursive: true })
    for (const f of files) {
      if (existsSync(`${from}/${f}`) && !existsSync(`${to}/${f}`)) cpSync(`${from}/${f}`, `${to}/${f}`)
    }
  } catch (err) {
    console.warn(`  could not vendor the speech runtime: ${err.message}`)
  }
}

/**
 * The face models for the lock screen's face unlock (src/lib/faceid.ts):
 * detection, the mesh that aligns a face, the descriptor that is matched, and
 * the two checks that reject photos and screens. About 10 MB, served from our
 * own origin so face unlock works offline and nothing about a face leaves the
 * computer.
 */
function vendorFaceModels() {
  const from = 'node_modules/@vladmandic/human/models'
  const to = 'public/human-models'
  const names = ['blazeface', 'facemesh', 'faceres', 'antispoof', 'liveness']
  if (!existsSync(from)) return
  try {
    mkdirSync(to, { recursive: true })
    for (const n of names) {
      for (const ext of ['json', 'bin']) {
        const f = `${n}.${ext}`
        if (existsSync(`${from}/${f}`) && !existsSync(`${to}/${f}`)) cpSync(`${from}/${f}`, `${to}/${f}`)
      }
    }
  } catch (err) {
    console.warn(`  could not vendor the face models: ${err.message}`)
  }
}

// A dim label per process, so the interleaved logs stay readable.
const paint = (tag, colour) => (line) =>
  line
    .toString()
    .split('\n')
    .filter((l) => l.length)
    // No colour (null) for logs that go to a file or the journal.
    .map((l) => (colour ? `\x1b[${colour}m${tag}\x1b[0m ${l}` : `${tag} ${l}`))
    .join('\n')

const children = []

export function run(name, command, args, colour, env) {
  const label = paint(name, colour)
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    shell: false,
  })
  child.stdout.on('data', (d) => process.stdout.write(label(d) + '\n'))
  child.stderr.on('data', (d) => process.stderr.write(label(d) + '\n'))
  // A command that is not installed fails here rather than on 'exit', and an
  // unhandled 'error' event would crash the launcher with a stack trace.
  child.on('error', (err) => {
    console.error(`${colour ? `\x1b[${colour}m${name}\x1b[0m` : name} could not start: ${err.message}`)
    shutdown(1)
  })
  child.on('exit', (code) => {
    // If either half dies the other is useless, so take the whole thing down
    // rather than leave a half-running app that looks alive but cannot answer.
    console.log(`${colour ? `\x1b[${colour}m${name}\x1b[0m` : name} exited (${code}); stopping the rest.`)
    shutdown(code ?? 0)
  })
  children.push(child)
  return child
}

let stopping = false
export function shutdown(code) {
  if (stopping) return
  stopping = true
  for (const c of children) {
    try {
      c.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code), 300)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

