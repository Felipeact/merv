import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { describeCheck, desktopLink } from '../bridge/app.mjs'
import { decideTool } from '../bridge/policy.mjs'

/** A stand-in for a child process's IPC side. */
function fakeProc(answer) {
  const proc = new EventEmitter()
  proc.connected = true
  proc.sent = []
  proc.send = (msg) => {
    proc.sent.push(msg)
    const result = answer(msg)
    if (result !== undefined) setImmediate(() => proc.emit('message', { type: 'reply', id: msg.id, result }))
  }
  return proc
}

test('no IPC channel (started from a terminal) means no link', () => {
  assert.equal(desktopLink({}), null)
  assert.equal(desktopLink({ send() {}, connected: false }), null)
})

test('a request gets the reply with its own id', async () => {
  const proc = fakeProc((m) => ({ asked: m.type }))
  const link = desktopLink(proc)
  const [a, b] = await Promise.all([link.request('update:check'), link.request('update:install')])
  assert.deepEqual(a, { asked: 'update:check' })
  assert.deepEqual(b, { asked: 'update:install' })
  assert.notEqual(proc.sent[0].id, proc.sent[1].id)
})

test('a request the app never answers times out', async () => {
  const link = desktopLink(fakeProc(() => undefined))
  await assert.rejects(link.request('update:check', 20), /did not answer/)
})

test('replies for unknown ids are ignored', async () => {
  const proc = fakeProc(() => undefined)
  const link = desktopLink(proc)
  const p = link.request('update:check', 200)
  proc.emit('message', { type: 'reply', id: 'someone-else', result: 1 })
  proc.emit('message', { type: 'reply', id: proc.sent[0].id, result: 2 })
  assert.equal(await p, 2)
})

test('check results read as instructions to ask, not to install', () => {
  const available = describeCheck({ status: 'available', current: '0.1.5', latest: '0.1.9' })
  assert.match(available, /0\.1\.9/)
  assert.match(available, /Do not install until they say yes/)
  assert.match(describeCheck({ status: 'current', current: '0.1.9' }), /up to date: version 0\.1\.9/)
  assert.match(describeCheck({ status: 'error', error: 'no internet connection' }), /no internet connection/)
  assert.match(describeCheck({ status: 'unsupported' }), /cannot update itself/)
  assert.match(describeCheck(null), /cannot update itself/)
})

test('the update tools are allowed without "Allow actions"', () => {
  assert.equal(decideTool('mcp__merv_app__check_for_update'), true)
  assert.equal(decideTool('mcp__merv_app__install_update'), true)
  // The rule is for this server alone: another server's install still waits.
  assert.equal(decideTool('mcp__other__install_update'), false)
})
