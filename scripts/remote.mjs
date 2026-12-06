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
import process from 'node:process'
import { askToken, phoneAddresses, tailnetName } from '../desktop/phone.mjs'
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

function fail(lines) {
  console.error('\n' + lines.join('\n') + '\n')
  process.exit(1)
}

let tailscale = null
let name = valueOf('--host')?.trim().replace(/\.$/, '')

if (!name) {
  const found = tailnetName()
  if (found.problem) fail([...found.problem, '', 'Then run `npm run remote` again.'])
  tailscale = found.bin
  name = found.name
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
    `    URL    ${phoneAddresses(name).ask}`,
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
