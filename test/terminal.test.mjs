import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { localShell, makeTerminals } from '../bridge/terminal.mjs'

/** Enough of a WebSocket for attach(): sends, closes, takes messages. */
function fakeSocket() {
  const ws = new EventEmitter()
  ws.readyState = 1
  ws.sent = []
  ws.send = (t) => ws.sent.push(t)
  ws.close = (code, why) => {
    ws.readyState = 3
    ws.closed = { code, why }
    ws.emit('close')
  }
  return ws
}

const audit = () => {
  const events = []
  return { events, log: (kind, data) => events.push({ kind, ...data }) }
}

test('no terminal of any kind while actions are off', () => {
  const t = makeTerminals({ access: {}, sessions: {}, audit: audit(), allowWrites: false })
  assert.match(t.coreTicket().error, /actions on/)
  assert.match(t.deviceTicket({ name: 'pc', terminal: true, term: { open() {} } }).error, /actions on/)
})

test('a MERV app computer needs its owner to have turned the terminal on', () => {
  const t = makeTerminals({ access: {}, sessions: {}, audit: audit(), allowWrites: true })
  assert.match(t.deviceTicket({ name: 'pc', terminal: false, term: { open() {} } }).error, /off on pc/)
  assert.match(t.deviceTicket({ name: 'pc', terminal: true }).error, /too old/)
})

test('a MERV app terminal relays both ways, and the audit says who and when, never what', () => {
  const log = audit()
  const t = makeTerminals({ access: {}, sessions: {}, audit: log, allowWrites: true })
  const typed = []
  let out = () => {}
  let done = () => {}
  const device = {
    name: 'office-pc',
    platform: 'win32',
    terminal: true,
    term: {
      open: () => ({
        onData: (fn) => (out = fn),
        onEnd: (fn) => (done = fn),
        write: (d) => typed.push(d),
        kill: () => {},
      }),
    },
  }
  const { ticket } = t.deviceTicket(device, { by: 'alex' })
  const ws = fakeSocket()
  t.attach(ws, ticket, { by: 'alex' })
  ws.emit('message', JSON.stringify({ d: 'secret-password\r' }), false)
  out('PS C:\\> ')
  assert.deepEqual(typed, ['secret-password\r'])
  assert.equal(ws.sent[0], 'PS C:\\> ')
  done('shell exited', 0)
  assert.equal(ws.readyState, 3)
  assert.deepEqual(log.events.map((e) => e.kind), ['terminal-open', 'terminal-close'])
  assert.ok(!JSON.stringify(log.events).includes('secret'))
})

test('a ticket is single-use and bound to whoever asked for it', () => {
  const t = makeTerminals({ access: {}, sessions: {}, audit: audit(), allowWrites: true })
  const opened = []
  const device = { name: 'pc', terminal: true, term: { open: () => (opened.push(1), { onData() {}, onEnd() {}, write() {}, kill() {} }) } }
  const { ticket } = t.deviceTicket(device, { by: 'alex' })
  const stranger = fakeSocket()
  t.attach(stranger, ticket, { by: 'sam' })
  assert.equal(stranger.closed.code, 4401)
  const again = fakeSocket()
  t.attach(again, ticket, { by: 'alex' })
  assert.equal(again.closed.code, 4401)
  assert.equal(opened.length, 0)
})

test("the Core's own shell is a login shell with a real terminal", () => {
  const linux = localShell({ cols: 120, rows: 40, platform: 'linux', env: { SHELL: '/bin/zsh' } })
  assert.equal(linux.bin, 'script')
  assert.match(linux.args.join(' '), /stty cols 120 rows 40.*exec \/bin\/zsh -l/)
  assert.equal(linux.env.TERM, 'xterm-256color')
  // A SHELL that is not a plain path is not run.
  const odd = localShell({ platform: 'linux', env: { SHELL: '/bin/sh; rm -rf ~' } })
  assert.match(odd.args.join(' '), /exec \/bin\/bash -l/)
  assert.equal(localShell({ platform: 'win32', env: {} }).bin, 'powershell.exe')
})

test("the Core's shell runs, and its output reaches the page", { skip: process.platform === 'win32' }, async () => {
  const t = makeTerminals({ access: {}, sessions: {}, audit: audit(), allowWrites: true })
  const { ticket, device } = t.coreTicket({ by: null })
  assert.equal(device, 'MERV Core')
  const ws = fakeSocket()
  t.attach(ws, ticket, { by: null })
  ws.emit('message', JSON.stringify({ d: 'echo merv-$((6*7))\rexit\r' }), false)
  await new Promise((resolve) => ws.on('close', resolve))
  assert.match(ws.sent.join(''), /merv-42/)
})
