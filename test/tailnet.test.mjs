// The user's whole Tailscale network, and matching each device to the MERV
// app (if any) that can control it.
//
//   node --test test/

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTailnet, readTailnet, sameMachine } from '../bridge/tailnet.mjs'

const STATUS = {
  BackendState: 'Running',
  Self: { DNSName: 'merv-core.taild41bd2.ts.net.', HostName: 'merv-core', OS: 'linux', Online: true },
  Peer: {
    k1: { DNSName: 'desktop-home.taild41bd2.ts.net.', HostName: 'DESKTOP-HOME', OS: 'windows', Online: true },
    k2: { DNSName: 'felipes-iphone.taild41bd2.ts.net.', HostName: 'Felipes-iPhone', OS: 'ios', Online: true },
    k3: { DNSName: 'old-laptop.taild41bd2.ts.net.', HostName: 'old-laptop', OS: 'macos', Online: false, LastSeen: '2025-01-02T00:00:00Z' },
  },
}

test('every tailnet device is listed, self included, online first', () => {
  const list = parseTailnet(STATUS)
  assert.equal(list.length, 4)
  assert.deepEqual(
    list.map((d) => d.name),
    ['desktop-home', 'felipes-iphone', 'merv-core', 'old-laptop'],
  )
  // Self is always online; the offline peer sorts last.
  assert.equal(list.find((d) => d.name === 'merv-core').self, true)
  assert.equal(list.find((d) => d.name === 'old-laptop').online, false)
})

test('OS codes become friendly names', () => {
  const list = parseTailnet(STATUS)
  assert.equal(list.find((d) => d.name === 'desktop-home').os, 'Windows')
  assert.equal(list.find((d) => d.name === 'felipes-iphone').os, 'iPhone/iPad')
})

test('a device with no name is skipped, not crashed on', () => {
  const list = parseTailnet({ Self: {}, Peer: { x: { Online: true } } })
  assert.equal(list.length, 0)
})

test('sameMachine pairs a MERV app to its network device despite case and punctuation', () => {
  const home = parseTailnet(STATUS).find((d) => d.name === 'desktop-home')
  assert.ok(sameMachine(home, 'DESKTOP-HOME'))
  assert.ok(sameMachine(home, 'desktop-home.taild41bd2.ts.net'))
  assert.ok(!sameMachine(home, 'Felipes-MacBook'))
})

test('readTailnet reads the first command that answers with JSON', async () => {
  const calls = []
  const net = await readTailnet({
    ms: 100,
    exec: async (bin) => {
      calls.push(bin)
      return JSON.stringify(STATUS)
    },
  })
  assert.equal(net.length, 4)
  assert.equal(calls.length, 1, 'stops at the first working command')
})

test('readTailnet returns null when Tailscale is signed out', async () => {
  const net = await readTailnet({ ms: 100, exec: async () => JSON.stringify({ BackendState: 'NeedsLogin' }) })
  assert.equal(net, null)
})

test('readTailnet returns null when nothing answers', async () => {
  const net = await readTailnet({ ms: 100, exec: async () => null })
  assert.equal(net, null)
})
