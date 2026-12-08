import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'

const require = createRequire(import.meta.url)
const { makeCoreWatch, lanProbe, describe } = require('../desktop/core-watch.cjs')

test('a Core that goes quiet is reported once after five minutes, and again when back', async () => {
  let t = 1_000_000
  let up = true
  const said = []
  const w = makeCoreWatch({
    probe: async () => ({ ok: up, where: up ? '192.168.1.119' : null }),
    notify: (title, body) => said.push({ title, body }),
    now: () => t,
  })
  assert.equal((await w.tick()).up, true)
  up = false
  for (let i = 0; i < 4; i++) {
    t += 60_000
    await w.tick()
  }
  assert.equal(said.length, 0, 'four quiet minutes are not enough')
  t += 60_000
  await w.tick()
  t += 60_000
  await w.tick()
  assert.equal(said.length, 1)
  assert.match(said[0].title, /isn't answering/)
  assert.match(said[0].body, /192\.168\.1\.119/)
  assert.match(describe(w.status()), /quiet since/)
  up = true
  await w.tick()
  assert.equal(said.length, 2)
  assert.match(said[1].title, /is back/)
  assert.match(describe(w.status()), /answering \(192\.168\.1\.119\)/)
})

test('a Core never seen from here is never reported missing', async () => {
  const said = []
  let t = 0
  const w = makeCoreWatch({ probe: async () => ({ ok: false }), notify: (a) => said.push(a), now: () => t })
  for (let i = 0; i < 10; i++) {
    t += 60_000
    await w.tick()
  }
  assert.equal(said.length, 0)
  assert.equal(describe(w.status()), null)
})

test('the home-network probe resolves the name and connects', async () => {
  const srv = createServer((s) => s.end())
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const ok = await lanProbe('merv-core.local', { lookup: async () => ({ address: '127.0.0.1' }), port })()
    assert.deepEqual(ok, { ok: true, where: '127.0.0.1' })
    const gone = await lanProbe('merv-core.local', { lookup: async () => { throw new Error('ENOTFOUND') } })()
    assert.equal(gone.ok, false)
  } finally {
    srv.close()
  }
})
