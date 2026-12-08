// merv-core's apply_plan: root's half of enroll and desktop-password. It takes
// the plan the service user's half wrote and changes /etc/merv with jq, and
// refuses a plan that is not what that half writes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { seal, loadDesktopSecret } from '../bridge/desktop-secrets.mjs'
import { loadComputers } from '../bridge/remote-inventory.mjs'

const script = readFileSync(new URL('../core/merv-core', import.meta.url), 'utf8')
const fn = (name) => {
  const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(script)
  assert.ok(m, `${name} is in merv-core`)
  return m[0]
}
const usable = process.platform !== 'win32' && spawnSync('jq', ['--version']).status === 0

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'merv-plan-'))
  const etc = join(dir, 'etc')
  // root() runs the command as is; ownership is not what is under test.
  const body = [
    'set -euo pipefail',
    `MERV_USER="$(id -un)"`,
    'root() { if [ "$1" = chown ]; then return 0; fi; "$@"; }',
    fn('write_root'),
    fn('apply_plan'),
    'mkdir -p /etc/merv',
    'apply_plan "$1"',
  ]
    .join('\n')
    .replaceAll('/etc/merv', etc)
  const run = (plan) => {
    const file = join(dir, `plan-${randomBytes(4).toString('hex')}.json`)
    writeFileSync(file, JSON.stringify(plan))
    return spawnSync('bash', ['-c', body, 'apply', file], { encoding: 'utf8' })
  }
  const key = randomBytes(32)
  const keyPath = join(dir, 'secret.key')
  writeFileSync(keyPath, key)
  return { dir, etc, run, key, keyPath }
}

const entry = (name, extra = {}) => ({ name, host: '192.168.1.40', platform: 'windows', network: null, enrolledAt: '2026-12-08T00:00:00.000Z', enrolledBy: 'admin', allowCommands: true, ssh: { user: 'me', port: 22 }, ...extra })
const KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'

test('apply_plan enrolls: computers.json, known_hosts and the sealed password', { skip: !usable && 'needs bash and jq' }, () => {
  const { etc, run, key, keyPath } = setup()
  const plan = {
    op: 'enroll',
    name: 'Office-PC',
    alias: 'merv-office-pc',
    entry: entry('Office-PC', { rdp: { port: 3389, user: 'me', certificate: 'AB:CD' } }),
    pinned: [`merv-office-pc ssh-ed25519 ${KEY}`],
    secrets: { rdp: seal(key, 'Office-PC/rdp', 'hunter2') },
  }
  const r = run(plan)
  assert.equal(r.status, 0, r.stderr)
  const inv = loadComputers({ path: join(etc, 'computers.json'), checkFile: () => null })
  assert.deepEqual(inv.problems, [])
  assert.equal(inv.computers.length, 1)
  assert.equal(readFileSync(join(etc, 'known_hosts'), 'utf8').trim(), `merv-office-pc ssh-ed25519 ${KEY}`)
  const got = loadDesktopSecret('Office-PC', 'rdp', { store: join(etc, 'desktop-secrets.json'), keyPath, checkFile: () => null })
  assert.equal(got.password, 'hunter2')
  assert.ok(!readFileSync(join(etc, 'desktop-secrets.json'), 'utf8').includes('hunter2'))

  // Enrolling it again replaces it and its keys; another computer's stay.
  writeFileSync(join(etc, 'known_hosts'), `merv-other ssh-ed25519 ${KEY}\n` + readFileSync(join(etc, 'known_hosts'), 'utf8'))
  assert.equal(run({ ...plan, entry: entry('office-pc', { host: '192.168.1.41' }), name: 'office-pc', alias: 'merv-office-pc', secrets: {} }).status, 0)
  const again = JSON.parse(readFileSync(join(etc, 'computers.json'), 'utf8')).computers
  assert.deepEqual(again.map((c) => c.host), ['192.168.1.41'])
  const known = readFileSync(join(etc, 'known_hosts'), 'utf8').trim().split('\n')
  assert.deepEqual(known.map((l) => l.split(' ')[0]).sort(), ['merv-office-pc', 'merv-other'])

  // desktop-password: forget the RDP password.
  assert.equal(run({ op: 'secret', name: 'Office-PC', secrets: { rdp: null } }).status, 0)
  assert.equal(loadDesktopSecret('Office-PC', 'rdp', { store: join(etc, 'desktop-secrets.json'), keyPath, checkFile: () => null }).password, undefined)
})

test('apply_plan refuses what the service user half never writes', { skip: !usable && 'needs bash and jq' }, () => {
  const { etc, run, key } = setup()
  const good = { op: 'enroll', name: 'pc', alias: 'merv-pc', entry: entry('pc'), pinned: [`merv-pc ssh-ed25519 ${KEY}`], secrets: {} }
  const bad = [
    { ...good, op: 'unenroll' },
    { ...good, name: '../../etc/passwd' },
    { ...good, name: '-rf' },
    { ...good, alias: 'merv-other' }, // keys pinned under someone else's name
    { ...good, pinned: [`merv-other ssh-ed25519 ${KEY}`] },
    { ...good, pinned: [`merv-pc ssh-ed25519 ${KEY}\n@cert-authority * ssh-ed25519 ${KEY}`] },
    { ...good, entry: entry('another') }, // the entry is not the computer named
    { ...good, secrets: { rdp: 'plain text password' } },
    { ...good, secrets: { ssh: seal(key, 'pc/ssh', 'x') } },
  ]
  for (const plan of bad) {
    const r = run(plan)
    assert.notEqual(r.status, 0, JSON.stringify(plan))
    assert.match(r.stderr, /nothing was changed/)
  }
  assert.ok(!existsSync(join(etc, 'computers.json')), 'nothing was written')
  assert.ok(!existsSync(join(etc, 'known_hosts')))
})
