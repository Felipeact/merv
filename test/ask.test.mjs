// /ask: the phone's way in with the screen off. The token is the only thing
// guarding it, so most of this is about who gets turned away.
//
//   node --test test/
//
// No test here gets as far as an agent session: every request is refused or
// rejected as empty before one would start.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { forSpeech, makeMemory, questionFrom, tokenMatches } from '../bridge/ask.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))
const TOKEN = 'test-token-abc123'

test('the token must match exactly, as a Bearer header', () => {
  assert.equal(tokenMatches(TOKEN, `Bearer ${TOKEN}`), true)
  assert.equal(tokenMatches(TOKEN, `bearer  ${TOKEN} `), true)
  assert.equal(tokenMatches(TOKEN, TOKEN), false) // no scheme
  assert.equal(tokenMatches(TOKEN, `Bearer ${TOKEN}x`), false)
  assert.equal(tokenMatches(TOKEN, 'Bearer '), false)
  assert.equal(tokenMatches(TOKEN, undefined), false)
  assert.equal(tokenMatches('', 'Bearer '), false) // off means off
  assert.equal(tokenMatches('', 'Bearer anything'), false)
})

test('the question comes from JSON or plain text', () => {
  assert.equal(questionFrom('{"text":" what time is it "}', 'application/json'), 'what time is it')
  assert.equal(questionFrom('{"question":"hi"}'), 'hi')
  assert.equal(questionFrom('what is the weather', 'text/plain'), 'what is the weather')
  assert.equal(questionFrom('{not json', 'application/json'), '')
  assert.equal(questionFrom(''), '')
})

test('markup is stripped before Speak Text reads it out', () => {
  assert.equal(
    forSpeech('# Today\n- **Rain** at _nine_\n- see [the forecast](https://x.example)'),
    'Today\nRain at nine\nsee the forecast',
  )
})

test('follow-ups carry the last few minutes, then forget', () => {
  let t = 0
  const m = makeMemory(() => t)
  assert.equal(m.context(), '')
  m.remember('weather in Lisbon?', 'Sunny, twenty-two.')
  assert.match(m.context(), /weather in Lisbon\?[\s\S]*Sunny, twenty-two\.[\s\S]*Now they ask: $/)
  t += 11 * 60_000
  assert.equal(m.context(), '')
})

function startBridge(env) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, MERV_BRIDGE_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`bridge did not start: ${log}`))
    }, 15_000)
    child.stdout.on('data', (d) => {
      log += d
      const m = /bridge listening on ws:\/\/\S+:(\d+)/.exec(log)
      if (m) {
        clearTimeout(timer)
        resolve({ child, port: Number(m[1]) })
      }
    })
    child.stderr.on('data', (d) => (log += d))
    child.on('exit', (code) => reject(new Error(`bridge exited ${code}: ${log}`)))
  })
}

function post(port, { method = 'POST', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: '/ask', method, headers: { host: 'localhost', ...headers }, timeout: 5000 },
      (res) => {
        let text = ''
        res.on('data', (d) => (text += d))
        res.on('end', () => resolve({ status: res.statusCode, text }))
      },
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.end(body)
  })
}

let on, off
before(async () => {
  ;[on, off] = await Promise.all([startBridge({ MERV_ASK_TOKEN: TOKEN }), startBridge({})])
})
after(() => {
  on?.child.kill()
  off?.child.kill()
})

test('without MERV_ASK_TOKEN the endpoint does not exist', async () => {
  const r = await post(off.port, { headers: { authorization: 'Bearer ' }, body: 'hi' })
  assert.equal(r.status, 404)
})

test('no token, or the wrong one, is refused', async () => {
  assert.equal((await post(on.port, { body: 'hi' })).status, 401)
  assert.equal((await post(on.port, { headers: { authorization: 'Bearer nope' }, body: 'hi' })).status, 401)
})

test('only POST', async () => {
  const r = await post(on.port, { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } })
  assert.equal(r.status, 405)
})

test('an empty question is answered in words, not run', async () => {
  const r = await post(on.port, { headers: { authorization: `Bearer ${TOKEN}` }, body: '   ' })
  assert.equal(r.status, 400)
  assert.match(r.text, /did not catch/)
})

test('a web page from another site is refused before the token is even read', async () => {
  const r = await post(on.port, {
    headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://evil.example' },
    body: 'hi',
  })
  assert.equal(r.status, 403)
})

test('an oversized body is cut off', async () => {
  const r = await post(on.port, { headers: { authorization: `Bearer ${TOKEN}` }, body: 'x'.repeat(20_000) }).catch(
    (e) => ({ status: e.code }),
  )
  assert.ok(r.status === 413 || r.status === 'ECONNRESET' || r.status === 'EPIPE', String(r.status))
})
