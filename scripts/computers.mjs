#!/usr/bin/env node
/**
 * The administrator's side of remote management, behind `merv-core`:
 *
 *   computers                       the enrolled computers
 *   enroll NAME HOST --platform P   enroll one (checks and pins its SSH host key
 *     [--ssh USER] [--ssh-port N]     and its RDP certificate; asks for the desktop
 *     [--rdp [PORT]] [--rdp-user U]   password, stored encrypted, never shown)
 *     [--vnc [PORT]] [--vnc-user U]
 *     [--network LABEL] [--no-commands] [--yes]
 *   desktop-password NAME rdp|vnc   change a stored remote-desktop password
 *   unenroll NAME                   remove it, its pinned keys and its passwords
 *   test NAME                       sign in once (SSH with MERV's key, and its remote
 *                                   desktop), as the service user
 *   ssh-key [rotate]                MERV Core's public key, made if missing
 *   audit [N] | audit verify        the last N audit events / check the log's hash chain
 *   network check | init            check the settings file / write the defaults
 *   doctor                          check permissions, the audit log, who may manage
 *                                   computers, and that nothing is on the internet
 *
 * unenroll and network init write to /etc/merv and run as root (the merv-core
 * wrapper uses sudo); the MERV service cannot write there, so MERV cannot
 * enroll anything himself.
 *
 * enroll and desktop-password run in two halves. This script runs as the
 * service user with MERV_PLAN set: it does the parsing, the network checks
 * (host vetting, SSH key scan, RDP certificate) and the questions, seals any
 * password, and writes what is to change to the MERV_PLAN file. merv-core's
 * apply_plan, as root, checks that file and writes /etc/merv with jq: root runs
 * none of this code and talks to no computer. `recorded` (service user again)
 * then writes the audit entry and the closing lines.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { DEFAULT_CONFIG, NETWORK_CONFIG_PATH, loadConfig, isManagedAddress } from '../bridge/network-config.mjs'
import { PATHS, credentialProblems, makeAudit, makeSessions, verifyAudit, vetHost } from '../bridge/device-security.mjs'
import { loadComputers, makeNetwork, normName, parseComputers } from '../bridge/remote-inventory.mjs'
import { hostAlias, makeRemoteAccess } from '../bridge/remote-access.mjs'
import { makeRemoteDesktop, normFingerprint, rdpCertificate } from '../bridge/remote-desktop.mjs'
import { SECRET_PATHS, ensureKey, removeDesktopSecrets, seal, storeDesktopSecret } from '../bridge/desktop-secrets.mjs'
import { makeNetworkGuard } from '../bridge/network-auth.mjs'
import { readFunnel, readTailnetOwner } from '../bridge/tailnet.mjs'

const [cmd, ...rest] = process.argv.slice(2)
// Staged (see the top): where the plan goes, and who is doing this.
const PLAN = process.env.MERV_PLAN?.trim() || null
const BY = process.env.MERV_BY?.trim() || process.env.SUDO_USER || process.env.USER || 'administrator'

/** A password sealed with MERV's key, as desktop-secrets.mjs stores it. */
const sealed = (name, protocol, password) => seal(ensureKey(SECRET_PATHS.key), `${name}/${protocol}`, password)

function writePlan(plan) {
  writeFileSync(PLAN, JSON.stringify(plan) + '\n', { mode: 0o600 })
}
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
    if (['no-commands', 'yes', 'password-stdin'].includes(key)) f[key] = true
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

/**
 * A password, typed without echo. From a pipe (--password-stdin, or no
 * terminal), the first line of input.
 */
function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin
    if (!stdin.isTTY) {
      const rl = createInterface({ input: stdin })
      let got = null
      rl.once('line', (l) => {
        got = l
        rl.close()
      })
      rl.once('close', () => resolve(got ?? ''))
      return
    }
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let s = ''
    const done = () => {
      stdin.off('data', on)
      stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write('\n')
      resolve(s)
    }
    const on = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return done()
        if (c === '\u0003') {
          stdin.setRawMode(false)
          process.stdout.write('\n')
          process.exit(130)
        }
        if (c === '\u007f' || c === '\b') s = s.slice(0, -1)
        else s += c
      }
    }
    stdin.on('data', on)
  })
}

