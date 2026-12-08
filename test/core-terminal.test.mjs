// The desktop app as a terminal for MERV Core:
//   - finding the Core and reading its address (desktop/core.cjs);
//   - the Core says it is one in /health, and puts a desktop terminal behind
//     the lock while the phone stays outside it (bridge/server.mjs fromPhone);
//   - the header means nothing to a MERV that is not a Core.

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { normalizeCoreAddress, probeCore, findCores, coreLabel, offlinePage } = require('../desktop/core.cjs')
const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))
const CORE = 'https://merv-core.tail1234.ts.net'

test('a Core address is a tailnet https name, however it is pasted', () => {
  assert.equal(normalizeCoreAddress('merv-core.tail1234.ts.net'), CORE)
  assert.equal(normalizeCoreAddress(' https://MERV-core.tail1234.ts.net/ '), CORE)
  assert.equal(normalizeCoreAddress(`${CORE}/bridge/ask?format=json`), CORE)
  assert.equal(normalizeCoreAddress('merv-core.tail1234.ts.net.'), CORE)
  assert.equal(normalizeCoreAddress('http://merv-core.tail1234.ts.net'), null) // never plain http
  assert.equal(normalizeCoreAddress('https://user:pw@merv-core.tail1234.ts.net'), null)
  assert.equal(normalizeCoreAddress('https://100.64.0.1'), null)
  assert.equal(normalizeCoreAddress('localhost'), null)
  assert.equal(normalizeCoreAddress(''), null)
  assert.equal(normalizeCoreAddress('not an address at all'), null)
  assert.equal(coreLabel(CORE), 'merv-core')
})

test('finding the Core asks every device and keeps the ones that answer as MERV', async () => {
  const answers = {
    [`${CORE}/bridge/health`]: { ok: true, tts: false, stt: false, core: true },
    'https://old-core.tail1234.ts.net/bridge/health': { ok: true, tts: false, stt: false },
    'https://nas.tail1234.ts.net/bridge/health': { status: 'up' },
  }
  const fetchFn = async (url) => {
    if (url.startsWith('https://phone.')) throw new Error('refused')
    const body = answers[url]
    return { ok: Boolean(body), json: async () => body }
  }
  const found = await findCores(
    ['merv-core.tail1234.ts.net', 'old-core.tail1234.ts.net', 'nas.tail1234.ts.net', 'phone.tail1234.ts.net', 'merv-core.tail1234.ts.net'],
    fetchFn,
  )
  assert.deepEqual(found, [CORE, 'https://old-core.tail1234.ts.net'])

  const slow = (url, init) =>
    new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  assert.equal(await probeCore(CORE, slow, 50), false)
})

test('the waiting page names the Core and nothing it was given can break out of it', () => {
  const page = decodeURIComponent(offlinePage(CORE).replace(/^data:text\/html;charset=utf-8,/, ''))
  assert.match(page, /merv-core\.tail1234\.ts\.net/)
  const evil = decodeURIComponent(offlinePage('<script>x</script>').split(',')[1])
  assert.doesNotMatch(evil, /<script>x/)
})

/* ------------------------------------------------------------- the bridge */

