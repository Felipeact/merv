// Local speech recognition: what Whisper says that nobody did.
//
//   node --test test/

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanTranscript } from '../src/lib/whisper.ts'

test('sound tags are not words', () => {
  assert.equal(cleanTranscript(' [BLANK_AUDIO] '), '')
  assert.equal(cleanTranscript('(keyboard clicking) Hey Merv, what time is it?'), 'Hey Merv, what time is it?')
  assert.equal(cleanTranscript('*coughs* hello'), 'hello')
})

test('the subtitle endings Whisper invents from silence are dropped', () => {
  for (const ghost of ['Thank you.', 'thank you', 'Thanks for watching!', 'you', '...', 'Bye bye.', 'Bye.']) {
    assert.equal(cleanTranscript(ghost), '', ghost)
  }
})

test('a real sentence that merely contains those words survives', () => {
  assert.equal(cleanTranscript('Thank you, Merv.'), 'Thank you, Merv.')
  assert.equal(cleanTranscript('Can you hear me?'), 'Can you hear me?')
})
