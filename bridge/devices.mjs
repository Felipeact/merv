import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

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

/** @typedef {{ id: string, name: string, platform: string, ask: (kind: string, args: object, ms?: number) => Promise<any>, lastActive: number }} Device */

export function makeDevices() {
  /** @type {Map<string, Device>} */
  const all = new Map()
  let seq = 0
  // Recency by counter, not clock: two things in the same millisecond still
  // have an order.
  let tick = 0

  return {
    /** A desktop app said hello on this socket. Returns its id, for `gone`. */
    add({ name, platform, ask }) {
      const id = `d${++seq}`
      all.set(id, {
        id,
        name: String(name ?? 'computer').slice(0, 80) || 'computer',
        platform: String(platform ?? '').slice(0, 20),
        ask,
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

const PLATFORM_NAME = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' }

const ok = (text) => ({ content: [{ type: 'text', text }] })
const refuse = (text) => ({ isError: true, content: [{ type: 'text', text }] })

/**
 * The tools, for one conversation. `hereId` is the device this conversation's
 * screen is, if it is one, so "open Chrome" said at the PC opens it there.
 *
 * @param {ReturnType<typeof makeDevices>} devices
 * `show` puts a picture on the screen this conversation is on (a screenshot,
 * the camera), where there is one; `from` names that screen for the notice on
 * the computer being looked at.
 *
 * @param {ReturnType<typeof makeDevices>} devices
 * @param {{ hereId?: () => string | null, allowWrites?: boolean, show?: (blade: object) => void, from?: string }} [opts]
 */
export function devicesServer(devices, { hereId = () => null, allowWrites = false, show = null, from = '' } = {}) {
  const computer = z
    .union([z.string(), z.null()])
    .optional()
    .catch(undefined)
    .describe('Which computer, by name (see list_computers). Leave out for the one the user is at.')

  /** Run one op on the chosen computer and turn the answer into a tool result. */
  async function on(wanted, op, args) {
    const d = devices.pick(wanted, hereId())
    if (!d) {
      return refuse(
        wanted
          ? `No connected computer called "${wanted}". ${names(devices)}`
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
            { type: 'text', text: show ? `${text} It is on the user's screen now.` : text },
            { type: 'image', data: r.data, mimeType },
          ],
        }
      }
      return ok(text)
    } catch (err) {
      return refuse(`${d.name} did not answer: ${String(err?.message ?? err)}`)
    }
  }

  const tools = [
    tool(
      'list_computers',
      'The computers MERV can open apps on right now: each MERV desktop app that is open and connected.',
      {},
      async () => {
        const list = devices.list()
        if (!list.length) return ok('None. The MERV desktop app has to be open on a computer for MERV to act on it.')
        const here = hereId()
        return ok(
          list
            .map((d) => `${d.name} (${PLATFORM_NAME[d.platform] ?? d.platform})${d.id === here ? ' — the one the user is at' : ''}`)
            .join('\n'),
        )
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

  return createSdkMcpServer({
    name: 'merv_devices',
    version: '1.0.0',
    instructions:
      'Opens apps and web pages on the user\'s own computers, wherever MERV itself runs, takes screenshots, ' +
      'looks through their cameras, locks them, and (with actions on) shuts them down or restarts them. ' +
      '"Open Chrome", "put YouTube on", "open Spotify on the PC" go here. Say briefly what you are opening.',
    alwaysLoad: true,
    tools,
  })
}

function names(devices) {
  const list = devices.list()
  return list.length ? `Connected: ${list.map((d) => d.name).join(', ')}.` : 'None are connected.'
}
