#!/usr/bin/env node
/**
 * The administrator's side of remote management, behind `merv-core`:
 *
 *   computers                       the enrolled computers
 *   enroll NAME HOST --platform P   enroll one (checks and pins its SSH host key)
 *     [--ssh USER] [--ssh-port N] [--rdp [PORT]] [--vnc [PORT]]
 *     [--network LABEL] [--no-commands] [--yes]
 *   unenroll NAME                   remove it and its pinned keys
 *   test NAME                       sign in once with MERV's key (as the service user)
 *   ssh-key [rotate]                MERV Core's public key, made if missing
 *   audit [N]                       the last N audit events
 *   network check | init            check the settings file / write the defaults
 *
 * enroll, unenroll and network init write to /etc/merv and run as root (the
 * merv-core wrapper uses sudo); the MERV service cannot write there, so MERV
 * cannot enroll anything himself.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { DEFAULT_CONFIG, NETWORK_CONFIG_PATH, loadConfig, isManagedAddress } from '../bridge/network-config.mjs'
import { PATHS, makeAudit, makeSessions, vetHost } from '../bridge/device-security.mjs'
import { loadComputers, makeNetwork, normName, parseComputers } from '../bridge/remote-inventory.mjs'
import { hostAlias, makeRemoteAccess } from '../bridge/remote-access.mjs'

const [cmd, ...rest] = process.argv.slice(2)
const die = (msg) => {
  console.error(msg)
  process.exit(1)
}

function flags(args) {
  const pos = []
  const f = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('--')) {
      pos.push(a)
      continue
    }
    const key = a.slice(2)
    const next = args[i + 1]
    if (['no-commands', 'yes'].includes(key)) f[key] = true
    else if (['rdp', 'vnc'].includes(key)) {
      if (next && /^\d+$/.test(next)) {
        f[key] = Number(next)
        i++
      } else f[key] = true
    } else {
      if (next === undefined || next.startsWith('--')) die(`--${key} needs a value.`)
      f[key] = next
      i++
    }
  }
  return { pos, f }
}

function readStore() {
  try {
    return JSON.parse(readFileSync(PATHS.computers, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return { computers: [] }
    die(`Could not read ${PATHS.computers}: ${err.message}`)
  }
}

function writeAtomic(path, text, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, text, { mode })
  chmodSync(tmp, mode)
  renameSync(tmp, path)
}

async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const a = await rl.question(question)
  rl.close()
  return a.trim().toLowerCase()
}

function publicKeyText() {
  try {
    return readFileSync(`${PATHS.sshKey}.pub`, 'utf8').trim()
  } catch {
    return null
  }
}

/** The Core's own private addresses, for authorized_keys from="…". */
function coreAddresses() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && !a.internal && isManagedAddress(a.address) && !/^fe80/i.test(a.address))
    .map((a) => a.address)
}

function keyInstructions(platform) {
  const pub = publicKeyText() ?? '(no key yet: run merv-core ssh-key first)'
  const from = coreAddresses()
  const restricted = from.length ? `from="${from.join(',')}",no-agent-forwarding,no-port-forwarding,no-X11-forwarding ${pub}` : pub
  const lines = ['', "Put MERV Core's public key on that computer:"]
  if (platform === 'windows') {
    lines.push(
      '  Windows (OpenSSH Server: Settings → System → Optional features → OpenSSH Server, then start the',
      '  "OpenSSH SSH Server" service). For an administrator account, in an admin PowerShell:',
      '',
      `    Add-Content -Path C:\\ProgramData\\ssh\\administrators_authorized_keys -Value '${restricted}'`,
      '    icacls C:\\ProgramData\\ssh\\administrators_authorized_keys /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F"',
      '',
      '  For a normal account, add the same line to C:\\Users\\<user>\\.ssh\\authorized_keys instead.',
    )
  } else {
    lines.push('  Linux or Mac (Remote Login on in System Settings → General → Sharing), as the user MERV signs in as:', '', `    echo '${restricted}' >> ~/.ssh/authorized_keys`)
  }
  lines.push('', '  The from="…" part only accepts the key from MERV Core\'s addresses. To revoke MERV later, delete that line.')
  return lines.join('\n')
}

