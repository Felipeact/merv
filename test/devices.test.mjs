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
