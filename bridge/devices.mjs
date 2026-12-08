import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { sameMachine } from './tailnet.mjs'
import { describeInventory } from './network-tools.mjs'
import { TEXT, IMAGE } from './blocks.mjs'

/**
 * The computers MERV can open apps on.
 *
 * On MERV Core the brain runs on a box in a cupboard, and "open Chrome" means
 * Chrome on the PC you are sitting at. Every MERV desktop app that connects —
 * as a terminal for the Core, or to its own local bridge — says hello with its
 * name, and from then on the brain can ask it to open an app, open a page,
 * list what is installed or running, or close something. The asking goes down
 * that screen's own socket and the app does it (desktop/device.cjs); nothing
 * here runs anything itself.
 *
 * One list per bridge process, so any conversation reaches any computer: a
 * question from the phone or from AirPods can open Spotify on the PC.
 */

/** @typedef {{ id: string, name: string, platform: string, ask: (kind: string, args: object, ms?: number) => Promise<any>, terminal: boolean, term: any, lastActive: number }} Device */

export function makeDevices() {
  /** @type {Map<string, Device>} */
  const all = new Map()
  let seq = 0
  // Recency by counter, not clock: two things in the same millisecond still
  // have an order.
  let tick = 0

  return {
    /** A desktop app said hello on this socket. Returns its id, for `gone`. */
    add({ name, platform, ask, terminal = false, term = null }) {
      const id = `d${++seq}`
      all.set(id, {
        id,
        name: String(name ?? 'computer').slice(0, 80) || 'computer',
        platform: String(platform ?? '').slice(0, 20),
        ask,
        // The app's owner allowed a terminal here (off by default), and the
        // relay to it over this socket (bridge/server.mjs).
        terminal: terminal === true,
        term,
        lastActive: ++tick,
      })
      return id
    },
    gone(id) {
      all.delete(id)
    },
    /** Someone talked on this device: it becomes the default "here". */
    touch(id) {
      const d = all.get(id)
      if (d) d.lastActive = ++tick
    },
    list() {
      return [...all.values()].sort((a, b) => b.lastActive - a.lastActive)
    },
    /**
     * Which computer a request means: the one named, else the one the user is
     * talking on, else the one used most recently.
     */
    pick(wanted, hereId) {
      const list = this.list()
      if (!list.length) return null
      const w = String(wanted ?? '').trim().toLowerCase()
      if (w) {
        return (
          list.find((d) => d.name.toLowerCase() === w) ??
          list.find((d) => d.name.toLowerCase().includes(w)) ??
          list.find((d) => platformWords(d.platform).includes(w)) ??
          null
        )
      }
      return (hereId && all.get(hereId)) || list[0]
    },
  }
}

const platformWords = (p) =>
  p === 'win32' ? ['windows', 'pc', 'windows pc'] : p === 'darwin' ? ['mac', 'macbook', 'imac'] : p === 'linux' ? ['linux'] : []

/** A new picture this often, for at most this long. */
const LIVE_EVERY_MS = 1500
const LIVE_MAX_MS = 10 * 60_000

const PLATFORM_NAME = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' }

const ok = (text) => ({ content: [{ type: TEXT, text }] })
const refuse = (text) => ({ isError: true, content: [{ type: TEXT, text }] })

/**
 * The tools, for one conversation. `hereId` is the device this conversation's
 * screen is, if it is one, so "open Chrome" said at the PC opens it there.
 *
 * @param {any} devices
 * `show` puts a picture on the screen this conversation is on (a screenshot,
 * the camera), where there is one; `from` names that screen for the notice on
 * the computer being looked at.
 *
 * @param {ReturnType<typeof makeDevices>} devices
 * `tailnet` is an async function returning every device on the user's
 * Tailscale network (bridge/tailnet.mjs), or null when Tailscale can't be
 * read; list_computers uses it to show the whole network, not only the
 * computers MERV can act on.
 * With `desktop` (remote-desktop.mjs), a computer enrolled for remote
 * desktop (RDP or VNC) that has no MERV app still has screenshots and a live
 * view, through guacd on the Core.
 * @param {ReturnType<typeof makeDevices>} devices
 * @param {{ hereId?: () => string | null, allowWrites?: boolean, show?: (blade: object) => void, from?: string, tailnet?: () => Promise<import('./tailnet.mjs').NetDevice[] | null>, network?: any, desktop?: any, netAuth?: (from?: string) => Promise<any> }} [opts]
 */
