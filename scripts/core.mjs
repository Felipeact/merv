/**
 * MERV Core: MERV as an always-on server, the way the mini PC runs him.
 *
 * Everything else is a terminal onto this: the phone's Home Screen app, the
 * screen-off "Hello Merv" Shortcut, and (later) the desktop app and wearables.
 * One brain, one memory, reachable from anywhere on your Tailscale network.
 *
 * It is `npm run remote` made fit to run unattended under systemd
 * (core/install.sh writes the service):
 *
 *   - no build on every start: the interface is built at install and update
 *     (core/merv-core update), so a restart takes seconds;
 *   - `tailscale serve` is not run here: the installer sets it once with
 *     --bg, so Tailscale keeps serving across restarts of this process and of
 *     the machine;
 *   - if any part stops, everything stops and systemd starts it again
 *     (scripts/procs.mjs takes the rest down with it);
 *   - no colour codes in the log, which goes to the journal.
 *
 * Settings come from the environment (the installer's /etc/merv/core.env):
 *   MERV_ALLOW_WRITES=1   let MERV act (run your phone Shortcuts, shell, files)
 *   MERV_MODEL, MERV_EFFORT, MERV_SHORTCUTS   as for the bridge
 *   MERV_CORE_HOST        serve under this name instead of asking Tailscale
 *   MERV_CORE_MODE=vpn    reached over the Core's own WireGuard network and
 *                         Caddy (merv-core vpn) at https://10.77.0.1, not Tailscale
 *   MERV_CORE_PORT        the interface's local port (default 4173)
 */

import { cpSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { askToken, phoneAddresses, tailnetName } from '../desktop/phone.mjs'
import { run, vendorWasm } from './procs.mjs'

const port = Number(process.env.MERV_CORE_PORT) || 4173

const VPN_ADDRESS = '10.77.0.1'
let name = process.env.MERV_CORE_HOST?.trim().replace(/\.$/, '')
if (!name && process.env.MERV_CORE_MODE?.trim() === 'vpn') name = VPN_ADDRESS
if (!name) {
  const found = tailnetName()
  if (found.problem) {
    // Usually Tailscale still coming up at boot. systemd tries again shortly.
    console.error(['MERV Core is waiting for Tailscale:', ...found.problem].join('\n'))
    process.exit(75)
  }
  name = found.name
}
const origin = `https://${name}`

vendorWasm()
if (!existsSync('dist/index.html')) {
  console.log('The interface is not built yet; building it now.')
  const built = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: 'inherit' })
  if (built.status !== 0) process.exit(1)
}
// The face and voice models and the speech runtime are copied into public/ by
// vendorWasm, and a build made before that copy (as the installer's first one
// was) has none of them: face unlock, the voice check and local speech then
// fail to load. Put any that are missing into the built interface.
for (const dir of ['ort', 'human-models', 'mediapipe']) {
  if (existsSync(`public/${dir}`) && !existsSync(`dist/${dir}`)) {
    cpSync(`public/${dir}`, `dist/${dir}`, { recursive: true })
    console.log(`Added ${dir} to the built interface.`)
  }
}

const token = askToken()
const bridgeEnv = {
  MERV_ALLOWED_ORIGINS: [process.env.MERV_ALLOWED_ORIGINS, origin].filter(Boolean).join(','),
  MERV_ASK_TOKEN: token,
  // Says "Core" in /health, so desktop apps can find it, and lets desktop
  // terminals have the lock (bridge/server.mjs, fromPhone).
  MERV_CORE: '1',
}

console.log(`MERV Core starting as ${origin}`)
run('bridge', process.execPath, ['bridge/server.mjs'], null, bridgeEnv)
run(
  'face',
  process.execPath,
  ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  null,
  { MERV_PUBLIC_HOSTS: [process.env.MERV_PUBLIC_HOSTS, name].filter(Boolean).join(',') },
)

const a = phoneAddresses(name)
console.log(`MERV Core is up. App: ${a.origin} · Hello Merv URL: ${a.ask} · token: see \`merv-core info\``)