async function enroll(args) {
  const { pos, f } = flags(args)
  const [name, host] = pos
  if (!name || !host) die('Usage: merv-core enroll NAME HOST --platform windows|linux|mac [--ssh USER] [--ssh-port 22] [--rdp [PORT]] [--vnc [PORT]] [--network LABEL] [--no-commands] [--yes]')
  if (!f.platform) die('Say which OS it runs: --platform windows, linux or mac.')
  if (!f.ssh && !f.rdp && !f.vnc) die('Say how MERV reaches it: --ssh USER (a terminal), and/or --rdp / --vnc (remote desktop, coming next).')

  const entry = {
    name,
    host,
    platform: f.platform,
    network: f.network ?? null,
    enrolledAt: new Date().toISOString(),
    enrolledBy: process.env.SUDO_USER || process.env.USER || 'administrator',
    allowCommands: !f['no-commands'],
    ...(f.ssh ? { ssh: { user: f.ssh, port: Number(f['ssh-port'] ?? 22) } } : {}),
    ...(f.rdp ? { rdp: { port: f.rdp === true ? 3389 : f.rdp } } : {}),
    ...(f.vnc ? { vnc: { port: f.vnc === true ? 5900 : f.vnc } } : {}),
  }
  const checked = parseComputers([entry])
  if (checked.problems.length) die(checked.problems.join('\n'))
  if (!['windows', 'linux', 'mac'].includes(f.platform)) die('--platform must be windows, linux or mac.')

  const { config } = loadConfig()
  const v = await vetHost(host, config)
  if (v.error) die(v.error)
  console.log(`${name} → ${host} (${v.addresses.join(', ')})`)

  let pinned = []
  if (entry.ssh) {
    const port = String(entry.ssh.port)
    const scan = spawnSync('ssh-keyscan', ['-T', '6', '-p', port, '-t', 'ed25519,ecdsa,rsa', v.address], { encoding: 'utf8' })
    const keys = String(scan.stdout ?? '')
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
    if (!keys.length) die(`No SSH server answered at ${v.address}:${port}. Turn on its SSH server (see merv-core ssh-key for the steps) and try again.`)
    const fp = spawnSync('ssh-keygen', ['-l', '-f', '-'], { input: keys.join('\n') + '\n', encoding: 'utf8' })
    console.log('\nIts SSH host key fingerprints:')
    console.log(String(fp.stdout).trim().replace(/^/gm, '  '))
    console.log(
      `\nTo be sure this is really ${name}, compare with what it says itself:\n` +
        (f.platform === 'windows'
          ? '  (admin PowerShell)  Get-ChildItem C:\\ProgramData\\ssh\\ssh_host_*_key.pub | % { ssh-keygen -lf $_ }'
          : '  for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done'),
    )
    if (!f.yes) {
      const a = await ask('\nDo they match, and enroll it? [y/N] ')
      if (a !== 'y' && a !== 'yes') die('Not enrolled.')
    }
    const alias = hostAlias(name)
    pinned = keys.map((l) => {
      const [, type, key] = l.split(/\s+/)
      return `${alias} ${type} ${key}`
    })
  } else if (!f.yes) {
    const a = await ask(`Enroll ${name} at ${host}? [y/N] `)
    if (a !== 'y' && a !== 'yes') die('Not enrolled.')
  }

  // known_hosts: this alias's lines replaced.
  if (pinned.length) {
    const alias = hostAlias(name)
    let known = ''
    try {
      known = readFileSync(PATHS.knownHosts, 'utf8')
    } catch {}
    const kept = known.split('\n').filter((l) => l && l.split(/\s+/)[0] !== alias)
    writeAtomic(PATHS.knownHosts, [...kept, ...pinned].join('\n') + '\n', 0o644)
  }

  const store = readStore()
  const list = (store.computers ?? []).filter((c) => normName(c.name) !== normName(name))
  list.push(entry)
  writeAtomic(PATHS.computers, JSON.stringify({ computers: list }, null, 2) + '\n', 0o644)
  makeAudit().log('enrollment', { device: name, host, platform: f.platform, by: entry.enrolledBy, ssh: entry.ssh?.user, rdp: Boolean(entry.rdp), vnc: Boolean(entry.vnc) })

  console.log(`\nEnrolled ${name}.`)
  if (entry.ssh) {
    console.log(keyInstructions(f.platform))
    console.log(`\nThen check it: merv-core computers test ${name}`)
  }
  if (entry.rdp || entry.vnc) console.log('\nRemote desktop is recorded; MERV will use it once the desktop gateway is set up on the Core.')
}

function unenroll(args) {
  const [name] = args
  if (!name) die('Usage: merv-core unenroll NAME')
  const store = readStore()
  const before = store.computers?.length ?? 0
  const list = (store.computers ?? []).filter((c) => normName(c.name) !== normName(name))
  if (list.length === before) die(`${name} is not enrolled.`)
  writeAtomic(PATHS.computers, JSON.stringify({ computers: list }, null, 2) + '\n', 0o644)
  try {
    const alias = hostAlias(name)
    const known = readFileSync(PATHS.knownHosts, 'utf8')
    writeAtomic(PATHS.knownHosts, known.split('\n').filter((l) => l && l.split(/\s+/)[0] !== alias).join('\n') + '\n', 0o644)
  } catch {}
  makeAudit().log('unenrollment', { device: name, by: process.env.SUDO_USER || process.env.USER })
  console.log(`${name} is no longer enrolled, and its pinned keys are gone.`)
  console.log("To revoke MERV's key on it too, delete MERV Core's line from its authorized_keys.")
}