export function devicesServer(devices, opts = {}) {
  const { hereId = () => null, allowWrites = false, show = null, from = '', tailnet = null, network = null, desktop = null, netAuth = async () => ({ ok: true, login: null }) } = opts
  const computer = z
    .union([z.string(), z.null()])
    .optional()
    .catch(undefined)
    .describe('Which computer, by name (see list_computers). Leave out for the one the user is at.')

  /**
   * The device is known, just not through a MERV app: say what does work for
   * it rather than only "not connected".
   */
  function elsewhere(wanted, op) {
    const r = network?.find?.(wanted)
    if (!r || r.mervApp) return ''
    const e = r.enrolled
    if (e && (e.rdp || e.vnc)) {
      return ` ${r.name} has no MERV app, but it is enrolled for remote desktop: screenshot_computer and live_view_computer work for it, ` +
        `and remote_desktop_input clicks and types in it${allowWrites ? '' : ' (with actions on)'}. ${op === 'camera' ? 'Its camera needs the MERV app.' : 'Apps and windows are reached through its screen.'}`
    }
    if (e?.ssh) {
      return ` ${r.name} is enrolled for remote management over SSH (a terminal: remote_terminal, get_device_metrics), ` +
        `but ${op === 'screenshot' || op === 'camera' ? 'pictures of its screen need' : 'this needs'} the MERV app on it, or remote desktop (enroll it with --rdp or --vnc).`
    }
    return ` ${r.name} is on the network, but MERV can't control it: it has no MERV app and is not enrolled.`
  }

  /** An enrolled computer reached by remote desktop instead of a MERV app, or null. */
  async function viaDesktop(wanted) {
    if (!desktop || !network || !wanted) return null
    try {
      await network.current()
    } catch {}
    const r = network.find(wanted)
    return r && !r.mervApp && (r.enrolled?.rdp || r.enrolled?.vnc) ? r : null
  }

  async function desktopScreenshot(r) {
    const a = await netAuth()
    if (!a.ok) return refuse(a.error)
    const s = await desktop.screenshot(r, { identity: from || 'MERV' })
    if (s.error) return refuse(s.error)
    const data = s.shot.data.toString('base64')
    show?.({ id: `device-screenshot-${Date.now()}`, title: `${r.name} · screen`, kind: 'image', url: `data:${s.shot.mimeType};base64,${data}`, size: 'wide', hold: 'sticky' })
    return {
      content: [
        {
          type: TEXT,
          text:
            `${r.name}'s screen, through its remote desktop (${s.desktop.protocol.toUpperCase()}, session ${s.desktop.session.id}). ` +
            `This picture is ${s.shot.width}×${s.shot.height}; remote_desktop_input takes positions in it.` +
            (s.desktop.warning ? ` Note: ${s.desktop.warning}` : '') +
            (show ? " It is on the user's screen now." : ''),
        },
        { type: IMAGE, data, mimeType: s.shot.mimeType },
      ],
    }
  }

  /** Run one op on the chosen computer and turn the answer into a tool result. */
  async function on(wanted, op, args) {
    const d = devices.pick(wanted, hereId())
    if (!d && op === 'screenshot') {
      const r = await viaDesktop(wanted)
      if (r) return desktopScreenshot(r)
    }
    if (!d) {
      return refuse(
        wanted
          ? `No connected computer called "${wanted}". ${names(devices)}${elsewhere(wanted, op)}`
          : 'No computer is connected to act on. The MERV desktop app has to be open on it, with "Let MERV open and close apps here" on in its tray menu.',
      )
    }
    try {
      const r = await d.ask('device-op', { op, args }, op === 'camera' ? 30_000 : 15_000)
      if (r?.error) return refuse(`${d.name}: ${r.error}`)
      const text = devices.list().length > 1 ? `${d.name}: ${r?.text ?? 'done'}` : (r?.text ?? 'Done.')
      if (typeof r?.data === 'string' && r.data) {
        const mimeType = /^image\/(jpeg|png|webp)$/.test(r.mimeType) ? r.mimeType : 'image/jpeg'
        // On the asker's screen too, not only in front of the model: "send me
        // a screenshot" means see it, not hear it described.
        show?.({
          id: `device-${op}-${Date.now()}`,
          title: `${d.name} · ${op === 'camera' ? 'camera' : 'screen'}`,
          kind: 'image',
          url: `data:${mimeType};base64,${r.data}`,
          size: 'wide',
          hold: 'sticky',
        })
        return {
          content: [
            { type: TEXT, text: show ? `${text} It is on the user's screen now.` : text },
            { type: IMAGE, data: r.data, mimeType },
          ],
        }
      }
      return ok(text)
    } catch (err) {
      return refuse(`${d.name} did not answer: ${String(err?.message ?? err)}`)
    }
  }

  /**
   * The live view: one per conversation. A screenshot every LIVE_EVERY_MS,
   * each replacing the last in the same window, for at most LIVE_MAX_MS. Not
   * video: a picture a second or two old, which is what this link can carry
   * reliably. The computer being watched says so for as long as it lasts
   * (its pointer reads "Live view for …" on every frame).
   */
  let live = null
  function stopLive(why = '') {
    if (!live) return
    if (live.desktop) {
      // The browser's view closes with its socket; the desktop session stays
      // until disconnect_remote_computer or the idle timeout.
      for (const v of [...(desktop.find(live.desktop)?.viewers ?? [])]) v.close(why || 'stopped')
      live = null
      return
    }
    clearTimeout(live.timer)
    const { blade, name } = live
    live = null
    if (why && show) show({ ...blade, title: `${name} · live view ended (${why})` })
  }

  /**
   * A real remote-desktop view, not refreshed screenshots: the user's browser
   * joins the Core's RDP/VNC connection (guacamole-common-js), watching, and
   * with actions on, driving it with their own mouse and keyboard.
   */
  async function startDesktopLive(r) {
    stopLive()
    const a = await netAuth()
    if (!a.ok) return refuse(a.error)
    const s = await desktop.start(r, { identity: from || 'MERV' })
    if (s.error) return refuse(s.error)
    if (desktop.viewerRoom && !desktop.viewerRoom(r)) return refuse(`${r.name}'s remote desktop already has as many people watching as the settings allow (limits.maxViewersPerDesktop).`)
    const control = allowWrites
    const ticket = desktop.ticket(r, { control, by: a.login ?? null })
    if (!ticket) return refuse(`The remote desktop of ${r.name} closed before the view could open.`)
    live = { desktop: r }
    show({
      id: `desktop-${r.id}`,
      title: `${r.name} · remote desktop (${s.desktop.protocol.toUpperCase()})`,
      kind: 'desktop',
      size: 'wide',
      hold: 'sticky',
      desktop: { ticket, control, protocol: s.desktop.protocol },
    })
    return ok(
      `${r.name}'s remote desktop (${s.desktop.protocol.toUpperCase()}) is open live on the user's screen. ` +
        (control ? 'They can use it with their own mouse and keyboard. ' : 'They can watch; controlling it needs actions on. ') +
        `It is an ordinary remote-desktop session, visible on ${r.name} itself, and it closes after ${network.config.limits.sessionIdleTimeoutMinutes} minutes idle or with disconnect_remote_computer.` +
        (s.desktop.warning ? ` Note: ${s.desktop.warning}` : ''),
    )
  }

  async function startLive(wanted, minutes) {
    if (!show) return refuse('A live view needs a screen to show it on: ask from the MERV app or the phone page.')
    const d = devices.pick(wanted, hereId())
    if (!d) {
      const r = await viaDesktop(wanted)
      if (r) return startDesktopLive(r)
    }
    if (!d) return refuse(wanted ? `No connected computer called "${wanted}". ${names(devices)}${elsewhere(wanted, 'screenshot')}` : 'No computer is connected.')
    stopLive()
    const until = Date.now() + Math.min(LIVE_MAX_MS, Math.max(1, Number(minutes) || 2) * 60_000)
    const blade = { id: `live-${d.id}`, title: `${d.name} · live`, kind: 'image', size: 'wide', hold: 'sticky', live: true }
    const me = { timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null), blade, name: d.name }
    live = me
    let misses = 0
    const frame = async () => {
      if (live !== me) return
      if (Date.now() > until) return stopLive('time is up')
      try {
        const r = await d.ask('device-op', { op: 'screenshot', args: { from, live: true } }, 10_000)
        if (live !== me) return
        if (r?.error) return stopLive(r.error)
        if (r?.data) {
          misses = 0
          const mimeType = /^image\/(jpeg|png|webp)$/.test(r.mimeType) ? r.mimeType : 'image/jpeg'
          show({ ...blade, url: `data:${mimeType};base64,${r.data}` })
        }
      } catch {
        // The computer went away (closed, asleep, offline): give up after a few.
        if (++misses >= 3) return stopLive('the computer stopped answering')
      }
      if (live === me) me.timer = setTimeout(frame, LIVE_EVERY_MS)
    }
    await frame()
    if (live !== me) return refuse(`The live view of ${d.name} could not start.`)
    const mins = Math.round((until - Date.now()) / 60_000)
    return ok(
      `Live view of ${d.name} is open on the user's screen, refreshing every couple of seconds for ` +
        `${mins} minute${mins === 1 ? '' : 's'}. ${d.name} shows that it is being viewed. Stop it with stop_live_view.`,
    )
  }

  const tools = [
    tool(
      'list_computers',
      'The computers and devices on the user\'s network ("list my PCs", "what devices are connected", ' +
        '"which computers are online"). Shows every device on their Tailscale network — PCs, phones, the ' +
        'Core — and marks which ones MERV can actually control (the ones running the MERV desktop app). ' +
        'A device with no MERV app is listed but can only be controlled once MERV is installed and open on it.',
      {},
      async () => {
        // The whole inventory (LAN, VPN, Tailscale, enrolled computers) when
        // the bridge has one (bridge/remote-inventory.mjs).
        if (network) {
          try {
            return ok(describeInventory(await network.current(), { hereAppId: hereId() }))
          } catch {
            // Fall through to the Tailscale-only view.
          }
        }
        const list = devices.list()
        const here = hereId()

        let net = null
        try {
          net = tailnet ? await tailnet() : null
        } catch {
          net = null
        }

        // No network view: fall back to the MERV apps we can see.
        if (!net || !net.length) {
          if (!list.length)
            return ok('No devices found. For MERV to control a computer, the MERV desktop app has to be open on it.')
          return ok(
            'Devices MERV can control (MERV app open):\n' +
              list
                .map(
                  (d) =>
                    `  • ${d.name} (${PLATFORM_NAME[d.platform] ?? d.platform})${d.id === here ? ' — the one the user is at' : ''}`,
                )
                .join('\n'),
          )
        }

        // Match each MERV app to its network device so we don't list it twice.
        const matched = new Set()
        const controllable = []
        const others = []
        for (const n of net) {
          const app = list.find((d) => sameMachine(n, d.name))
          const whereHere = app && app.id === here ? ' — the one the user is at' : ''
          const offline = n.online ? '' : ' — offline'
          if (app) {
            matched.add(app.id)
            controllable.push(`  • ${n.name} (${n.os || 'device'}) — MERV ready${whereHere}${offline}`)
          } else {
            others.push(`  • ${n.name} (${n.os || 'device'}) — no MERV app${offline}`)
          }
        }
        // A MERV app whose machine Tailscale didn't report (e.g. local bridge).
        for (const d of list) {
          if (matched.has(d.id)) continue
          const whereHere = d.id === here ? ' — the one the user is at' : ''
          controllable.push(`  • ${d.name} (${PLATFORM_NAME[d.platform] ?? d.platform}) — MERV ready${whereHere}`)
        }

        const parts = []
        parts.push(
          controllable.length
            ? `MERV can control these (MERV app open):\n${controllable.join('\n')}`
            : 'MERV can control none of them yet — no computer on the network has the MERV app open.',
        )
        if (others.length) {
          parts.push(
            `Also on the network, but MERV can't control them (no MERV app):\n${others.join('\n')}\n` +
              'To control one, install the MERV desktop app on it and open it.',
          )
        }
        return ok(parts.join('\n\n'))
      },
    ),
    tool(
      'open_app',
      'Open an app installed on the user\'s computer, by the name they say ("Chrome", "Spotify", "Word", ' +
        '"File Explorer"). Opens it the way the Start menu or Dock would. For a web page, use open_url instead.',
      { name: z.string().describe('The app, as the user said it.'), computer },
      async (args) => on(args.computer, 'open_app', { name: String(args.name ?? '') }),
    ),
    tool(
      'open_url',
      'Open a web page on the user\'s computer, in its default browser, or in Google Chrome when they ask ' +
        'for Chrome or Chrome is what they have been using. In Chrome it goes to the page in the tab already ' +
        'showing ("go to LinkedIn" after "open Chrome"); pass tab "new" only when they ask for a new tab. ' +
        'For "open Chrome" with no page, use open_app.',
      {
        url: z.string().describe('The address, e.g. https://youtube.com or youtube.com.'),
        browser: z.union([z.literal('default'), z.literal('chrome'), z.null()]).optional().catch(undefined),
        tab: z
          .union([z.literal('current'), z.literal('new'), z.null()])
          .optional()
          .catch(undefined)
          .describe('Chrome only: "current" (the default) reuses the tab showing; "new" opens another.'),
        computer,
      },
      async (args) =>
        on(args.computer, 'open_url', { url: String(args.url ?? ''), browser: args.browser ?? 'default', tab: args.tab ?? 'current' }),
    ),
    tool(
      'list_apps',
      'The apps installed on the user\'s computer, optionally only those matching a word. Use to find the right name before open_app when unsure.',
      { query: z.union([z.string(), z.null()]).optional().catch(undefined), computer },
      async (args) => on(args.computer, 'list_apps', { query: args.query ?? '' }),
    ),
    tool(
      'list_running_apps',
      'The apps open on the user\'s computer right now, with their window titles where there are any.',
      { computer },
      async (args) => on(args.computer, 'running_apps', {}),
    ),
  ]
  tools.push(
    tool(
      'screenshot_computer',
      'Take a screenshot of the user\'s computer and see it ("send me a screenshot of my PC", "what is on ' +
        'the screen at home"). It is shown on the screen the user is asking from, when there is one. The ' +
        'person at that computer is told a screenshot was taken.',
      { computer },
      async (args) => on(args.computer, 'screenshot', { from }),
    ),
    tool(
      'view_computer_camera',
      'Look through the camera of one of the user\'s computers ("show me the office", "who is at my desk") — ' +
        'one picture, or a few seconds watched as a grid. Shown on the screen the user is asking from. The ' +
        'camera light comes on and the computer says the camera is on: it is never secret.',
      {
        computer,
        seconds: z.union([z.number(), z.null()]).optional().catch(undefined).describe('Watch for this many seconds (2-10) instead of one picture.'),
      },
      async (args) => on(args.computer, 'camera', { from, seconds: args.seconds ?? 0 }),
    ),
    tool(
      'live_view_computer',
      'Watch one of the user\'s computers live ("show what PC X is doing", "let me watch the office PC"): a ' +
        'window on the user\'s screen whose picture of that computer\'s screen refreshes every couple of ' +
        'seconds, for a few minutes. Not video, a near-live picture. The watched computer shows that it is ' +
        'being viewed the whole time.',
      {
        computer,
        minutes: z.union([z.number(), z.null()]).optional().catch(undefined).describe('How long, 1-10 minutes (default 2).'),
      },
      async (args) => startLive(args.computer, args.minutes),
    ),
    tool(
      'stop_live_view',
      'Stop the live view of a computer.',
      {},
      async () => {
        if (!live) return ok('No live view is running.')
        stopLive('stopped')
        return ok('Live view stopped.')
      },
    ),
    tool(
      'music',
      'Control Spotify (or whatever is playing) on the user\'s computer: play/pause, next, previous, volume, ' +
        'what is playing now, or open something in the Spotify app. "Pause the music", "next song", "what\'s playing", ' +
        '"play some jazz on Spotify" (open with uri spotify:search:jazz, then play_pause if it does not start).',
      {
        action: z.enum(['play_pause', 'next', 'previous', 'volume_up', 'volume_down', 'mute', 'now_playing', 'open']),
        uri: z.string().optional().describe('For open: spotify:search:<words>, spotify:playlist:<id>, or an open.spotify.com link.'),
        computer,
      },
      async (args) => on(args.computer, 'media', { action: args.action, uri: args.uri }),
    ),
    tool(
      'lock_computer',
      'Lock one of the user\'s computers (the sign-in screen comes up).',
      { computer },
      async (args) => on(args.computer, 'power', { action: 'lock' }),
    ),
  )

  if (allowWrites) {
    tools.push(
      tool(
        'computer_power',
        'Shut down, restart or put to sleep one of the user\'s computers, or cancel a shutdown. On Windows ' +
          'shut down and restart wait a minute with a warning on screen. Say what you are about to do first.',
        {
          action: z.enum(['shutdown', 'restart', 'sleep', 'cancel']),
          computer,
        },
        async (args) => on(args.computer, 'power', { action: args.action }),
      ),
      tool(
        'close_app',
        'Close an app on the user\'s computer, politely, as its close button would (unsaved work still asks).',
        { name: z.string().describe('The app, as it appears in list_running_apps.'), computer },
        async (args) => on(args.computer, 'close_app', { name: String(args.name ?? '') }),
      ),
    )
  }

  const server = createSdkMcpServer({
    name: 'merv_devices',
    version: '1.0.0',
    instructions:
      'Opens apps and web pages on the user\'s own computers, wherever MERV itself runs, takes screenshots, ' +
      'looks through their cameras, locks them, and (with actions on) shuts them down or restarts them. ' +
      '"Open Chrome", "put YouTube on", "open Spotify on the PC" go here. Say briefly what you are opening.',
    alwaysLoad: true,
    tools,
  })
  // For the bridge, when the screen this conversation is on goes away.
  return Object.assign(server, { stopLive: () => stopLive() })
}

function names(devices) {
  const list = devices.list()
  return list.length ? `Connected: ${list.map((d) => d.name).join(', ')}.` : 'None are connected.'
}