async function askPassword(what, { allowEmpty = false } = {}) {
  for (let i = 0; i < 3; i++) {
    const a = await askHidden(`${what}: `)
    if (!process.stdin.isTTY) return a
    if (!a && allowEmpty) return ''
    if (!a) {
      console.log('  (empty; try again)')
      continue
    }
    const b = await askHidden('Again, to be sure: ')
    if (a === b) return a
    console.log("  They don't match; try again.")
  }
  die('No password set.')
}

/** How to read an RDP certificate's fingerprint on the computer itself. */
function rdpFingerprintHelp(platform) {
  return platform === 'windows'
    ? "  (PowerShell)  $c = Get-ChildItem 'Cert:\\LocalMachine\\Remote Desktop' | Select -First 1; " +
        "[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($c.RawData)) -replace '-',':'"
    : '  (xrdp)  openssl x509 -in /etc/xrdp/cert.pem -noout -fingerprint -sha256'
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
  if (!name || !host) {
    die('Usage: merv-core enroll NAME HOST --platform windows|linux|mac [--ssh USER] [--ssh-port 22] [--rdp [PORT] --rdp-user USER] [--vnc [PORT]] [--network LABEL] [--no-commands] [--yes]')
  }
  if (!f.platform) die('Say which OS it runs: --platform windows, linux or mac.')
  if (f['rdp-user'] && !f.rdp) f.rdp = true
  if (f['vnc-user'] && !f.vnc) f.vnc = true
  if (!f.ssh && !f.rdp && !f.vnc) die('Say how MERV reaches it: --ssh USER (a terminal), and/or --rdp --rdp-user USER / --vnc (remote desktop).')
  if (f.rdp && !f['rdp-user']) die('RDP signs in as an account on that computer: add --rdp-user USER (or DOMAIN\\USER).')

  const entry = {
    name,
    host,
    platform: f.platform,
    network: f.network ?? null,
    enrolledAt: new Date().toISOString(),
    enrolledBy: BY,
    allowCommands: !f['no-commands'],
    ...(f.ssh ? { ssh: { user: f.ssh, port: Number(f['ssh-port'] ?? 22) } } : {}),
    ...(f.rdp ? { rdp: { port: f.rdp === true ? 3389 : f.rdp, user: f['rdp-user'], certificate: /** @type {string | undefined} */ (undefined), ...(f['rdp-domain'] ? { domain: f['rdp-domain'] } : {}) } } : {}),
    ...(f.vnc ? { vnc: { port: f.vnc === true ? 5900 : f.vnc, ...(f['vnc-user'] ? { user: f['vnc-user'] } : {}) } } : {}),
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
    const alias = hostAlias(name)
    pinned = keys.map((l) => {
      const [, type, key] = l.split(/\s+/)
      return `${alias} ${type} ${key}`
    })
  }
  if (entry.rdp) {
    const cert = await rdpCertificate(v.address, entry.rdp.port)
    if (cert.error) die(`Could not read ${name}'s RDP certificate at ${v.address}:${entry.rdp.port}: ${cert.error}. Turn on Remote Desktop and try again.`)
    entry.rdp.certificate = normFingerprint(cert.fingerprint)
    console.log(`\nIts RDP certificate (${cert.subject ?? 'no name'}, valid to ${cert.validTo ?? '?'}), SHA-256:\n  ${entry.rdp.certificate}`)
    console.log(`\nTo be sure this is really ${name}, compare with what it says itself:\n${rdpFingerprintHelp(f.platform)}`)
  }
  if (entry.vnc) {
    console.log('\nVNC has no identity to check and no encryption of its own: MERV only uses it over Tailscale')
    console.log("(or wherever the network settings' security.allowUnencryptedVnc allows).")
  }
  if (!f.yes) {
    const a = await ask(pinned.length || entry.rdp ? '\nDo they match, and enroll it? [y/N] ' : `Enroll ${name} at ${host}? [y/N] `)
    if (a !== 'y' && a !== 'yes') die('Not enrolled.')
  }
  /** @type {Record<string, string | null>} */
  const passwords = {}
  if (entry.rdp) passwords.rdp = await askPassword(`Password of ${entry.rdp.user} on ${name} (for RDP)`)
  if (entry.vnc) passwords.vnc = (await askPassword(`VNC password of ${name} (empty for none)`, { allowEmpty: true })) || null

  if (PLAN) {
    const secrets = Object.fromEntries(Object.entries(passwords).map(([p, pw]) => [p, pw == null ? null : sealed(name, p, pw)]))
    writePlan({ op: 'enroll', name, alias: hostAlias(name), entry, pinned, secrets })
    return
  }
  for (const [p, pw] of Object.entries(passwords)) storeDesktopSecret(name, p, pw)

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
  enrolled(entry)
}

