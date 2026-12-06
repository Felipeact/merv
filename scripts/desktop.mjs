/**
 * The desktop app, from the project folder.
 *
 *   npm run desktop         build the interface and open the app
 *   npm run desktop:build   build the interface and package an installer for
 *                           this computer (.dmg on a Mac, .exe on Windows,
 *                           .AppImage on Linux) into release/
 *
 * An installer is built for the platform it runs on: package the Mac app on a
 * Mac. The Claude agent ships as a separate binary per platform, and only the
 * one for this machine is installed in node_modules.
 */

import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { vendorWasm } from './procs.mjs'

const pack = process.argv.includes('--pack')

function step(what, args) {
  console.log(`\n${what}…\n`)
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (r.status !== 0) {
    console.error(`\n${what} failed.`)
    process.exit(r.status ?? 1)
  }
}

vendorWasm()
step('Building the interface', ['node_modules/vite/bin/vite.js', 'build'])

if (pack) {
  step('Packaging the desktop app', ['node_modules/electron-builder/cli.js', '--publish', 'never'])
  console.log('\nDone. The installer is in release/.\n')
} else {
  // Electron's own launcher script finds the binary for this platform.
  const r = spawnSync(process.execPath, ['node_modules/electron/cli.js', '.'], { stdio: 'inherit' })
  process.exit(r.status ?? 0)
}
