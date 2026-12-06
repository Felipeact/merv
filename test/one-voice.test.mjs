// Only one MERV answers, and only to its owner:
//   - a question asked on the phone makes this computer's page drop the same
//     question it heard too ("The phone wins", bridge/server.mjs);
//   - the voice check says how much a voice sounds like the owner, and opens
//     nothing (bridge/lock.mjs voiceScore).

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { makeLock, VOICE_OWNER } from '../bridge/lock.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'merv-one-'))
const vec = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const me = vec(512, (i) => Math.sin(i))
const someoneElse = vec(512, (i) => Math.cos(i * 3))

test('the voice check scores, opens nothing, and needs MERV unlocked', () => {
  const lock = makeLock({ file: join(home, 'unit.json') })
  assert.equal(lock.voiceScore(me), null) // no lock yet
  lock.setCode(undefined, '2468')
  assert.equal(lock.voiceScore(me), null) // no voice set up
  assert.ok(lock.enroll('voice', me).ok)
  assert.ok(lock.voiceScore(me) >= VOICE_OWNER)
  assert.ok(lock.voiceScore(someoneElse) < VOICE_OWNER)
  assert.equal(lock.status().voiceOnly, true)
  assert.ok(lock.setPrefs({ voiceOnly: false }).ok)
  assert.equal(lock.status().voiceOnly, false)
  lock.lockNow()
  assert.equal(lock.voiceScore(me), null) // locked: no answers
  assert.equal(lock.isLocked(), true) // and scoring did not unlock it
  assert.equal(lock.setPrefs({ voiceOnly: true }).ok, false)
})

let child
let port
before(async () => {
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, MERV_BRIDGE_PORT: '0', MERV_HOME: home, MERV_ALLOWED_ORIGINS: 'https://box.tail1234.ts.net' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  port = await new Promise((resolve, reject) => {
    let log = ''
    const timer = setTimeout(() => reject(new Error(log)), 15_000)
    child.stdout.on('data', (d) => {
      log += d
      const m = /bridge listening on ws:\/\/\S+:(\d+)/.exec(log)
      if (m) {
        clearTimeout(timer)
        resolve(Number(m[1]))
      }
    })
    child.stderr.on('data', (d) => (log += d))
  })
})
after(() => {
  child?.kill()
  rmSync(home, { recursive: true, force: true })
})

function open(headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { host: 'localhost', ...headers } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    ws.on('open', () => resolve({ ws, got }))
    ws.on('error', reject)
  })
}
const yields = (c) => c.got.filter((m) => m.type === 'ui' && m.op === 'yield').length
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('a question on the phone makes this computer drop the same one', async () => {
  const pc = await open({ origin: 'http://localhost:5173' })
  const phone = await open({ origin: 'https://box.tail1234.ts.net' })
  try {
    // Computer first, then the phone: the computer is told to yield.
    pc.ws.send(JSON.stringify({ type: 'ask', text: 'what time is it', id: 'a' }))
    await wait(200)
    phone.ws.send(JSON.stringify({ type: 'ask', text: 'what time is it', id: 'b' }))
    await wait(300)
    assert.equal(yields(pc), 1)
    // Phone first, then the computer: yields straight away.
    pc.ws.send(JSON.stringify({ type: 'ask', text: 'what time is it', id: 'c' }))
    await wait(300)
    assert.equal(yields(pc), 2)
    // The phone is never told to yield.
    assert.equal(yields(phone), 0)
  } finally {
    pc.ws.close()
    phone.ws.close()
  }
})
