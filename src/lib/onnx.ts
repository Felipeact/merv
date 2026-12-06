/**
 * Where the ONNX runtime (behind Kokoro and Whisper) loads its WebAssembly
 * from: this page's own /ort/ folder (copied there by scripts/procs.mjs).
 *
 * transformers.js otherwise points it at cdn.jsdelivr.net, which the page's CSP
 * refuses scripts from, so both engines failed to load. Our own origin is also
 * the only source that is guaranteed to match the installed version, and the
 * desktop app works offline once the models are cached.
 */
let done = false

export async function loadRuntimeLocally(): Promise<void> {
  if (done) return
  const { env } = await import('@huggingface/transformers')
  const wasm = env.backends.onnx.wasm
  if (wasm) wasm.wasmPaths = new URL('ort/', document.baseURI).href
  done = true
}
