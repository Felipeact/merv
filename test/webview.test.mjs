import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { makeWebView } from '../bridge/webview.mjs'

const require = createRequire(import.meta.url)
let playwright = null
try {
  playwright = require('playwright')
} catch {
  /* not on this machine */
}

const PAGE = `<!doctype html><title>Before</title>
<input id="q" style="position:absolute;left:10px;top:10px;width:200px;height:30px">
<button id="go" style="position:absolute;left:10px;top:60px;width:100px;height:40px">Go</button>
<script>
  document.title = 'Scripts ran'
  document.getElementById('go').onclick = () => { document.title = 'Typed: ' + document.getElementById('q').value }
  fetch('http://192.168.1.1/').then(() => { document.title = 'LEAK' }, () => {})
</script>`

test('pages run their scripts, take clicks and typing, and reach only what the bridge fetches', { skip: !playwright && 'Playwright is not installed here' }, async () => {
  const server = await playwright.chromium.launchServer()
  const asked = []
  const view = makeWebView({
    endpoint: server.wsEndpoint(),
    home: '/nonexistent',
    connect: (ws) => playwright.chromium.connect(ws),
    // The bridge's own fetcher refuses private addresses; this stand-in serves
    // the page and refuses everything else the same way.
    fetcher: async ({ url }) => {
      asked.push(url)
      if (url === 'https://example.org/') return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(PAGE) }
      throw Object.assign(new Error('blocked host'), { status: 403 })
    },
  })
  try {
    const opened = await view.open({ url: 'https://example.org/', width: 800, height: 600 })
    assert.equal(opened.title, 'Scripts ran')
    assert.match(opened.shot, /^data:image\/jpeg;base64,/)
    await view.act(opened.id, { type: 'click', x: 50, y: 25 })
    await view.act(opened.id, { type: 'type', text: 'hello' })
    const after = await view.act(opened.id, { type: 'click', x: 50, y: 80 })
    assert.equal(after.title, 'Typed: hello')
    assert.ok(asked.includes('http://192.168.1.1/'), 'the private request went through the fetcher')
    assert.notEqual(after.title, 'LEAK')
    await assert.rejects(view.act(opened.id, { type: 'key', key: 'F12' }), /not sent/)
    await assert.rejects(view.open({ url: 'http://127.0.0.1:8787/health' }), /blocked host/)
    await view.close(opened.id)
    await assert.rejects(view.act(opened.id, { type: 'look' }), /closed/)
  } finally {
    await view.closeAll()
    await server.close()
  }
})

test('off unless set up', async () => {
  const view = makeWebView({ endpoint: null, home: '/nonexistent' })
  assert.equal(view.enabled(), false)
  await assert.rejects(view.open({ url: 'https://example.org/' }), /off/)
  await view.closeAll()
})
