// Remote access: the page's own server forwarding /bridge to the bridge.
//
//   node --test test/
//
// Starts the real bridge and the Vite dev server (the same proxy config serves
// `vite preview`, which `npm run remote` uses) and checks that a phone on the
// tailnet gets through while nobody else does. Nothing here talks to Claude.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { connect, createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PUBLIC = 'box.tail1234.ts.net'
const ORIGIN = `https://${PUBLIC}`

function freePort() {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

/** Spawn a child and resolve once its output matches `ready`. */
function start(args, env, ready) {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`did not start: ${log}`))
    }, 30_000)
    const onData = (d) => {
      // Strip colour codes: Vite colours its output where it thinks it may (it
      // does on Windows CI), and "Local" + reset + ":" no longer reads "Local:".
      log += String(d).replace(/\x1b\[[0-9;]*m/g, '')
      if (ready.test(log)) {
        clearTimeout(timer)
        resolve(child)
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`exited ${code}: ${log}`))
    })
  })
}

function get(port, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers, timeout: 5000 }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.end()
  })
}

/** Raw WebSocket handshake through the page server; resolves the status code. */
function wsHandshake(port, path, headers) {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port, timeout: 5000 })
    s.once('timeout', () => {
      s.destroy()
      resolve('timeout')
    })
    s.once('connect', () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      ]
      s.write(lines.join('\r\n') + '\r\n\r\n')
    })
    s.once('data', (d) => {
      s.destroy()
      resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(d.toString())?.[1]))
    })
    s.once('error', () => resolve(null))
  })
}

let bridge, face, facePort
before(async () => {
  const bridgePort = await freePort()
  facePort = await freePort()
  bridge = await start(
    ['bridge/server.mjs'],
    { MERV_BRIDGE_PORT: String(bridgePort), MERV_ALLOWED_ORIGINS: ORIGIN },
    /bridge listening/,
  )
  face = await start(
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(facePort), '--strictPort'],
    { MERV_BRIDGE_PORT: String(bridgePort) },
    /Local:/,
  )
})
after(() => {
  face?.kill()
  bridge?.kill()
})

test('the page answers to a tailnet name', async () => {
  const r = await get(facePort, '/', { host: PUBLIC })
  assert.equal(r.status, 200)
})

test('the page refuses any other name (DNS rebinding)', async () => {
  const r = await get(facePort, '/', { host: 'evil.example' })
  assert.equal(r.status, 403)
})

test('/bridge reaches the bridge', async () => {
  const r = await get(facePort, '/bridge/health', { host: PUBLIC })
  assert.equal(r.status, 200)
  assert.equal(JSON.parse(r.body).ok, true)
})

test('the socket opens from the allowed origin', async () => {
  const code = await wsHandshake(facePort, '/bridge', { Host: PUBLIC, Origin: ORIGIN })
  assert.equal(code, 101)
})

test('the socket is refused from any other origin', async () => {
  const code = await wsHandshake(facePort, '/bridge', { Host: PUBLIC, Origin: 'https://evil.example' })
  assert.equal(code, 403)
})

test('a request from another origin is refused through the proxy too', async () => {
  const r = await get(facePort, '/bridge/tts', { host: PUBLIC, origin: 'https://evil.example' }, 'POST')
  assert.equal(r.status, 403)
})
