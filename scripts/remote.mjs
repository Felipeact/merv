/**
 * Run MERV so you can reach it from your phone, anywhere: `npm run remote`.
 *
 * Three children, stopped together with Ctrl-C:
 *
 *   bridge  — the brain, on 127.0.0.1:8787 exactly as with `npm start`;
 *   face    — the interface, built for production and served on 127.0.0.1,
 *             with /bridge forwarded to the brain (see vite.config.ts);
 *   tailnet — `tailscale serve`, which gives that server an https:// address
 *             reachable only from devices signed in to your own Tailscale
 *             network. HTTPS is not optional: a phone will not give a page
 *             the microphone over plain http.
 *
 * Nothing listens on a public interface, and `tailscale serve` is deliberately
 * not `tailscale funnel`: the bridge has no login of its own and can run tools
 * on this computer, so the only people who may reach it are you, through your
 * tailnet. The serve runs in the foreground and stops with this script, so it
 * leaves no lasting change to your Tailscale configuration.
 *
 * Flags:
 *   --writes        let MERV take real actions, as with `npm start -- --writes`
 *   --dev           serve the dev server instead of a production build
 *                   (live reload, but hundreds of requests on a phone's data)
 *   --host NAME     skip Tailscale detection and serve under this name — for
 *                   a reverse proxy of your own, which must provide HTTPS
 *   --no-serve      start the bridge and face only; you run the tunnel yourself
 */

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { run, vendorWasm } from './procs.mjs'

const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const valueOf = (f) => {
  const i = argv.indexOf(f)
  return i >= 0 ? argv[i + 1] : undefined
}

const writes = has('--writes')
const dev = has('--dev')
const serve = !has('--no-serve') && !valueOf('--host')
const port = Number(process.env.PORT) || (dev ? 5173 : 4173)

/** Where the Tailscale command line lives. The desktop apps don't always put it on PATH. */
function findTailscale() {
  const candidates = [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    'C:\\Program Files\\Tailscale\\tailscale.exe',
  ]
  for (const c of candidates) {
    if (c !== 'tailscale' && !existsSync(c)) continue
    const r = spawnSync(c, ['version'], { encoding: 'utf8' })
    if (r.status === 0) return c
  }
  return null
}

function fail(lines) {
  console.error('\n' + lines.join('\n') + '\n')
  process.exit(1)
}

let tailscale = null
let name = valueOf('--host')?.trim().replace(/\.$/, '')

if (!name) {
  tailscale = findTailscale()
  if (!tailscale) {
    fail([
      'Tailscale is not installed (or its command line is not on PATH).',
      '',
      '  1. Install it on this computer and on your phone: https://tailscale.com/download',
      '  2. Sign in to the same account on both.',
      '  3. In the admin console (DNS page), turn on MagicDNS and HTTPS certificates.',
      '  4. Run `npm run remote` again.',
    ])
  }
  const st = spawnSync(tailscale, ['status', '--json'], { encoding: 'utf8' })
  let status
  try {
    status = JSON.parse(st.stdout)
  } catch {
    fail([`Could not read \`tailscale status\`: ${(st.stderr || st.stdout || '').trim()}`])
  }
  if (status.BackendState !== 'Running') {
    fail([
      `Tailscale is ${status.BackendState ?? 'not running'} on this computer.`,
      'Open the Tailscale app (or run `tailscale up`) and sign in, then try again.',
    ])
  }
  name = String(status.Self?.DNSName ?? '').replace(/\.$/, '')
  if (!name) {
    fail([
      'This computer has no Tailscale name. Turn on MagicDNS in the Tailscale',
      'admin console (DNS page), then try again.',
    ])
  }
}

const origin = `https://${name}`

vendorWasm()
if (!dev) {
  console.log('\nBuilding the interface for production…\n')
  const built = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], {
    stdio: 'inherit',
  })
  if (built.status !== 0) fail(['The build failed — see above. `npm run remote -- --dev` skips it.'])
}

// The bridge trusts localhost by default; the remote address has to be named.
// Anything already in MERV_ALLOWED_ORIGINS is kept.
const allowed = [process.env.MERV_ALLOWED_ORIGINS, origin].filter(Boolean).join(',')
/**
 * The phone's key to /ask, the endpoint a Shortcut uses to talk to MERV with
 * the screen off (bridge/ask.mjs). Made once and kept, so the Shortcut set up
 * today still works tomorrow; delete the file to issue a new one.
 */
function askToken() {
  if (process.env.MERV_ASK_TOKEN?.trim()) return process.env.MERV_ASK_TOKEN.trim()
  const home = process.env.MERV_HOME?.trim() || join(homedir(), '.merv')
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
const token = askToken()

const bridgeEnv = { MERV_ALLOWED_ORIGINS: allowed, MERV_ASK_TOKEN: token }
if (writes) bridgeEnv.MERV_ALLOW_WRITES = '1'

console.log('\nM.E.R.V. starting for remote use.\n')
run('bridge', 'node', ['bridge/server.mjs'], '36', bridgeEnv)
run(
  'face',
  process.execPath,
  [
    'node_modules/vite/bin/vite.js',
    ...(dev ? [] : ['preview']),
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--strictPort',
  ],
  '35',
  // Lets Vite answer to a name outside .ts.net when --host gave one.
  { MERV_PUBLIC_HOSTS: [process.env.MERV_PUBLIC_HOSTS, name].filter(Boolean).join(',') },
)
if (serve) {
  run('tailnet', tailscale, ['serve', `http://127.0.0.1:${port}`], '33', {})
}

console.log(
  [
    '',
    `  Open on your phone:  \x1b[1m${origin}\x1b[0m`,
    `  Tap-to-talk link:     ${origin}/?listen`,
    '',
    '  "Hello Merv" with the screen off (README → iPhone: Hello Merv, screen off):',
    `    URL    ${origin}/bridge/ask`,
    `    Token  ${token}`,
    '',
    '  The phone must be signed in to the same Tailscale network.',
    '  To install it as an app: Safari → Share → Add to Home Screen,',
    '  or Chrome → ⋮ → Install app / Add to Home screen.',
    serve
      ? '  If the tailnet line above complains about HTTPS, turn on HTTPS certificates\n' +
        '  in the Tailscale admin console (DNS page). On Linux, `sudo tailscale set\n' +
        '  --operator=$USER` lets serve run without sudo.'
      : `  Point your HTTPS proxy at http://127.0.0.1:${port}.`,
    '',
  ].join('\n'),
)
