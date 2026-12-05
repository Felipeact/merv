import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decideTool } from '../bridge/policy.mjs'

// The store lives wherever MERV_HOME points; give the module a scratch one
// before it is imported, so the tests never touch ~/.merv.
const home = mkdtempSync(join(tmpdir(), 'merv-dash-'))
process.env.MERV_HOME = home
const { handleDash } = await import('../bridge/dashboard.mjs')

/** A minimal req/res pair for handleDash. */
async function call(method, url, body) {
  const chunks = body ? [Buffer.from(JSON.stringify(body))] : []
  const req = {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      yield* chunks
    },
  }
  let status = 0
  let out = ''
  const res = {
    writeHead: (s) => {
      status = s
    },
    end: (d) => {
      out = d ?? ''
    },
  }
  const handled = await handleDash(req, res, {}, { mcpServers: {}, roots: [home], config: {} })
  return { handled, status, json: out ? JSON.parse(out) : null }
}

test('the dashboard store is read-only-mode safe', () => {
  // Tasks, schedule and memory only touch MERV's own files, so they run
  // without writes — but other servers' effectful verbs still do not.
  assert.equal(decideTool('mcp__merv_dash__task_add'), true)
  assert.equal(decideTool('mcp__merv_dash__memory_save'), true)
  assert.equal(decideTool('mcp__someserver__create_thing'), false)
})

test('non-dashboard paths are left alone', async () => {
  const r = await call('GET', '/health')
  assert.equal(r.handled, false)
})

test('tasks can be added, completed and are persisted', async () => {
  const added = await call('POST', '/dash/tasks', { op: 'add', title: 'Call the bank', due: '2030-01-01T09:00:00Z' })
  assert.equal(added.status, 200)
  assert.equal(added.json.title, 'Call the bank')
  const done = await call('POST', '/dash/tasks', { op: 'done', id: added.json.id })
  assert.equal(done.json.done, true)
  const onDisk = JSON.parse(readFileSync(join(home, 'tasks.json'), 'utf8'))
  assert.equal(onDisk[0].done, true)
})

test('bad input is refused with a reason, not a crash', async () => {
  const r = await call('POST', '/dash/schedule', { op: 'add', title: 'x', start: 'not a date' })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /start time/)
})

test('memory search ranks by matching words', async () => {
  await call('POST', '/dash/memory', { op: 'add', text: 'Prefers tea over coffee' })
  await call('POST', '/dash/memory', { op: 'add', text: 'Flight to Lisbon on Friday' })
  const r = await call('GET', '/dash/memory?q=lisbon')
  assert.equal(r.json.items.length, 1)
  assert.match(r.json.items[0].text, /Lisbon/)
})

test('state reports counts and never leaks key values', async () => {
  process.env.OPENAI_API_KEY = 'sk-test-should-not-appear'
  const r = await call('GET', '/dash/state')
  assert.equal(r.status, 200)
  assert.ok(r.json.taskCounts.done >= 1)
  assert.ok(!JSON.stringify(r.json).includes('sk-test-should-not-appear'))
  delete process.env.OPENAI_API_KEY
})
