import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeConnectors } from '../bridge/connectors.mjs'

const fresh = (claude = {}, extra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'merv-conn-'))
  const c = makeConnectors({ file: join(dir, 'connectors.json'), keyPath: join(dir, 'secret.key'), claudeServers: () => claude, ...extra })
  return { dir, c }
}

test('a connector added in Settings reaches MERV, with its key sealed on disk', () => {
  const { dir, c } = fresh()
  c.add({ name: 'github', type: 'http', url: 'https://api.example.com/mcp/', secrets: { Authorization: 'Bearer tok-123456' } })
  assert.ok(!readFileSync(join(dir, 'connectors.json'), 'utf8').includes('tok-123456'))
  assert.deepEqual(c.servers().github, { type: 'http', url: 'https://api.example.com/mcp/', headers: { Authorization: 'Bearer tok-123456' } })
  const listed = c.list().servers.find((s) => s.name === 'github')
  assert.deepEqual(listed.secrets, ['Authorization'])
  assert.ok(!JSON.stringify(c.list()).includes('tok-123456'))
  rmSync(dir, { recursive: true, force: true })
})

test('only https addresses, sane names, and no clash with Claude Code or MERV', () => {
  const { dir, c } = fresh({ notion: { type: 'http', url: 'https://n.example/mcp' } })
  assert.throws(() => c.add({ name: 'web', type: 'http', url: 'http://example.com/mcp' }), /https/)
  assert.throws(() => c.add({ name: 'Bad Name', type: 'http', url: 'https://x.example' }), /lowercase/)
  assert.throws(() => c.add({ name: 'notion', type: 'http', url: 'https://x.example' }), /already/)
  assert.throws(() => c.add({ name: 'merv_dash', type: 'http', url: 'https://x.example' }), /MERV/)
  c.add({ name: 'local', type: 'http', url: 'http://localhost:3000/mcp' })
  rmSync(dir, { recursive: true, force: true })
})

test("Claude Code's servers can be switched off, ours on and off and removed", () => {
  const { dir, c } = fresh({ notion: { type: 'http', url: 'https://n.example/mcp' } }, { allowList: undefined })
  c.add({ name: 'files', type: 'stdio', command: 'npx', args: ['-y', 'some-server'], secrets: { API_KEY: 'k-1' } })
  assert.deepEqual(Object.keys(c.servers()).sort(), ['files', 'notion'])
  assert.deepEqual(c.servers().files.env, { API_KEY: 'k-1' })
  c.toggle('notion', false)
  c.toggle('files', false)
  assert.deepEqual(Object.keys(c.servers()), [])
  c.toggle('notion', true)
  c.remove('files')
  assert.deepEqual(Object.keys(c.servers()), ['notion'])
  assert.throws(() => c.remove('notion'), /Only connectors added here/)
  rmSync(dir, { recursive: true, force: true })
})

test('MERV_MCP_SERVERS still narrows the Claude Code list, and the account switch persists', () => {
  const { dir, c } = fresh({ a: { url: 'https://a.example' }, b: { url: 'https://b.example' } }, { allowList: 'b', accountDefault: true })
  assert.deepEqual(Object.keys(c.servers()), ['b'])
  assert.equal(c.account(), true)
  c.setAccount(false)
  assert.equal(c.account(), false)
  rmSync(dir, { recursive: true, force: true })
})
