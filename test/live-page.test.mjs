import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toLive } from '../bridge/page.mjs'
import { bingResults } from '../bridge/os.mjs'

test('live view keeps the page styles and search forms, and no scripts', () => {
  const b = toLive(`<html><head>
    <link rel="stylesheet" href="/site.css"><link rel="preload" href="/x.js">
    <link rel="stylesheet" href="/late.css" media="print" onload="this.media='all'">
    <style>body{color:red}</style><script>alert(1)</script></head>
    <body><svg><path d="M0 0"/></svg><noscript><img src="/fallback.png"></noscript>
    <img src="data:image/gif;base64,R0lG" data-src="/real.jpg">
    <form action="/search"><input name="q" onfocus="x()"></form></body></html>`, 'https://example.org/a')
  assert.match(b, /<base href="https:\/\/example.org\/a">/)
  assert.match(b, /<link rel="stylesheet" href="\/site.css">/)
  assert.match(b, /href="\/late.css" media="all"/)
  assert.match(b, /body\{color:red\}/)
  assert.match(b, /<svg>/)
  assert.match(b, /\/fallback.png/)
  assert.match(b, /<img src="\/real.jpg"/)
  assert.match(b, /<form action="\/search">/)
  assert.doesNotMatch(b, /alert\(1\)|onfocus|onload|x\.js|<noscript/)
})

test('bing results are decoded to the real addresses', () => {
  const target = Buffer.from('https://example.org/page').toString('base64url')
  const html = `<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;p=1&amp;u=a1${target}&amp;ntb=1">Example <strong>page</strong></a></h2>
    <div class="b_caption"><p>3 days ago &#0183; Some words here.</p></div></li>`
  const [r] = bingResults(html)
  assert.equal(r.url, 'https://example.org/page')
  assert.equal(r.title, 'Example page')
  assert.equal(r.snippet, 'Some words here.')
})
