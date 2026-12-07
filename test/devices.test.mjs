// Apps on the user's computers, reached from wherever the brain runs:
// the registry that picks a computer, and the desktop app's name matching.
//
//   node --test test/

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { makeDevices } from '../bridge/devices.mjs'
import { decideTool } from '../bridge/policy.mjs'

const { bestMatch } = createRequire(import.meta.url)('../desktop/device.cjs')

test('a spoken name finds the installed app it means', () => {
  const apps = ['Google Chrome', 'Chrome Remote Desktop', 'Spotify', 'Microsoft Word', 'Word Uninstall Helper', 'File Explorer']
    .map((name) => ({ name, target: name }))
  assert.equal(bestMatch(apps, 'chrome').name, 'Google Chrome')
  assert.equal(bestMatch(apps, 'Google Chrome').name, 'Google Chrome')
  assert.equal(bestMatch(apps, 'spotify').name, 'Spotify')
  assert.equal(bestMatch(apps, 'word').name, 'Microsoft Word')
  assert.equal(bestMatch(apps, 'file explorer').name, 'File Explorer')
  assert.equal(bestMatch(apps, 'photoshop'), null)
})

test('requests go to the named computer, else the one in use, else the latest', () => {
  const devices = makeDevices()
  const ask = async () => ({})
  const pc = devices.add({ name: 'DESKTOP-HOME', platform: 'win32', ask })
  const mac = devices.add({ name: 'Felipes-MacBook', platform: 'darwin', ask })
  assert.equal(devices.pick('', pc).name, 'DESKTOP-HOME', 'the screen the user is talking on')
  assert.equal(devices.pick('', null).name, 'Felipes-MacBook', 'the most recent')
  devices.touch(pc)
  assert.equal(devices.pick('', null).name, 'DESKTOP-HOME')
  assert.equal(devices.pick('mac', null).name, 'Felipes-MacBook')
  assert.equal(devices.pick('the pc', null), null, 'an unknown name is not guessed')
  assert.equal(devices.pick('pc', null).name, 'DESKTOP-HOME')
  devices.gone(pc)
  devices.gone(mac)
  assert.equal(devices.pick('', null), null)
})

test('opening apps is allowed without actions; closing is built only with them', () => {
  assert.equal(decideTool('mcp__merv_devices__open_app', false), true)
  assert.equal(decideTool('mcp__merv_devices__open_url', false), true)
})

test('a live view refreshes one window in place, and stops', async () => {
  const { devicesServer } = await import('../bridge/devices.mjs')
  const devices = makeDevices()
  let n = 0
  devices.add({ name: 'OFFICE-PC', platform: 'win32', ask: async () => ({ data: `frame${++n}`, mimeType: 'image/jpeg' }) })
  const shown = []
  const srv = devicesServer(devices, { show: (b) => shown.push(b), from: 'your phone' })
  const tools = srv.instance._registeredTools
  const run = (name, args = {}) => (tools[name].handler ?? tools[name].callback)(args, {})

  const started = await run('live_view_computer', { computer: 'office' })
  assert.match(started.content[0].text, /Live view of OFFICE-PC is open/)
  assert.equal(shown.length, 1)
  assert.equal(shown[0].live, true)
  await new Promise((r) => setTimeout(r, 1700))
  assert.ok(shown.length >= 2, 'a second frame arrived')
  assert.ok(shown.every((b) => b.id === shown[0].id), 'every frame is the same window')
  assert.notEqual(shown[0].url, shown[1].url)

  const stopped = await run('stop_live_view')
  assert.equal(stopped.content[0].text, 'Live view stopped.')
  assert.match(shown.at(-1).title, /live view ended/)
  const count = shown.length
  await new Promise((r) => setTimeout(r, 1700))
  assert.equal(shown.length, count, 'no frames after stopping')
})

test('a live view ends by itself when the computer stops answering', async () => {
  const { devicesServer } = await import('../bridge/devices.mjs')
  const devices = makeDevices()
  let calls = 0
  devices.add({ name: 'PC', platform: 'win32', ask: async () => { if (++calls > 1) throw new Error('gone'); return { data: 'x' } } })
  const shown = []
  const srv = devicesServer(devices, { show: (b) => shown.push(b) })
  const t = srv.instance._registeredTools.live_view_computer
  await (t.handler ?? t.callback)({}, {})
  await new Promise((r) => setTimeout(r, 1500 * 3 + 600))
  assert.match(shown.at(-1).title, /stopped answering/)
})

test('list_computers shows the whole network and marks what MERV can control', async () => {
  const { devicesServer } = await import('../bridge/devices.mjs')
  const devices = makeDevices()
  devices.add({ name: 'DESKTOP-HOME', platform: 'win32', ask: async () => ({}) })
  const net = [
    { name: 'desktop-home', host: 'DESKTOP-HOME', os: 'Windows', online: true, self: false },
    { name: 'felipes-iphone', host: 'Felipes-iPhone', os: 'iPhone/iPad', online: true, self: false },
    { name: 'merv-core', host: 'merv-core', os: 'Linux', online: true, self: true },
    { name: 'old-laptop', host: 'old-laptop', os: 'Mac', online: false, self: false },
  ]
  const srv = devicesServer(devices, { tailnet: async () => net })
  const t = srv.instance._registeredTools.list_computers
  const r = await (t.handler ?? t.callback)({}, {})
  const text = r.content[0].text

  // The PC running MERV is controllable; the others are listed but not.
  assert.match(text, /desktop-home \(Windows\) — MERV ready/)
  assert.match(text, /can control/i)
  assert.match(text, /felipes-iphone.*no MERV app/)
  assert.match(text, /merv-core.*no MERV app/)
  assert.match(text, /old-laptop.*offline/)
  // The PC is only listed once (not duplicated as an "also on the network" row).
  assert.equal((text.match(/desktop-home/gi) || []).length, 1)
})

test('list_computers falls back to MERV apps when Tailscale cannot be read', async () => {
  const { devicesServer } = await import('../bridge/devices.mjs')
  const devices = makeDevices()
  devices.add({ name: 'DESKTOP-HOME', platform: 'win32', ask: async () => ({}) })
  const srv = devicesServer(devices, { tailnet: async () => null })
  const t = srv.instance._registeredTools.list_computers
  const r = await (t.handler ?? t.callback)({}, {})
  assert.match(r.content[0].text, /DESKTOP-HOME \(Windows\)/)
})
