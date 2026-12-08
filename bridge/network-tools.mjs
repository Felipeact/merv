import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { ACCESS_LABEL } from './remote-inventory.mjs'
import { describeMetrics } from './remote-access.mjs'
import { TEXT, IMAGE } from './blocks.mjs'

/**
 * merv_network: the user's devices beyond the ones running MERV.
 *
 * Discovery and inspection are open; acting is not. Only an enrolled computer
 * can be connected to, and only with a service it already runs: SSH for a
 * terminal, RDP or VNC for its desktop (through guacd on the Core). Running
 * commands and clicking or typing on a remote desktop are actions, so
 * remote_terminal and remote_desktop_input exist only when MERV's actions are on.
 */

const ok = (text) => ({ content: [{ type: TEXT, text }] })
const refuse = (text) => ({ isError: true, content: [{ type: TEXT, text }] })

const OS_NAME = { windows: 'Windows', mac: 'Mac', linux: 'Linux', ios: 'iPhone/iPad', android: 'Android' }
const osOf = (r) => (r.platform ? `${OS_NAME[r.platform] ?? r.platform}${r.platformVerified ? '' : '?'}` : 'unknown OS')
const services = (r) => (r.protocols.length ? r.protocols.map((p) => p.toUpperCase()).join(', ') : 'none found')
const when = (iso) => {
  if (!iso) return 'never'
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000)
  if (s < 90) return 'just now'
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 172800) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

/** One line per device, for lists. */
export function deviceLine(r) {
  const where = [...r.networks].join('+') || r.sources.join('+')
  const addr = r.addresses.find((a) => !a.includes(':')) ?? r.addresses[0]
  const bits = [`${r.name} (${osOf(r)}${addr && addr !== r.name ? `, ${addr}` : ''})`, r.status, ACCESS_LABEL[r.access]]
  if (r.protocols.length && r.access !== 'merv-app') bits.push(`services: ${services(r)}`)
  if (r.self) bits.push('this is MERV Core')
  return `  • ${bits.join(' — ')}${where ? ` [${where}]` : ''}`
}

/** The whole inventory, grouped by what MERV can do. */
export function describeInventory(snapshot, { hereAppId = null } = {}) {
  const recs = snapshot.records
  if (!recs.length) return 'No devices found. Check that the Core is on the network and Tailscale is running.'
  const group = (title, filter) => {
    const list = recs.filter(filter)
    if (!list.length) return null
    return `${title}:\n${list
      .map((r) => deviceLine(r) + (r.mervApp && r.mervApp.id === hereAppId ? ' — the one the user is at' : ''))
      .join('\n')}`
  }
  const parts = [
    group('MERV can control (MERV app open)', (r) => r.access === 'merv-app'),
    group('Managed remotely (enrolled, no MERV app needed)', (r) => r.access === 'verified' || r.access === 'enrolled'),
    group('Remote service found, but not enrolled (MERV may not use it)', (r) => r.access === 'service'),
    group('Seen on the network only', (r) => r.access === 'discovered'),
  ].filter(Boolean)
  if (snapshot.problems?.length) parts.push(`Notes: ${snapshot.problems.join(' ')}`)
  return parts.join('\n\n')
}

/** Everything known about one device, and what it would take to do more. */
export function describeDevice(r, sessions = []) {
  const lines = [
    `${r.name}`,
    `  Status: ${r.status} (last seen ${when(r.lastSeen)})`,
    `  OS: ${osOf(r)}${r.platformVerified ? '' : ' (an estimate until MERV signs in or its MERV app connects)'}`,
    `  Addresses: ${r.addresses.join(', ') || 'none known'}${r.hostname ? ` · ${r.hostname}` : ''}${r.mac ? ` · MAC ${r.mac}` : ''}`,
    `  Seen through: ${r.sources.join(', ')}${r.tailscale ? ` (Tailscale name ${r.tailscale.name})` : ''}`,
    `  Remote services: ${services(r)}`,
    `  Access: ${ACCESS_LABEL[r.access]}`,
  ]
  const c = r.capabilities
  const can = []
  if (c.apps) can.push('open and close apps, screenshots, camera, live view (MERV app)')
  if (c.terminal) can.push(`terminal over SSH${c.terminalVerified ? '' : ' (not yet verified)'}`)
  if (c.remoteDesktop && !c.apps) can.push(`screenshots, live view and mouse and keyboard over ${r.enrolled.rdp ? 'RDP' : 'VNC'} (remote desktop)`)
  if (c.metrics) can.push('CPU, memory, disk and uptime')
  lines.push(`  MERV can: ${can.length ? can.join('; ') : 'nothing yet'}`)
  if (r.enrolled) {
    const e = r.enrolled
    lines.push(
      `  Enrolled as ${e.name} → ${e.host}${e.ssh ? `, SSH ${e.ssh.user}@port ${e.ssh.port}` : ''}${e.rdp ? `, RDP port ${e.rdp.port}` : ''}${e.vnc ? `, VNC port ${e.vnc.port}` : ''}` +
        (e.enrolledAt ? ` (since ${e.enrolledAt.slice(0, 10)})` : ''),
    )
    if (e.rdp) lines.push(`  RDP as ${e.rdp.user ?? '(no user)'}${e.rdp.certificate ? ', certificate pinned' : ', NO certificate pinned (enroll again)'}`)
  } else if (!r.mervApp) {
    lines.push(
      r.protocols.length
        ? '  To manage it, the administrator enrolls it on the Core: merv-core enroll <name> <address> --platform … --ssh <user>.'
        : '  No remote-access service answered. To manage it, turn on its SSH server (or Remote Desktop) and enroll it on the Core.',
    )
  }
  const open = sessions.filter((s) => s.deviceId === r.id)
  if (open.length) lines.push(`  Open sessions: ${open.map((s) => `${s.protocol} ${s.id} since ${s.startedAt.slice(11, 16)}`).join(', ')}`)
  return lines.join('\n')
}