/** The audit entry and the closing lines of an enrollment. */
function enrolled(entry) {
  const { name } = entry
  makeAudit().log('enrollment', { device: name, host: entry.host, platform: entry.platform, by: entry.enrolledBy, ssh: entry.ssh?.user, rdp: Boolean(entry.rdp), vnc: Boolean(entry.vnc) })

  console.log(`\nEnrolled ${name}.`)
  if (entry.ssh) {
    console.log(keyInstructions(entry.platform))
    console.log(`\nThen check it: merv-core computers test ${name}`)
  }
  if (entry.rdp || entry.vnc) {
    console.log(`\nIts ${entry.rdp ? 'RDP' : 'VNC'} password is stored encrypted on the Core (never in computers.json).`)
    console.log(`Check it: merv-core computers test ${name}`)
  }
}

/** After apply_plan: the service user's half of what a plan did. */
function recorded(args) {
  const [path] = args
  let plan
  try {
    plan = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    die('Could not read the plan that was applied.')
  }
  if (plan.op === 'enroll') return enrolled(plan.entry)
  if (plan.op === 'secret') {
    for (const protocol of Object.keys(plan.secrets ?? {})) makeAudit().log('credential-change', { device: plan.name, protocol, by: BY })
    return console.log(`Stored, encrypted. Check it: merv-core computers test ${plan.name}`)
  }
  die(`Unknown plan: ${plan.op}`)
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
  removeDesktopSecrets(name)
  makeAudit().log('unenrollment', { device: name, by: process.env.SUDO_USER || process.env.USER })
  console.log(`${name} is no longer enrolled, and its pinned keys and stored passwords are gone.`)
  console.log("To revoke MERV's key on it too, delete MERV Core's line from its authorized_keys.")
}

