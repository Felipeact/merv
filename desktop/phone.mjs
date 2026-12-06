/**
 * Reaching MERV from the phone: the pieces `npm run remote` and the desktop
 * app's "Phone access" switch share.
 *
 *   - Tailscale: finding its command line, and this computer's name on the
 *     tailnet, which becomes MERV's https:// address for the phone;
 *   - the /ask token: the key the screen-off "Hello Merv" Shortcut sends.
 *
 * Kept free of anything that exits or prints, so the desktop app can show the
 * same problems in a dialog that the terminal launcher prints.
 */

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where the Tailscale command line lives. The desktop apps don't always put it on PATH. */
export function findTailscale() {
  const candidates = [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
    'C:\\Program Files\\Tailscale\\tailscale.exe',
  ]
  for (const c of candidates) {
    if (c !== 'tailscale' && !existsSync(c)) continue
    const r = spawnSync(c, ['version'], { encoding: 'utf8', timeout: 5000 })
    if (r.status === 0) return c
  }
  return null
}

/**
 * This computer's tailnet name, or why there isn't one.
 * @returns {{ bin: string, name: string } | { problem: string[] }}
 */
export function tailnetName() {
  const bin = findTailscale()
  if (!bin) {
    return {
      problem: [
        'Tailscale is not installed (or its command line is not on PATH).',
        '',
        '  1. Install it on this computer and on your phone: https://tailscale.com/download',
        '  2. Sign in to the same account on both.',
        '  3. In the admin console (DNS page), turn on MagicDNS and HTTPS certificates.',
      ],
    }
  }
  const st = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 10_000 })
  let status
  try {
    status = JSON.parse(st.stdout)
  } catch {
    return { problem: [`Could not read \`tailscale status\`: ${(st.stderr || st.stdout || '').trim()}`] }
  }
  if (status.BackendState !== 'Running') {
    return {
      problem: [
        `Tailscale is ${status.BackendState ?? 'not running'} on this computer.`,
        'Open the Tailscale app (or run `tailscale up`) and sign in, then try again.',
      ],
    }
  }
  const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '')
  if (!name) {
    return {
      problem: [
        'This computer has no Tailscale name. Turn on MagicDNS in the Tailscale',
        'admin console (DNS page), then try again.',
      ],
    }
  }
  return { bin, name }
}

/**
 * The phone's key to /ask (bridge/ask.mjs). Made once and kept, so the
 * Shortcut set up today still works tomorrow; delete the file to issue a new
 * one. MERV_ASK_TOKEN, when set, wins.
 */
export function askToken(env = process.env) {
  if (env.MERV_ASK_TOKEN?.trim()) return env.MERV_ASK_TOKEN.trim()
  const home = env.MERV_HOME?.trim() || join(homedir(), '.merv')
  const file = join(home, 'ask-token')
  if (existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim()
    if (saved) return saved
  }
  mkdirSync(home, { recursive: true })
  const token = randomBytes(24).toString('base64url')
  writeFileSync(file, token + '\n', { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {
    /* Windows: no POSIX modes; the file sits in the user's own profile */
  }
  return token
}

/** The addresses to put in the phone, for a tailnet name. */
export function phoneAddresses(name) {
  const origin = `https://${name}`
  return {
    origin,
    app: origin,
    tapToTalk: `${origin}/?listen`,
    ask: `${origin}/bridge/ask?format=json`,
  }
}

/**
 * The tailnet names of the other devices that are online, for finding MERV
 * Core (desktop/core.cjs). Empty when Tailscale is missing or not signed in.
 * @returns {string[]}
 */
export function tailnetPeers() {
  const bin = findTailscale()
  if (!bin) return []
  const st = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 10_000 })
  let status
  try {
    status = JSON.parse(st.stdout)
  } catch {
    return []
  }
  return Object.values(status.Peer ?? {})
    .filter((p) => p?.Online && p.DNSName)
    .map((p) => String(p.DNSName).replace(/\.$/, ''))
}
