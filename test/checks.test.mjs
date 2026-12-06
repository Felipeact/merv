// The start-up checks the boot sequence shows: Claude's sign-in and each
// connector's live state, from a fake session so no agent is started.
//
//   node --test test/

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeServer, prettyName, runChecks } from '../bridge/checks.mjs'

const noSleep = () => Promise.resolve()

function fakeSession(polls, account = { subscriptionType: 'max' }) {
  let i = 0
  return {
    accountInfo: async () => {
      if (account instanceof Error) throw account
      return account
    },
    mcpServerStatus: async () => polls[Math.min(i++, polls.length - 1)],
  }
}

test('connector names read the way a person would say them', () => {
  assert.equal(prettyName('claude.ai Gmail'), 'Gmail')
  assert.equal(prettyName('claude_ai_Google_Drive'), 'Google Drive')
  assert.equal(prettyName('github'), 'github')
})

test('each status becomes a boot line', () => {
  assert.deepEqual(describeServer({ name: 'claude.ai Gmail', status: 'connected', tools: [{}, {}] }), {
    id: 'claude.ai Gmail', name: 'Gmail', state: 'ok', detail: '2 tools',
  })
  assert.equal(describeServer({ name: 'x', status: 'needs-auth' }).state, 'warn')
  assert.equal(describeServer({ name: 'x', status: 'failed', error: 'boom\nstack' }).detail, 'boom')
  assert.equal(describeServer({ name: 'x', status: 'pending' }).state, 'pending')
})

test('polls until nothing is still connecting, and reports every change', async () => {
  const frames = []
  const session = fakeSession([
    [{ name: 'claude.ai Gmail', status: 'pending' }, { name: 'merv_dash', status: 'connected' }],
    [{ name: 'claude.ai Gmail', status: 'connected', tools: [{}] }, { name: 'merv_dash', status: 'connected' }],
  ])
  const { items } = await runChecks(session, (f) => frames.push(f), { sleep: noSleep })
  assert.deepEqual(
    items.map((c) => [c.name, c.state]),
    [['Claude', 'ok'], ['Gmail', 'ok']],
    "MERV's own servers are left out",
  )
  assert.equal(items[0].detail, 'max plan')
  assert.equal(frames.at(-1).done, true)
  assert.ok(frames.slice(0, -1).every((f) => f.done === false))
  assert.ok(frames.every((f) => f.type === 'checks'))
})

test('a slow connector is put on standby at the deadline, not left spinning', async () => {
  let now = 0
  const realNow = Date.now
  Date.now = () => now
  try {
    const session = fakeSession([[{ name: 'slow', status: 'pending' }]])
    const { items } = await runChecks(session, () => {}, {
      deadlineMs: 3000,
      sleep: async (ms) => { now += ms },
    })
    assert.equal(items.find((c) => c.id === 'slow').state, 'standby')
  } finally {
    Date.now = realNow
  }
})

test('a signed-out Claude is a failed line, not a crash', async () => {
  const { items } = await runChecks(fakeSession([[]], new Error('Not logged in')), () => {}, { sleep: noSleep })
  assert.deepEqual([items[0].state, items[0].detail], ['fail', 'Not logged in'])
})

test('stops reporting once the socket has gone', async () => {
  const frames = []
  await runChecks(fakeSession([[]]), (f) => frames.push(f), { sleep: noSleep, isClosed: () => true })
  assert.equal(frames.length, 0)
})

test('the brain is reported ready on sign-in and failed on a real refusal', async () => {
  const seen = []
  await runChecks(fakeSession([[]]), () => {}, { sleep: noSleep, onBrain: (ok) => seen.push(ok) })
  await runChecks(fakeSession([[]], new Error('Not logged in')), () => {}, { sleep: noSleep, onBrain: (ok) => seen.push(ok) })
  assert.deepEqual(seen, [true, false])
})