function list() {
  const { computers, problems } = loadComputers()
  if (!computers.length) console.log('No computers enrolled. merv-core enroll NAME HOST --platform … --ssh USER')
  for (const c of computers) {
    const via = [c.ssh && `SSH ${c.ssh.user}@${c.ssh.port}`, c.rdp && `RDP ${c.rdp.user ?? '?'}@${c.rdp.port}`, c.vnc && `VNC ${c.vnc.port}`].filter(Boolean).join(', ')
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
  let failed = false
  if (r.enrolled.ssh) {
    const access = makeRemoteAccess({ network, sessions, audit, config })
    const v = await access.verify(r)
    if (v.error) {
      failed = true
      console.log(`${name} over SSH: ${v.error}`)
    } else {
      const m = await access.metrics(r)
      console.log(`${name} over SSH: MERV signed in with its key, and the host identity matched.`)
      if (!m.error) console.log(`  ${m.metrics.os ?? ''} — ${m.metrics.host ?? ''}`)
    }
  }
  if (r.enrolled.rdp || r.enrolled.vnc) {
    const desktop = makeRemoteDesktop({ network, sessions, audit, config })
    const s = await desktop.screenshot(r, { identity: 'merv-core computers test' })
    desktop.stopAll()
    const p = (r.enrolled.rdp ? 'RDP' : 'VNC')
    if (s.error) {
      failed = true
      console.log(`${name} remote desktop (${p}): ${s.error}`)
    } else {
      console.log(`${name} remote desktop (${p}): signed in${r.enrolled.rdp ? ', certificate matched' : ''}; the screen is ${s.shot.sourceWidth}×${s.shot.sourceHeight}.`)
      if (s.desktop.warning) console.log(`  Note: ${s.desktop.warning}`)
    }
  }
  sessions.stop()
  if (failed) process.exit(1)
}

async function desktopPassword(args) {
  const [name, protocol] = args
  if (!name || !['rdp', 'vnc'].includes(protocol)) die('Usage: merv-core desktop-password NAME rdp|vnc')
  const c = loadComputers().computers.find((x) => normName(x.name) === normName(name))
  if (!c) die(`${name} is not enrolled.`)
  if (!c[protocol]) die(`${c.name} is not enrolled for ${protocol.toUpperCase()}.`)
  const pw = await askPassword(protocol === 'rdp' ? `New password of ${c.rdp.user} on ${c.name}` : `New VNC password of ${c.name} (empty for none)`, { allowEmpty: protocol === 'vnc' })
  if (PLAN) return writePlan({ op: 'secret', name: c.name, secrets: { [protocol]: pw ? sealed(c.name, protocol, pw) : null } })
  storeDesktopSecret(c.name, protocol, pw || null)
  makeAudit().log('credential-change', { device: c.name, protocol, by: BY })
  console.log(`Stored, encrypted. Check it: merv-core computers test ${c.name}`)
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
  if (args[0] === 'verify') {
    const { config } = loadConfig()
    const r = verifyAudit(PATHS.audit, { keep: config.limits.auditLogFiles })
    if (r.ok) console.log(`The audit log is intact: ${r.count} events, each following the one before.`)
    else {
      console.log(`The audit log has been changed: ${r.file}, line ${r.line}: ${r.reason}.`)
      process.exitCode = 2
    }
    return
  }
  const n = Number(args[0]) || 30
  const events = makeAudit().tail(n)
  if (!events.length) console.log(`No audit events yet (${PATHS.audit}).`)
  for (const e of events) {
    const { at, event, prev, ...rest } = e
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

/** Everything `merv-core doctor` checks from inside MERV (the wrapper adds the system side). */
async function doctor() {
  let bad = 0
  const ok = (m) => console.log(`  ok  ${m}`)
  const warn = (m) => {
    bad++
    console.log(`  !   ${m}`)
  }
  const { config, problems, found, path } = loadConfig()
  if (problems.length) for (const p of problems) warn(`settings: ${p}`)
  else ok(found ? `network settings valid (${path})` : 'network settings: the defaults (no file)')

  const perms = credentialProblems({ extra: [[SECRET_PATHS.store, 'sealed'], [SECRET_PATHS.key, 'private'], [NETWORK_CONFIG_PATH, 'admin']] })
  if (perms.length) for (const p of perms) warn(p)
  else ok('credential and enrollment files: permissions right')

  const a = verifyAudit(PATHS.audit, { keep: config.limits.auditLogFiles })
  if (a.ok) ok(`audit log intact (${a.count} events)`)
  else warn(`audit log changed: ${a.file}, line ${a.line}: ${a.reason}`)

  const guard = makeNetworkGuard({
    config,
    owner: () => readTailnetOwner(),
    funnel: () => readFunnel(),
    bridgeHost: process.env.MERV_BRIDGE_HOST?.trim() || '127.0.0.1',
    guacdHost: process.env.MERV_GUACD_HOST?.trim() || '127.0.0.1',
  })
  const d = await guard.describe()
  if (d.problem) warn(d.problem)
  else ok('bridge and remote desktop gateway on loopback; Tailscale Funnel off')
  if (d.managers.length) {
    ok(`may manage computers from other devices: ${d.managers.join(', ')}${d.managersFrom === 'tailscale' ? " (this Core's Tailscale user; security.managers to change)" : ''}`)
  } else warn('nobody may manage computers from other devices: Tailscale did not say who owns this Core; set security.managers (or, on MERV\'s own VPN: merv-core vpn add NAME --manager)')
  const l = config.limits
  ok(`limits: ${l.maxConcurrentSessions} sessions, ${l.sessionIdleTimeoutMinutes} min idle, ${l.maxSessionMinutes} min at most, lockout after ${l.maxAuthFailures} failed sign-ins for ${l.authLockoutMinutes} min`)
  if (bad) process.exitCode = 2
}

switch (cmd) {
  case 'doctor':
    await doctor()
    break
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
  case 'desktop-password':
    await desktopPassword(rest)
    break
  case 'recorded':
    recorded(rest)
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
