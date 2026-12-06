// The lock: the code is the gate, face and voice are quick ways past it, and
// the bridge (not just the screen) refuses this computer's pages while locked.
//
//   node --test test/

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cosine, faceSimilarity, makeLock, FACE_MATCH, VOICE_MATCH } from '../bridge/lock.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))
const dirs = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'merv-lock-'))
  dirs.push(d)
  return d
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

const vec = (n, f) => Array.from({ length: n }, (_, i) => f(i))

test('no code, no lock; a code locks it, and only that code opens it', () => {
  let t = 0
  const lock = makeLock({ file: join(tmp(), 'lock.json'), now: () => t })
  assert.equal(lock.isLocked(), false)
  assert.equal(lock.setCode(undefined, '12').ok, false) // too short
  assert.equal(lock.setCode(undefined, '2468').ok, true)
  assert.equal(lock.isLocked(), false) // setting it lets you in
  lock.lockNow()
  assert.equal(lock.isLocked(), true)
  assert.equal(lock.unlockWithCode('1111').ok, false)
  assert.equal(lock.unlockWithCode('2468').ok, true)
  assert.equal(lock.setCode('0000', '9999').ok, false) // changing needs the current code
  assert.equal(lock.setCode('2468', '9999').ok, true)
})

test('the code is stored hashed, and survives a restart', () => {
  const file = join(tmp(), 'lock.json')
  makeLock({ file }).setCode(undefined, 'open sesame')
  assert.doesNotMatch(readFileSync(file, 'utf8'), /open sesame/)
  const again = makeLock({ file })
  assert.equal(again.isLocked(), true) // a fresh start is locked
  assert.equal(again.unlockWithCode('open sesame').ok, true)
})

test('wrong codes slow down', () => {
  let t = 0
  const lock = makeLock({ file: join(tmp(), 'lock.json'), now: () => t })
  lock.setCode(undefined, '2468')
  lock.lockNow()
  for (let i = 0; i < 5; i++) lock.unlockWithCode('0000')
  const r = lock.unlockWithCode('2468') // right code, but must wait
  assert.equal(r.ok, false)
  assert.ok(r.retryInMs > 0)
  t += 31_000
  assert.equal(lock.unlockWithCode('2468').ok, true)
})

test('idle relocks, activity keeps it open', () => {
  let t = 0
  const lock = makeLock({ file: join(tmp(), 'lock.json'), idleMs: 10_000, now: () => t })
  const events = []
  lock.onLock((why) => events.push(why))
  lock.setCode(undefined, '2468')
  t = 8_000
  lock.touch()
  t = 16_000
  assert.equal(lock.isLocked(), false)
  t = 27_000
  assert.equal(lock.isLocked(), true)
  assert.deepEqual(events, ['idle'])
})

test('face and voice open it only when they match, and only once set up', () => {
  const lock = makeLock({ file: join(tmp(), 'lock.json') })
  lock.setCode(undefined, '2468')
  const me = vec(1024, (i) => Math.sin(i) * 0.5)
  const other = vec(1024, (i) => Math.cos(i * 3) * 0.5)
  assert.equal(lock.enroll('face', me).ok, true)
  const voice = vec(512, (i) => Math.sin(i / 7))
  assert.equal(lock.enroll('voice', voice).ok, true)
  lock.lockNow()
  assert.equal(lock.enroll('face', me).ok, false) // no enrolling while locked
  assert.equal(lock.unlockWith('face', other).ok, false)
  assert.equal(lock.unlockWith('face', vec(1024, (i) => Math.sin(i) * 0.5 + 0.001)).ok, true)
  lock.lockNow()
  assert.equal(lock.unlockWith('voice', vec(512, (i) => Math.cos(i))).ok, false)
  assert.equal(lock.unlockWith('voice', voice.map((x) => x * 1.3)).ok, true) // same direction
  lock.lockNow()
  assert.equal(lock.unlockWith('face', ['x']).ok, false) // junk is not a face
})

test('the match scales behave as documented', () => {
  const a = vec(1024, (i) => Math.sin(i) * 0.5)
  assert.equal(faceSimilarity(a, a), 1)
  assert.ok(faceSimilarity(a, vec(1024, (i) => -Math.sin(i) * 0.5)) < FACE_MATCH)
  assert.ok(cosine([1, 0], [1, 0]) >= VOICE_MATCH)
  assert.ok(cosine([1, 0], [0, 1]) < VOICE_MATCH)
})

/* ------------------------------------------------- enforced by the bridge */

const PAGE = 'http://localhost:5173'
const PHONE = 'https://box.tail1234.ts.net'

function startBridge(env) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, MERV_BRIDGE_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (child.kill(), reject(new Error(log))), 15_000)
    child.stdout.on('data', (d) => {
      log += d
      const m = /bridge listening on ws:\/\/\S+:(\d+)/.exec(log)
      if (m) {
        clearTimeout(timer)
        resolve({ child, port: Number(m[1]) })
      }
    })
    child.stderr.on('data', (d) => (log += d))
  })
}

function call(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host: 'localhost', ...headers } }, (res) => {
      let text = ''
      res.on('data', (d) => (text += d))
      res.on('end', () => resolve({ status: res.statusCode, text }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}
const post = (port, path, body, origin = PAGE) =>
  call(port, path, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body })

let b
before(async () => {
  b = await startBridge({ MERV_HOME: tmp(), MERV_ALLOWED_ORIGINS: PHONE })
})
after(() => b?.child.kill())

test('with no code set, nothing is locked', async () => {
  assert.equal(JSON.parse((await call(b.port, '/lock')).text).enabled, false)
  assert.equal((await call(b.port, '/dash/state', { headers: { origin: PAGE } })).status === 423, false)
})

test('once locked, the bridge refuses this computer but not the phone', async () => {
  assert.equal((await post(b.port, '/lock/setup', { code: '2468' })).status, 200)
  assert.equal((await post(b.port, '/lock/now', {})).status, 200)
  assert.equal(JSON.parse((await call(b.port, '/lock')).text).locked, true)

  assert.equal((await call(b.port, '/dash/state', { headers: { origin: PAGE } })).status, 423)
  assert.equal((await call(b.port, '/dash/state')).status, 423) // no Origin: a browser tab typed by hand
  assert.equal((await call(b.port, '/health')).status, 200) // still says it is alive
  // The phone, by its tailnet origin or through our proxy, is not covered.
  assert.notEqual((await call(b.port, '/dash/state', { headers: { origin: PHONE } })).status, 423)
  assert.notEqual((await call(b.port, '/dash/state', { headers: { 'x-merv-remote': '1' } })).status, 423)
  // And the phone cannot use the lock's own routes.
  assert.equal((await post(b.port, '/lock/unlock', { kind: 'code', code: '2468' }, PHONE)).status, 404)
})

test('a lock POST must come from our page', async () => {
  const r = await call(b.port, '/lock/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { kind: 'code', code: '2468' },
  })
  assert.equal(r.status, 403)
})

test('the right code reopens it', async () => {
  assert.equal((await post(b.port, '/lock/unlock', { kind: 'code', code: '1111' })).status, 400)
  const r = await post(b.port, '/lock/unlock', { kind: 'code', code: '2468' })
  assert.equal(r.status, 200)
  assert.equal(JSON.parse(r.text).status.locked, false)
  assert.notEqual((await call(b.port, '/dash/state', { headers: { origin: PAGE } })).status, 423)
})