function list() {
  const { computers, problems } = loadComputers()
  if (!computers.length) console.log('No computers enrolled. merv-core enroll NAME HOST --platform … --ssh USER')
  for (const c of computers) {
    const via = [c.ssh && `SSH ${c.ssh.user}@${c.ssh.port}`, c.rdp && `RDP ${c.rdp.port}`, c.vnc && `VNC ${c.vnc.port}`].filter(Boolean).join(', ')
    console.log(`  ${c.name.padEnd(20)} ${c.host.padEnd(28)} ${String(c.platform).padEnd(8)} ${via}${c.allowCommands ? '' : ' (no commands)'}`)
  }
  for (const p of problems) console.log(`  ! ${p}`)
}

async function test(args) {
  const [name] = args
  if (!name) die('Usage: merv-core computers test NAME')
  const { config } = loadConfig()
  const audit = makeAudit({ enabled: config.security.auditSessions })
  const sessions = makeSessions({ max: config.limits.maxConcurrentSessions, audit, sweepMs: 3_600_000 })
  const network = makeNetwork({ config: { ...config, discovery: { ...config.discovery, lan: false, tailscale: false } }, audit })
  await network.refresh()
  const r = network.find(name)
  if (!r) die(`${name} is not enrolled.`)
  const access = makeRemoteAccess({ network, sessions, audit, config })
  const v = await access.verify(r)
  sessions.stop()
  if (v.error) die(`${name}: ${v.error}`)
  const m = await access.metrics(r)
  console.log(`${name}: MERV signed in with its key, and the host identity matched.`)
  if (!m.error) console.log(`  ${m.metrics.os ?? ''} — ${m.metrics.host ?? ''}`)
}

function sshKey(args) {
  const key = PATHS.sshKey
  if (args[0] === 'rotate') {
    if (existsSync(key)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      renameSync(key, `${key}.revoked-${stamp}`)
      try {
        renameSync(`${key}.pub`, `${key}.pub.revoked-${stamp}`)
      } catch {}
      console.log('The old key is set aside. Every enrolled computer needs the new key in its authorized_keys.')
    }
  }
  if (!existsSync(key)) {
    mkdirSync(dirname(key), { recursive: true, mode: 0o700 })
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `merv-core@${hostname()}`, '-f', key], { stdio: 'inherit' })
    makeAudit().log('ssh-key', { action: args[0] === 'rotate' ? 'rotated' : 'created' })
  }
  console.log("MERV Core's public key (safe to share; the private half never leaves the Core):\n")
  console.log(`  ${publicKeyText()}`)
  console.log(keyInstructions('linux'))
  console.log(keyInstructions('windows'))
}

function audit(args) {
  const n = Number(args[0]) || 30
  const events = makeAudit().tail(n)
  if (!events.length) console.log(`No audit events yet (${PATHS.audit}).`)
  for (const e of events) {
    const { at, event, ...rest } = e
    console.log(`${at.replace('T', ' ').slice(0, 19)}  ${event.padEnd(18)} ${Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ')}`)
  }
}

function network(args) {
  if (args[0] === 'init') {
    if (existsSync(NETWORK_CONFIG_PATH)) {
      console.log(`${NETWORK_CONFIG_PATH} already exists; left as it is.`)
    } else {
      writeAtomic(NETWORK_CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 0o644)
      console.log(`Wrote ${NETWORK_CONFIG_PATH} with the defaults.`)
    }
  }
  const { problems, found, path } = loadConfig()
  if (!found) console.log(`${path} does not exist; MERV uses the defaults (merv-core network init writes them out).`)
  else if (!problems.length) console.log(`${path} is valid.`)
  for (const p of problems) console.log(`  ! ${p}`)
  if (problems.length) process.exitCode = 2
}

switch (cmd) {
  case 'list':
  case undefined:
    list()
    break
  case 'enroll':
    await enroll(rest)
    break
  case 'unenroll':
    unenroll(rest)
    break
  case 'test':
    await test(rest)
    break
  case 'ssh-key':
    sshKey(rest)
    break
  case 'audit':
    audit(rest)
    break
  case 'network':
    network(rest)
    break
  default:
    die(`Unknown: ${cmd}`)
}
