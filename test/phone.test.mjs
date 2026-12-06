// Apple Shortcuts on the phone: the list MERV is told about, the URL the page
// opens, and the write gate.
//
//   node --test test/

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseShortcuts } from '../bridge/phone.mjs'
import { decideTool } from '../bridge/policy.mjs'
import { shortcutUrl } from '../src/lib/shortcuts.ts'

test('MERV_SHORTCUTS takes names, with or without a description', () => {
  assert.deepEqual(parseShortcuts('Call Mom; Text: send a message to someone\nGoodnight'), [
    { name: 'Call Mom', does: '' },
    { name: 'Text', does: 'send a message to someone' },
    { name: 'Goodnight', does: '' },
  ])
  assert.deepEqual(parseShortcuts(''), [])
  assert.deepEqual(parseShortcuts(' ; \n '), [])
})

test('the Shortcuts URL percent-encodes spaces rather than writing +', () => {
  // Shortcuts reads "Call+Mom" as a name with a plus in it.
  assert.equal(shortcutUrl('Call Mom'), 'shortcuts://run-shortcut?name=Call%20Mom')
})

test('text input rides along, with its own + and & intact', () => {
  assert.equal(
    shortcutUrl('Text Ana', 'running late & 2+2'),
    'shortcuts://run-shortcut?name=Text%20Ana&input=text&text=running%20late%20%26%202%2B2',
  )
})

test('running a Shortcut is an action: allowed only with writes', () => {
  assert.equal(decideTool('mcp__merv_phone__run_shortcut', false), false)
  assert.equal(decideTool('mcp__merv_phone__run_shortcut', true), true)
})