/**
 * @param {{ network: ReturnType<import('./remote-inventory.mjs').makeNetwork>,
 *   access: ReturnType<import('./remote-access.mjs').makeRemoteAccess>,
 *   desktop?: ReturnType<import('./remote-desktop.mjs').makeRemoteDesktop> | null,
 *   sessions: ReturnType<import('./device-security.mjs').makeSessions>,
 *   allowWrites?: boolean, hereAppId?: () => string | null, who?: string,
 *   authorize?: () => Promise<{ ok: boolean, error?: string }> }} deps
 */
export function networkServer({ network, access, desktop = null, sessions, allowWrites = false, hereAppId = () => null, who = 'MERV', authorize = async () => ({ ok: true }) }) {
  const computer = z.string().describe('The device, by name, host name or address (see list_computers).')

  async function pick(name) {
    await network.current()
    let r = network.find(name)
    if (!r) {
      // Maybe it just appeared.
      await network.refresh()
      r = network.find(name)
    }
    return r
  }
  const notFound = (name) =>
    refuse(`No device called "${name}" is known. list_computers shows them; discover_network_devices looks again.`)

  const tools = [
    tool(
      'discover_network_devices',
      'Look for devices on the user\'s networks now: the Core\'s LAN and VPN ranges, Tailscale, and the ' +
        'enrolled computers ("find every computer on my network", "find my Windows computers"). thorough ' +
        'probes every address in the authorized ranges (slower); otherwise only devices the network has ' +
        'seen recently. Finding a device never means MERV can control it.',
      { thorough: z.union([z.boolean(), z.null()]).optional().catch(undefined) },
      async (args) => {
        const snap = await network.refresh({ sweep: Boolean(args.thorough) })
        const head = `Looked at: ${snap.ranges.map((r) => r.cidr).join(', ') || 'no LAN ranges'}${
          network.config.discovery.tailscale ? ', Tailscale' : ''
        }${snap.skipped.length ? ` (skipped ${snap.skipped.join('; ')})` : ''}.`
        return ok(`${head}\n\n${describeInventory(snap, { hereAppId: hereAppId() })}`)
      },
    ),
    tool(
      'inspect_computer',
      'Everything known about one device: addresses, OS (estimated or verified), how it was found, which ' +
        'remote services it has, whether it is enrolled, and what MERV can and cannot do with it.',
      { computer },
      async (args) => {
        const r = await pick(args.computer)
        if (!r) return notFound(args.computer)
        return ok(describeDevice(r, sessions.open()))
      },
    ),
    tool(
      'check_device_status',
      'Check a device right now: whether its remote services answer and, for an enrolled computer, whether ' +
        'MERV can actually sign in. A device that ignores pings can still be on; this checks the services.',
      { computer },
      async (args) => {
        const r = await pick(args.computer)
        if (!r) return notFound(args.computer)
        const probes = await network.probe(r)
        const lines = [`${r.name}:`]
        for (const p of probes) {
          lines.push(`  ${p.address}: ${p.services.length ? `${p.services.map((s) => s.toUpperCase()).join(', ')} answering` : 'no remote service answered'}`)
        }
        if (!probes.length) lines.push('  No address known to check.')
        if (r.tailscale) lines.push(`  Tailscale says it is ${r.tailscale.online ? 'online' : 'offline'}.`)
        if (r.mervApp) lines.push('  Its MERV app is connected.')
        if (r.enrolled?.ssh) {
          const v = await access.verify(r)
          lines.push(v.error ? `  SSH sign-in: failed. ${v.error}` : '  SSH sign-in: works (key and host identity checked).')
        } else if (!r.enrolled && !r.mervApp) {
          lines.push('  Not enrolled, so MERV did not try to sign in.')
        }
        return ok(lines.join('\n'))
      },
    ),
    tool(
      'connect_remote_computer',
      'Open a remote session with an enrolled computer. protocol "ssh" opens a terminal session that later ' +
        'commands reuse (faster). "rdp" or "vnc" opens its remote desktop on the Core, signed in as the ' +
        'enrolled account (screenshot_computer and live_view_computer then show it, remote_desktop_input ' +
        'uses it). Leave protocol out for SSH if it has it, else its remote desktop. Closed by ' +
        'disconnect_remote_computer or after the idle timeout.',
      {
        computer,
        protocol: z.union([z.enum(['ssh', 'rdp', 'vnc']), z.null()]).optional().catch(undefined),
      },
      async (args) => {
        const r = await pick(args.computer)
        if (!r) return notFound(args.computer)
        const protocol = args.protocol ?? (r.enrolled?.ssh || !(r.enrolled?.rdp || r.enrolled?.vnc) ? 'ssh' : r.enrolled.rdp ? 'rdp' : 'vnc')
        if (protocol !== 'ssh') {
          if (!desktop) return refuse('Remote desktop is turned off on this MERV.')
          const d = await desktop.start(r, { protocol, identity: who })
          if (d.error) return refuse(d.error)
          return ok(
            `${d.reused ? 'Already connected to' : 'Connected to'} ${r.name}'s remote desktop over ${d.desktop.protocol.toUpperCase()} (session ${d.desktop.session.id}). ` +
              `screenshot_computer shows it; live_view_computer puts it live on the user's screen. It closes after ${network.config.limits.sessionIdleTimeoutMinutes} minutes idle.` +
              (d.desktop.warning ? ` Note: ${d.desktop.warning}` : ''),
          )
        }
        const c = await access.connect(r, { identity: who })
        if (c.error) return refuse(c.error)
        return ok(`${c.reused ? 'Already connected to' : 'Connected to'} ${r.name} over SSH (session ${c.session.id}). It closes after ${network.config.limits.sessionIdleTimeoutMinutes} minutes idle.`)
      },
    ),
    tool(
      'disconnect_remote_computer',
      'Close the remote sessions with a computer: its terminal session and its remote desktop.',
      { computer },
      async (args) => {
        const r = await pick(args.computer)
        if (!r) return notFound(args.computer)
        const closed = []
        if (sessions.find(r.id, 'ssh')) {
          const d = await access.disconnect(r)
          if (!d.error) closed.push('SSH')
        }
        if (desktop?.find(r)) {
          const p = desktop.find(r).protocol.toUpperCase()
          if (!desktop.stop(r).error) closed.push(`remote desktop (${p})`)
        }
        return closed.length ? ok(`Disconnected from ${r.name}: ${closed.join(' and ')}.`) : refuse(`There is no open session with ${r.name}.`)
      },
    ),
    tool(
      'get_device_metrics',
      'CPU, memory, disk and uptime of an enrolled computer, read over SSH ("how busy is the server", ' +
        '"how much disk is left on the office PC").',
      { computer },
      async (args) => {
        const r = await pick(args.computer)
        if (!r) return notFound(args.computer)
        const m = await access.metrics(r)
        if (m.error) return refuse(m.error)
        return ok(`${r.name}: ${describeMetrics(m.metrics)}.`)
      },
    ),
    tool(
      'get_remote_sessions',
      'The remote sessions open right now (and recently closed ones), with who opened them and since when.',
      {},
      async () => {
        const all = sessions.list()
        if (!all.length) return ok('No remote sessions.')
        return ok(
          all
            .map(
              (s) =>
                `${s.id}: ${s.device} over ${s.protocol.toUpperCase()} — ${s.status}, since ${s.startedAt.slice(11, 19)}, last activity ${s.lastActivity.slice(11, 19)}` +
                (s.endedAt ? `, ended ${s.endedAt.slice(11, 19)} (${s.endReason})` : '') +
                ` — ${s.identity}`,
            )
            .join('\n'),
        )
      },
    ),
  ]

  if (allowWrites) {
    tools.push(
      tool(
        'remote_terminal',
        'Run a command on an enrolled computer over SSH and get its output ("restart the print spooler on ' +
          'the office PC", "update the server"). Linux and macOS run it in their shell; Windows in cmd.exe ' +
          '(prefix powershell -Command "…" for PowerShell). Non-interactive: no prompts, no sudo password. ' +
          'Say what you are about to run first; for anything destructive, ask.',
        {
          computer,
          command: z.string().min(1).max(4000),
          timeout_seconds: z.union([z.number(), z.null()]).optional().catch(undefined),
        },
        async (args) => {
          const r = await pick(args.computer)
          if (!r) return notFound(args.computer)
          const t = Math.min(network.config.limits.commandTimeoutSeconds * 10, Math.max(5, Number(args.timeout_seconds) || network.config.limits.commandTimeoutSeconds))
          const x = await access.exec(r, String(args.command), { timeoutS: t })
          if (x.error) return refuse(x.error)
          const out = [
            `${r.name}: exit ${x.code}${x.timedOut ? ' (stopped: took longer than ' + t + ' s)' : ''}`,
            x.stdout.trim() ? `--- output${x.truncated ? ' (cut at 64 KB)' : ''} ---\n${x.stdout.trimEnd()}` : '(no output)',
            x.stderr.trim() ? `--- errors ---\n${x.stderr.trimEnd().slice(0, 4000)}` : '',
          ]
          return ok(out.filter(Boolean).join('\n'))
        },
      ),
    )
  }

  if (allowWrites && desktop) {
    const point = { x: z.number(), y: z.number() }
    tools.push(
      tool(
        'remote_desktop_input',
        'Use the mouse and keyboard on an enrolled computer\'s remote desktop (RDP/VNC, no MERV app on it): ' +
          'take a screenshot_computer of it first, then click, type and press keys at positions in THAT ' +
          'picture\'s pixels. Answers with a new screenshot. Actions run in order: click {x,y,button?,double?}, ' +
          'move {x,y}, drag {x,y,to_x,to_y}, scroll {direction up|down, amount?, x?, y?}, type {text}, ' +
          'key {keys: "ctrl+s", "alt+f4", "enter", "win+r"}, wait {ms}. The person at that computer sees ' +
          'everything happen. Say what you are about to do; for anything destructive, ask first. Never type ' +
          'passwords the user did not give you for this.',
        {
          computer,
          actions: z
            .array(
              z.union([
                z.object({ type: z.literal('click'), ...point, button: z.enum(['left', 'right', 'middle']).optional(), double: z.boolean().optional() }),
                z.object({ type: z.literal('move'), ...point }),
                z.object({ type: z.literal('drag'), ...point, to_x: z.number(), to_y: z.number() }),
                z.object({ type: z.literal('scroll'), direction: z.enum(['up', 'down']).optional(), amount: z.number().optional(), x: z.number().optional(), y: z.number().optional() }),
                z.object({ type: z.literal('type'), text: z.string().max(2000) }),
                z.object({ type: z.literal('key'), keys: z.string().max(60) }),
                z.object({ type: z.literal('wait'), ms: z.number() }),
              ]),
            )
            .min(1)
            .max(40),
        },
        async (args) => {
          const r = await pick(args.computer)
          if (!r) return notFound(args.computer)
          if (r.mervApp) {
            return refuse(`${r.name} has the MERV app open: use its own tools (apps, windows) rather than remote input.`)
          }
          if (!desktop.find(r)) {
            const s = await desktop.start(r, { identity: who })
            if (s.error) return refuse(s.error)
            return refuse(`Opened ${r.name}'s remote desktop. Take a screenshot_computer of it first, so positions are known.`)
          }
          const x = await desktop.input(r, args.actions, { identity: who })
          if (x.error) return refuse(x.error)
          return {
            content: [
              { type: TEXT, text: `Done on ${r.name}. Its screen now (${x.shot.width}×${x.shot.height}):` },
              { type: IMAGE, data: x.shot.data.toString('base64'), mimeType: x.shot.mimeType },
            ],
          }
        },
      ),
    )
  }

  return createSdkMcpServer({
    name: 'merv_network',
    version: '1.0.0',
    instructions:
      'The user\'s devices on their own networks (LAN, VPN, Tailscale): discovery, inspection, and remote ' +
      'management of enrolled computers through services they already run (SSH, RDP, VNC), with no MERV installed on them.',
    alwaysLoad: true,
    // Every tool asks first whether whoever is talking may manage computers
    // (network-auth.mjs): looking at the network included.
    tools: tools.map((t) => ({
      ...t,
      handler: async (args, extra) => {
        const a = await authorize()
        return a.ok ? t.handler(args, extra) : refuse(a.error)
      },
    })),
  })
}