const homes = []
async function bridge(env) {
  const home = mkdtempSync(join(tmpdir(), 'merv-core-'))
  homes.push(home)
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, MERV_BRIDGE_PORT: '0', MERV_HOME: home, MERV_ALLOWED_ORIGINS: CORE, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const port = await new Promise((resolve, reject) => {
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
  const call = async (path, { method = 'GET', headers = {}, body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { origin: CORE, 'x-merv-remote': '1', 'content-type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
    })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  return { child, call }
}

const kids = []
after(async () => {
  // Wait for each bridge to exit: one still writing to its home while it is
  // being deleted made the removal fail with ENOTEMPTY.
  await Promise.all(kids.map((k) => (k.exitCode !== null || k.signalCode ? null : new Promise((r) => (k.once('exit', r), k.kill())))))
  for (const h of homes) rmSync(h, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('MERV Core: a desktop terminal gets the lock, the phone does not', async () => {
  const { child, call } = await bridge({ MERV_CORE: '1' })
  kids.push(child)
  const terminal = { 'x-merv-terminal': 'desktop' }

  assert.equal((await call('/health')).body.core, true)

  // The phone: no lock here, as before.
  assert.equal((await call('/lock')).status, 404)
  // The terminal: the lock, and setting it up works.
  const st = await call('/lock', { headers: terminal })
  assert.equal(st.status, 200)
  assert.equal(st.body.enabled, false)
  const setup = await call('/lock/setup', { method: 'POST', headers: terminal, body: { code: '2468' } })
  assert.equal(setup.status, 200, JSON.stringify(setup.body))
  const now = await call('/lock/now', { method: 'POST', headers: terminal, body: {} })
  assert.equal(now.status, 200)

  // Locked: the terminal is shut out, the phone carries on.
  assert.equal((await call('/tasks', { headers: terminal })).status, 423)
  assert.notEqual((await call('/tasks')).status, 423)
})

test('a MERV that is not a Core ignores the terminal header', async () => {
  const { child, call } = await bridge({})
  kids.push(child)
  assert.equal((await call('/health')).body.core, undefined)
  assert.equal((await call('/lock', { headers: { 'x-merv-terminal': 'desktop' } })).status, 404)
})

/* ------------------------------------------------------------- bringing memory over */

const { readLocalStores, countStores, copyToCore } = require('../desktop/core.cjs')
import { writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs'

test("a PC's memory goes to the Core: only added, cleaned, backed up, behind the lock", async () => {
  // The PC's own MERV folder.
  const pcHome = mkdtempSync(join(tmpdir(), 'merv-pc-'))
  homes.push(pcHome)
  writeFileSync(
    join(pcHome, 'memory.json'),
    JSON.stringify([
      { id: 'm1', text: 'My sister is called Ana', tags: ['family'], at: '2026-11-01T10:00:00Z' },
      { id: 'm2', text: 'I take coffee black', at: '2026-11-02T10:00:00Z', secret: 'dropped' },
      { id: 'm3', text: '' },
    ]),
  )
  writeFileSync(join(pcHome, 'tasks.json'), JSON.stringify([{ id: 't1', title: 'Renew passport', priority: 'urgent!!' }]))
  writeFileSync(join(pcHome, 'schedule.json'), '{ not json')
  writeFileSync(join(pcHome, 'lock.json'), '{"code":"never sent"}')
  const local = readLocalStores(pcHome)
  assert.equal(countStores(local), 4)
  assert.deepEqual(local.schedule, [])
  assert.equal('lock' in local, false)

  // The Core already knows one thing, under another id.
  const { child, call } = await bridge({ MERV_CORE: '1' })
  kids.push(child)
  const coreHome = homes.at(-1)
  // Reach the bridge the way the Core's /bridge path does.
  const viaCore = (url, init) => {
    const path = url.replace(`${CORE}/bridge`, '')
    return call(path, { method: init.method, headers: init.headers, body: JSON.parse(init.body) }).then((r) => ({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body,
    }))
  }
  const seeded = await call('/dash/memory', { method: 'POST', body: { op: 'add', text: 'I take coffee black' } })
  assert.equal(seeded.status, 200)

  const first = await copyToCore(CORE, local, viaCore)
  assert.equal(first.ok, true, first.message)
  assert.equal(first.result.memory.added, 1) // Ana; coffee was already there; the empty one is dropped
  assert.equal(first.result.memory.skipped, 2)
  assert.equal(first.result.tasks.added, 1)
  assert.match(first.message, /Nothing on this computer was changed/)
  assert.ok(existsSync(first.result.backup))

  const mem = JSON.parse(readFileSync(join(coreHome, 'memory.json'), 'utf8'))
  assert.ok(mem.some((m) => m.text === 'My sister is called Ana' && m.tags[0] === 'family'))
  assert.ok(mem.every((m) => !('secret' in m)))
  assert.equal(mem.filter((m) => m.text === 'I take coffee black').length, 1)
  const tasks = JSON.parse(readFileSync(join(coreHome, 'tasks.json'), 'utf8'))
  assert.equal(tasks[0].priority, 'normal')

  // Again: nothing doubles.
  const again = await copyToCore(CORE, local, viaCore)
  assert.equal(again.result.memory.added, 0)
  assert.equal(again.result.tasks.added, 0)
  assert.equal(JSON.parse(readFileSync(join(coreHome, 'memory.json'), 'utf8')).length, mem.length)
  assert.ok(readdirSync(join(coreHome, 'backups')).length >= 1)

  // Needs a page MERV trusts.
  const noOrigin = await call('/import', { method: 'POST', headers: { origin: '' }, body: { memory: [] } })
  assert.equal(noOrigin.status, 403)

  // Locked: refused, and said so.
  const terminal = { 'x-merv-terminal': 'desktop' }
  await call('/lock/setup', { method: 'POST', headers: terminal, body: { code: '2468' } })
  await call('/lock/now', { method: 'POST', headers: terminal, body: {} })
  const locked = await copyToCore(CORE, local, viaCore)
  assert.equal(locked.ok, false)
  assert.equal(locked.locked, true)
})

test('only a Core takes an import', async () => {
  const { child, call } = await bridge({})
  kids.push(child)
  assert.equal((await call('/import', { method: 'POST', body: { memory: [{ text: 'x' }] } })).status, 404)
})
