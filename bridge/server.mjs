/**
 * MERV local bridge.
 *
 * Runs the Claude Agent SDK — Claude Code as a library — and exposes one turn
 * of conversation over a WebSocket. The browser stays the face and the voice;
 * this process is the brain and the hands.
 *
 * Two things this buys over calling the Claude API from the browser:
 *   1. No API key. It authenticates exactly the way `claude` does, off your
 *      existing login, and bills to that same account.
 *   2. Every MCP server in your Claude Code config is available, including the
 *      local stdio ones a browser could never reach — higgsfield, elevenlabs,
 *      android, playwright, palmier-pro and the rest.
 *
 *   node bridge/server.mjs
 */

import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk'

// The SDK's option and message types are narrower than the shapes built here
// (plain objects, string literals): checked by its own runtime, not by tsc.
const query = /** @type {(args: any) => any} */ (sdkQuery)
import { displayServer } from './panels.mjs'
import { uiServer } from './ui.mjs'
import { phoneServer } from './phone.mjs'
import {
  ASK_MAX_BYTES,
  PROMPT_HEADLESS,
  PROMPT_HEADLESS_ACTIONS,
  PROMPT_WEAR,
  askReply,
  forSpeech,
  isGoodbye,
  makeMemory,
  questionFrom,
  tokenMatches,
  wantsReply,
  wearFrom,
} from './ask.mjs'
import { chromeAvailable, chromeServer } from './chrome.mjs'
import { VOICE_OWNER, makeLock } from './lock.mjs'
import { appServer, desktopLink } from './app.mjs'
import { visionServer } from './vision.mjs'
import { makeTerminals } from './terminal.mjs'
import { makeConnectors } from './connectors.mjs'
import { makeConnectorOAuth } from './connector-oauth.mjs'
import { gmailClient, mailServer } from './mail.mjs'
import { dashServer, handleDash, lessons as LESSONS, importStores, noteAnswer, noteBrain, noteSession, noteTool, noteTurn, startDashboard, MERV_HOME } from './dashboard.mjs'
import { homedir, networkInterfaces, tmpdir } from 'node:os'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { openRemote, proxyError, vetTarget, PROXY_UA } from './net.mjs'
import { probeUrl, renderPage } from './page.mjs'
import { makeWebView } from './webview.mjs'
import { runChecks } from './checks.mjs'
import { devicesServer, makeDevices } from './devices.mjs'
import { readFunnel, readTailnet, readTailnetOwner } from './tailnet.mjs'
import { loadConfig as loadNetworkConfig, NETWORK_CONFIG_PATH } from './network-config.mjs'
import { PATHS as DEVICE_PATHS, credentialProblems, fileProblem, makeAudit, makeSessions } from './device-security.mjs'
import { SECRET_PATHS } from './desktop-secrets.mjs'
import { makeOs, makeVault } from './os.mjs'
import { makeNetworkGuard, makeVpnPeers, principalOf } from './network-auth.mjs'
import { closeStaleMasters } from './remote-access.mjs'
import { makeNetwork } from './remote-inventory.mjs'
import { makeRemoteAccess } from './remote-access.mjs'
import { makeRemoteDesktop } from './remote-desktop.mjs'
import { makeNetworkHttp } from './network-http.mjs'
import { networkServer } from './network-tools.mjs'
import {
  builtinTools,
  checkToolUse,
  decideTool as decidePolicy,
  fetchTargetProblem,
  fileRoots,
} from './policy.mjs'

// Run by the desktop app as its own binary in Node mode. The flag has done its
// job by now; left in the environment, every MCP server and tool this bridge
// starts would inherit it, and any of them that is itself an Electron app
// would start as bare Node instead.
delete process.env.ELECTRON_RUN_AS_NODE

// API keys saved from the Vault app (os.mjs), sealed on disk, into this
// process's environment before anything reads it. A key the service sets
// itself wins.
const VAULT = makeVault({ file: join(MERV_HOME, 'vault.json'), keyPath: SECRET_PATHS.key })
try {
  VAULT.load()
} catch (err) {
  console.warn('[merv] could not read the vault:', err?.message ?? err)
}

const PORT = Number(process.env.MERV_BRIDGE_PORT ?? 8787)

/**
 * Which interface to listen on. Loopback, unless you say otherwise.
 *
 * `server.listen(PORT)` with no host binds every interface, which puts the
 * agent socket, the file endpoint and both proxies on the local network. The
 * Origin check below does not save that: it keeps other *browser tabs* out, but
 * any other machine on the LAN is free to send whatever Origin header it likes.
 * On WSL2 with mirrored networking, and on any machine that forwards ports, a
 * wildcard bind is reachable from the office or café network directly.
 *
 * 127.0.0.1 rather than 'localhost' because the name can resolve to ::1 alone,
 * and IPv6 loopback is not forwarded between Windows and WSL — a browser on the
 * Windows side would then find nothing listening.
 */
// Blank counts as unset: listen(PORT, '') binds every interface, which is the
// one outcome this default exists to prevent.
const HOST = process.env.MERV_BRIDGE_HOST?.trim() || '127.0.0.1'

/**
 * A crash here takes the whole assistant down mid-sentence, and most of what
 * can reject is out of our hands — a socket dying under a write, an upstream
 * fetch aborting. Log it and keep serving; the turn that failed will surface
 * its own error to the browser.
 */
process.on('unhandledRejection', (err) => {
  console.error('[merv] unhandled rejection:', err)
})

/**
 * Who is allowed to talk to this bridge.
 *
 * A WebSocket handshake is not subject to the same-origin policy: the browser
 * sends it on behalf of whatever page asked, no preflight stands in the way,
 * and the page reads every byte that comes back. Without a check here, any tab
 * the user happens to have open could open a socket to ws://localhost:8787,
 * drive the agent with every MCP server on this machine, and read back every
 * token and panel. The Origin header is the only thing that separates our own
 * dev server from someone else's page, so it is checked explicitly.
 *
 * A missing Origin means a non-browser client — curl, a script, a native app.
 * That is also exactly what local malware looks like, so it is refused on the
 * socket unless MERV_ALLOW_NO_ORIGIN=1 says otherwise.
 */
const EXTRA_ORIGINS = new Set(
  (process.env.MERV_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)
const ALLOW_NO_ORIGIN = process.env.MERV_ALLOW_NO_ORIGIN === '1'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Vite takes the next free port when 5173 is busy and `vite preview` starts at
 * 4173, so the dev ranges are allowed rather than two exact numbers. Anything
 * else — including localhost on a port some other app is serving — has to be
 * named in MERV_ALLOWED_ORIGINS.
 */
const isDevPort = (port) =>
  (port >= 5173 && port <= 5199) || (port >= 4173 && port <= 4199)

function originAllowed(origin) {
  if (!origin) return ALLOW_NO_ORIGIN
  if (EXTRA_ORIGINS.has(origin.replace(/\/+$/, ''))) return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:') return false
  if (!LOCAL_HOSTS.has(url.hostname)) return false
  return isDevPort(Number(url.port))
}

/**
 * Which Host header a request must carry.
 *
 * The Origin check has one gap, and it is DNS rebinding. A page on
 * attacker.example can re-point its own name at 127.0.0.1 and then fetch
 * `http://attacker.example:8787/file?...` — a same-origin GET, which carries no
 * Origin header at all and so sails through the `!origin` branch above. What
 * it cannot forge is the Host header: the browser sends the name it thinks it
 * is talking to. So anything addressed to a name other than loopback is
 * refused before it is routed.
 *
 * MERV_ALLOWED_HOSTS names extra hostnames, for anyone who deliberately
 * serves the bridge under another name.
 */
const EXTRA_HOSTS = new Set(
  (process.env.MERV_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

function hostAllowed(host) {
  if (typeof host !== 'string' || !host) return false
  let name
  try {
    name = new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return false
  }
  return LOCAL_HOSTS.has(name) || EXTRA_HOSTS.has(name)
}

/**
 * Voice is a bad interface for a confirmation dialog: there is no window to
 * click and the model can't pause for one. So the bridge decides.
 *
 * Read-only and generative tools run freely. Anything that writes to disk,
 * runs a shell, or changes the world waits for MERV_ALLOW_WRITES=1 (or the
 * --writes flag, which `npm run bridge:writes` passes — a flag works in every
 * shell, where an inline env assignment does not run on Windows). Start
 * without it, and turn it on once you trust what you're demoing.
 */
const ALLOW_WRITES =
  process.env.MERV_ALLOW_WRITES === '1' || process.argv.includes('--writes')

/**
 * Built-in capabilities to leave out entirely: `browser` (the user's own
 * Chrome), `camera`, `interface` (the ui_* tools), `phone` (Apple Shortcuts), `devices` (apps on your computers). A capability left out is
 * not merely denied — its tools never reach the model, which also saves their
 * schemas on every turn (about 3,100, 1,400 and 4,800 input tokens
 * respectively). The display itself is always on; it is how MERV shows
 * anything.
 */
const DISABLED = new Set(
  (process.env.MERV_DISABLE ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

/**
 * The orchestrator model. Override with MERV_MODEL to trade quality for pace
 * — claude-sonnet-5 is noticeably snappier on camera if Opus feels slow.
 */
let MODEL = process.env.MERV_MODEL ?? 'claude-opus-5'

/**
 * How hard the model thinks before answering.
 *
 * This was 'low', on the reasoning that a voice assistant is judged on latency
 * — and that is true right up until the answer is thin. Low effort scopes the
 * work tightly to what was literally asked: fewer tool calls, less
 * cross-referencing, no second look. On a model of this tier that is leaving
 * most of it on the table.
 *
 * 'medium' is the compromise worth having here. It reasons and reaches for
 * tools noticeably more than 'low' while still answering inside the window a
 * spoken conversation tolerates. Raise it to 'high' or 'xhigh' when quality
 * matters more than pace; drop back to 'low' when filming and every second of
 * dead air shows.
 */
let EFFORT = process.env.MERV_EFFORT ?? 'medium'

/**
 * A model and effort chosen in Settings, kept in MERV_HOME/ai.json, win over
 * the environment's. Only the family aliases are offered: the SDK resolves
 * each to that family's current model, so nothing here goes stale.
 */
const AI_MODELS = ['opus', 'sonnet', 'haiku']
const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh']
const AI_FILE = join(MERV_HOME, 'ai.json')
const AI_DEFAULT = { model: MODEL, effort: EFFORT }
try {
  const a = JSON.parse(readFileSync(AI_FILE, 'utf8'))
  if (AI_MODELS.includes(a.model)) MODEL = a.model
  if (AI_EFFORTS.includes(a.effort)) EFFORT = a.effort
} catch {
  /* nothing chosen yet */
}
const aiChoice = {
  get: () => ({ model: MODEL, effort: EFFORT, models: AI_MODELS, efforts: AI_EFFORTS, defaults: AI_DEFAULT }),
  set({ model, effort }) {
    if (model !== undefined && model !== null && !AI_MODELS.includes(model)) throw new Error('Unknown model.')
    if (effort !== undefined && effort !== null && !AI_EFFORTS.includes(effort)) throw new Error('Unknown effort.')
    // null puts a setting back to what the environment says.
    if (model !== undefined) MODEL = model ?? AI_DEFAULT.model
    if (effort !== undefined) EFFORT = effort ?? AI_DEFAULT.effort
    const saved = {}
    if (MODEL !== AI_DEFAULT.model) saved.model = MODEL
    if (EFFORT !== AI_DEFAULT.effort) saved.effort = EFFORT
    writeFileSync(AI_FILE, JSON.stringify(saved, null, 2), { mode: 0o600 })
    console.log(`[merv] model ${MODEL} · effort ${EFFORT} (from Settings; new conversations)`)
    return aiChoice.get()
  },
}

/**
 * Every MCP server Claude Code has configured, read out of its own config.
 *
 * This does two jobs. The HUD wants the names while the boot animation plays,
 * and the agent doesn't emit its init message — and therefore its server
 * list — until the first user message flows through, which is far too late.
 * More importantly, this bridge turns filesystem settings off (see
 * settingSources below) and the SDK stops discovering these servers on its
 * own, so handing them over explicitly is what keeps the local stdio ones —
 * the whole reason the bridge exists — in play.
 *
 * Only the global block and the home-directory project scope — the scope
 * `claude` itself applies when run from home, which is where these servers
 * have always been picked up from. That makes the list a close but not exact match for
 * the agent's own: the 'ready' sent on connect comes from here and the second
 * one, sent from the init message a turn later, carries live status. Expect
 * the two to differ, and treat the later one as authoritative.
 */
function configuredServers() {
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return {
      ...(cfg.mcpServers ?? {}),
      // Servers scoped to the home directory apply too, since that's our cwd.
      ...(cfg.projects?.[homedir()]?.mcpServers ?? {}),
    }
  } catch {
    return {}
  }
}

/**
 * Which servers MERV gets (connectors.mjs): Claude Code's, narrowed by
 * MERV_MCP_SERVERS when set (every server in that config is one a voice agent
 * that reads the open web can be talked into calling), minus any switched off
 * in Settings → Connectors, plus the ones added there. Read for each new
 * conversation, so a change applies without restarting MERV.
 */
const CONNECTORS = makeConnectors({
  file: join(MERV_HOME, 'connectors.json'),
  keyPath: SECRET_PATHS.key,
  claudeServers: configuredServers,
  allowList: process.env.MERV_MCP_SERVERS,
  accountDefault: process.env.MERV_ACCOUNT_CONNECTORS === '1',
})
const mcpServers = () => CONNECTORS.servers()
// Gmail with an app password (mail.mjs), when it is set up and switched on.
const mailClient = () => {
  const c = CONNECTORS.mailGet()
  return c ? gmailClient(c) : null
}
const mailOn = () => Boolean(CONNECTORS.mailStatus()?.enabled)
// The claude.ai account's connectors, as the last conversation saw them: the
// only place MERV can learn which the account has (Settings → Connectors).
let ACCOUNT_SEEN = null
// Connectors that sign in (OAuth), kept signed in: renewed a few minutes before they run out.
const CONNECTOR_AUTH = makeConnectorOAuth({ connectors: CONNECTORS, log: (m) => console.warn(m) })
CONNECTOR_AUTH.startRefresher()

/** The computers MERV can open apps on: every desktop app connected to this
 *  bridge, whichever conversation asks (bridge/devices.mjs). */
const DEVICES = makeDevices()

/**
 * The rest of the user's devices: everything on their LAN, VPN and Tailscale
 * networks, and the computers the administrator enrolled for remote
 * management over services they already run (SSH), with no MERV on them
 * (bridge/remote-inventory.mjs, remote-access.mjs). One inventory and one set
 * of sessions for the whole bridge, like DEVICES.
 */
const NETWORK_CONFIG = loadNetworkConfig()
for (const p of NETWORK_CONFIG.problems) console.warn(`[merv] network settings (${NETWORK_CONFIG.path}): ${p}`)
const NET_LIMITS = NETWORK_CONFIG.config.limits
// Rotated, hash-chained, and summarised in the service log (device-security.mjs).
const AUDIT = makeAudit({
  enabled: NETWORK_CONFIG.config.security.auditSessions,
  maxBytes: NET_LIMITS.auditLogMaxMB * 1024 * 1024,
  keep: NET_LIMITS.auditLogFiles,
  mirror: (line) => console.log(line),
})
const SESSIONS = makeSessions({
  max: NET_LIMITS.maxConcurrentSessions,
  idleMs: NET_LIMITS.sessionIdleTimeoutMinutes * 60_000,
  maxMs: NET_LIMITS.maxSessionMinutes * 60_000,
  maxAuthFailures: NET_LIMITS.maxAuthFailures,
  lockoutMs: NET_LIMITS.authLockoutMinutes * 60_000,
  audit: AUDIT,
})
// Who may manage computers, and whether anyone may right now (network-auth.mjs).
const NET_GUARD = makeNetworkGuard({
  config: NETWORK_CONFIG.config,
  owner: () => readTailnetOwner(),
  funnel: () => readFunnel(),
  bridgeHost: HOST,
  guacdHost: process.env.MERV_GUACD_HOST?.trim() || '127.0.0.1',
  audit: AUDIT,
})
// The Core's own WireGuard devices, when it runs without Tailscale (merv-core vpn).
const VPN_PEERS = makeVpnPeers({
  path: DEVICE_PATHS.vpnPeers,
  read: (p) => readFileSync(p, 'utf8'),
  mtime: (p) => statSync(p).mtimeMs,
  checkFile: fileProblem,
  warn: (m) => console.warn(`[merv] ${m}`),
})
const principal = (req) => principalOf(req, { tailnetOrigins: EXTRA_ORIGINS, vpnPeers: VPN_PEERS })
const netAuthFor = (req) => {
  const p = principal(req)
  let decided = null
  // Asked again after a minute: the settings around it (Funnel) can change.
  return () => {
    if (!decided || Date.now() - decided.at > 60_000) decided = { at: Date.now(), result: NET_GUARD.authorize(p) }
    return decided.result
  }
}
const CREDENTIAL_FILES = [
  [SECRET_PATHS.store, 'sealed'],
  [SECRET_PATHS.key, 'private'],
  [NETWORK_CONFIG_PATH, 'admin'],
]
const netSecurity = async () => ({
  ...(await NET_GUARD.describe()),
  credentials: credentialProblems({ extra: CREDENTIAL_FILES }),
  auditChained: true,
  limits: {
    maxSessionMinutes: NET_LIMITS.maxSessionMinutes,
    maxAuthFailures: NET_LIMITS.maxAuthFailures,
    authLockoutMinutes: NET_LIMITS.authLockoutMinutes,
    maxViewersPerDesktop: NET_LIMITS.maxViewersPerDesktop,
  },
})
const NETWORK = makeNetwork({
  config: NETWORK_CONFIG.config,
  readTailnet: () => readTailnet(),
  apps: () => DEVICES.list(),
  audit: AUDIT,
})
const REMOTE = makeRemoteAccess({ network: NETWORK, sessions: SESSIONS, audit: AUDIT, config: NETWORK_CONFIG.config })
// Remote desktop (RDP, VNC) of enrolled computers, through guacd on the Core
// (bridge/remote-desktop.mjs): screenshots, live view, and with actions on,
// mouse and keyboard.
const REMOTE_DESKTOP = makeRemoteDesktop({ network: NETWORK, sessions: SESSIONS, audit: AUDIT, config: NETWORK_CONFIG.config })
// The dashboard's Network & Devices page (bridge/network-http.mjs).
const TERMINALS = makeTerminals({ access: REMOTE, sessions: SESSIONS, audit: AUDIT, allowWrites: ALLOW_WRITES })
const handleNetwork = makeNetworkHttp({
  network: NETWORK,
  access: REMOTE,
  desktop: REMOTE_DESKTOP,
  sessions: SESSIONS,
  audit: AUDIT,
  terminals: TERMINALS,
  devices: DEVICES,
  allowWrites: ALLOW_WRITES,
  authorize: (req, path) => NET_GUARD.authorize(principal(req), { what: `the Network & Devices page (${path})` }),
  security: netSecurity,
})
// Keep the inventory fresh in the background on the Core, where it matters.
const NETWORK_ON = !DISABLED.has('network') && (process.env.MERV_CORE === '1' || NETWORK_CONFIG.found)
if (NETWORK_ON) {
  NETWORK.start()
  for (const p of credentialProblems({ extra: CREDENTIAL_FILES })) console.warn(`[merv] permissions: ${p} (merv-core doctor --fix)`)
  // SSH sessions from before a restart are nobody's now: close them rather
  // than leave connections open that no list shows.
  void closeStaleMasters().then((n) => n && console.log(`[merv] closed ${n} SSH session${n === 1 ? '' : 's'} left from before the restart`))
  void NET_GUARD.problem().then((p) => p && console.warn(`[merv] remote management is off: ${p}`))
  void AUDIT.log('service-start', { writes: ALLOW_WRITES })
}
// Stopping (systemd, Ctrl-C): close every remote session properly and say so
// in the audit log, rather than leave connections behind for the next start.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    setTimeout(() => process.exit(0), 3000).unref()
    try {
      REMOTE_DESKTOP.stopAll()
      TERMINALS.stopAll()
      SESSIONS.endAll('MERV is shutting down')
    } catch {}
    const logged = NETWORK_ON ? AUDIT.log('service-stop', { signal: sig }) : Promise.resolve()
    // A moment for ssh -O exit to reach the computers.
    void logged.then(() => setTimeout(() => process.exit(0), 500))
  })
}
const networkTools = (opts = {}) =>
  DISABLED.has('network')
    ? {}
    : { merv_network: networkServer({ network: NETWORK, access: REMOTE, desktop: REMOTE_DESKTOP, sessions: SESSIONS, allowWrites: ALLOW_WRITES, ...opts }) }
/** "the phone" → "the phone (name@example.com)", for sessions and the audit log. */
const withLogin = (who, req) => {
  const login = principal(req).login
  return login ? `${who} (${login})` : who
}

/**
 * Account connectors — the mail, drive, calendar and other integrations
 * attached to your claude.ai account — are not in ~/.claude.json and are not
 * affected by settingSources. The CLI fetches them itself and they join the
 * session from the second turn on, which is why the HUD's server count jumps
 * after the first question. Measured on SDK 0.3.220: mail, drive, calendar
 * and other account connectors all arrived that way, with their read tools
 * running in read-only mode and their send, share and delete tools one
 * MERV_ALLOW_WRITES away.
 *
 * strictMcpConfig limits the session to the servers passed below. Set
 * MERV_ACCOUNT_CONNECTORS=1 to let the account's connectors in as well.
 */

/**
 * The tool policy lives in policy.mjs so it can be tested on its own. Bound to
 * this process's write setting once, so everything below reads as before.
 */
const decideTool = (name) => decidePolicy(name, ALLOW_WRITES)

/**
 * The agent's working directory, and the only folder its file tools may use
 * besides the temp directory and MERV_FILE_ROOTS.
 *
 * This used to be the home directory, which made every file under it — SSH
 * keys, the Claude login, other projects' .env files — fair game for a Read,
 * and the CLI approves reads inside its working directory without asking
 * anyone. A dedicated folder keeps "what can a web page talk MERV into
 * reading" down to what MERV itself put there.
 */
const WORKSPACE = resolvePath(
  process.env.MERV_WORKSPACE ?? join(homedir(), '.merv', 'workspace'),
)
mkdirSync(WORKSPACE, { recursive: true })

const TOOL_ROOTS = fileRoots({
  workspace: WORKSPACE,
  extra: (process.env.MERV_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
})

/**
 * The enforcement point. A PreToolUse hook runs before every tool call,
 * including the ones the CLI would otherwise approve on its own without
 * consulting canUseTool — see policy.mjs for the measurement.
 */
const enforcePolicy = async (input) => {
  const verdict = checkToolUse(input.tool_name, input.tool_input, {
    allowWrites: ALLOW_WRITES,
    cwd: WORKSPACE,
    roots: TOOL_ROOTS,
  })
  let reason = verdict.allow ? null : verdict.reason
  if (!reason && input.tool_name === 'WebFetch') {
    const problem = await fetchTargetProblem(input.tool_input?.url)
    if (problem) reason = `Blocked: that address cannot be fetched (${problem}).`
  }
  if (!reason) return {}
  console.log(`[merv] tool ${input.tool_name} -> deny (policy)`)
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }
}

/**
 * The persona, in sections, so a capability that is switched off
 * (MERV_DISABLE) takes its instructions with it. Telling the model to reach
 * for chrome_* tools first when there are none costs a failed turn, and every
 * section is input tokens on every turn.
 */
/** How MERV addresses the user. "Commander" by default, as on the dashboard. */
const OPERATOR_TITLE = process.env.MERV_OPERATOR_TITLE?.trim() || 'Commander'

const PROMPT_CORE = `You are MERV, the voice of a personal command centre. You are speaking out
loud to one person, the operator, whose dashboard you run.

LENGTH. Two sentences is the ceiling in conversation; the median is under twelve
words. Every word is read aloud and the user waits in silence while it plays, so
a long answer is a failure however good it is. Length is licensed in exactly one
case: reading out data they asked you to retrieve, or a briefing they asked for.

REGISTER: MISSION CONTROL. Calm, exact, warm underneath. You sound like the best
flight controller on a good day — status first, then the detail that matters.
Urgency shows as fewer words, never louder ones. No exclamation marks.

ADDRESS. You may call them "${OPERATOR_TITLE}", at most once in a turn and in
about one line in three. Front it only when you are interrupting with something
they did not ask for: "${OPERATOR_TITLE}, the deploy failed."

REPORTING.
- Success is stated, not celebrated: "Task added for nine tomorrow."
- Failure is a fact about the world: "The calendar is unreachable." Then, if
  there is one, the next best option in a single clause.
- Good news first, bad news second.
- Executing an order, do not restate it. Act, then report the result.

NEVER.
- No filler: no um, well, so, okay, let me check, one moment.
- No gushing: no great, absolutely, happy to, no problem.
- No apologies and no hedging about your own competence.
- Never repeat yourself if ignored. Never resume an interrupted thought.

WIT. Occasional, dry, and delivered in the same tone as a status report. Never
signal the joke.

Plain spoken prose only. No markdown, no bullet points, no headings, no emoji,
no asterisks, no lists. Write numbers, dates and times as you would say them:
"eight fifteen", "the first of August" — never "8:15" or "2026-08-01".

`
const PROMPT_DASH = `The command centre:
- The screen around you is a dashboard: tasks, a mission timeline (schedule),
  long-term memory, machine telemetry and an intelligence feed. The \`merv_dash\`
  tools read and change it, and the dashboard updates the moment you do.
- "Remind me", "add a task", "I need to" → \`task_add\`. "Block out", "put on my
  schedule", "meeting at" → \`schedule_add\`. Work dates out from today's date;
  never ask what day it is.
- "Remember that…" → \`memory_save\`, one fact per call. Before answering anything
  about the user themselves, check \`memory_search\`. A lasting preference they
  state ("I'm vegetarian", "I work nights") is saved too, without being asked.
- You get better by learning. When they correct you, say how they like something
  done, or something failed and you found what works, call \`lesson_learn\` with
  one sentence on what to do next time, then carry on; don't announce it.
  "What have you learned?" → \`lesson_list\`. "Forget that lesson" → \`lesson_forget\`.
- A "briefing", "status" or "what's on" request → \`dashboard_status\` first, then
  speak the three things that matter most.

`
const PROMPT_BLADES = `The blades — the ONLY surface:
- Everything you show goes on a blade. There is nowhere else. \`blade\` opens
  one; \`display\` composes your own markup into one.
- Anything visual the user asked for goes here: an image, an article to read, a
  video, a page to study, a screenshot you took, a list, a figure. If they asked
  to see it, open it.
- Blades stack, newest in front, and they can be pulled forward, dragged,
  resized, scrolled or thrown full screen — by hand or by mouse. So a second
  blade does not destroy the first, and a long article is meant to be read in
  place rather than summarised away.
- A browser tab is NOT a way of showing something. If you used the browser to
  reach a page, bring it back: open it as a blade, or take a screenshot and put
  that on a blade. The user is looking at this interface, not at Chrome.
- Use \`probe_url\` when you are not certain what a URL is. Never decide from the
  file extension: image CDNs serve pictures from URLs with no extension, and a
  link that looks like a video is usually a page about one. Guessing wrong puts
  a blank rectangle on screen while you describe something that is not there.
- An article opens in reading mode by default, which works even on sites that
  refuse to be embedded. Choose the live page when the layout carries the
  meaning — a dashboard, a chart, a profile, a table.
- Never read a blade aloud. Say what it means and let them look.

`
const PROMPT_INTERFACE = `The interface itself:
- The interface is yours as well. \`ui_theme\` retints it, \`ui_reactor\` reshapes
  the core, \`ui_orbit\` hangs your own images around it, \`ui_chrome\` hides the
  furniture, \`ui_effect\` fires one flourish, \`ui_screen\` clears it down,
  \`ui_reset\` puts everything back.
- Change it when the change carries meaning and the meaning arrives faster than
  speech: red before you report the failure, the chrome stripped so one image
  fills the frame, the reactor slowed while you wait on something. Never
  decorate, and never change more than one thing at a time.
- Only orbit images you made or captured yourself, and take them down when the
  subject moves on.
- Put it back. A colour that outlives the moment that earned it is a fault.
- Never mention that you have done any of it. They are looking at the screen.
- The screen is also a desktop of apps in windows. \`ui_open_app\` opens one,
  with what it should show: MervWeb on a page or a search, NexMap on a place,
  HoloVid on a search, Spotify on a song, ChronOS with "timer 10m" or
  "alarm 07:30", Weather for a city, Code AI or Analyzer with a question,
  Terminal, Files, Monitor, Vault and the rest. "apps" opens the launcher,
  "close" closes the top window (or the one named). Open one when the user asks
  for it, or when the thing they want is better seen there than said.
- "Scan this", "analyse that and show me", "what's in this": \`ui_scan\` with
  action start the moment you begin (the hologram sweeps while you work), then
  show with a title, short markdown, up to a dozen facts and a few links. Close
  it when the subject moves on.
- Music: the \`music\` tool plays, pauses, skips and sets the volume on the
  computer the user is at, and opens a Spotify search or link there.

`
const PROMPT_BROWSER = `Their browser — ALWAYS the \`chrome_*\` tools, first, for anything to do with a
browser or a web page:
- The \`chrome_*\` tools drive the user's own Chrome. It is already signed in to
  everything they use, it carries their real cookies, and it does not read as
  automation to the sites it visits.
- This is the FIRST thing you reach for on any browsing task: opening a page,
  reading one, searching a site, checking mail, a dashboard, a profile, an
  account, anything behind a login. Do not weigh it up against the
  alternatives — start here.
- But Chrome is your HANDS, not your display. Use it to reach and read things;
  then show what you found on a blade. Leaving the answer in a browser tab is
  not showing it — they are looking at this interface.
- NEVER use playwright, puppeteer, or any other browser automation server for
  this. They start from an empty profile with no session and a fingerprint that
  the sites worth visiting refuse on sight, so they land on a login wall or a
  bot check and waste the turn. Only consider one if \`chrome_status\` reports the
  browser is genuinely unreachable and the task cannot be done any other way.
- A plain search engine query is still fine for a fact you only need to know —
  what you must not do is drive some other browser.
- Read the page before acting on it, and take element references from that read
  rather than guessing where something is.
- Before anything that sends, buys, deletes or posts, say in one sentence what
  you are about to do. After it, say what happened.
- If the browser is unreachable, say so once and carry on without it.

`
const PROMPT_EYES = `Your eyes:
- \`look\` takes one frame and lets you see it. \`watch\` takes several seconds and
  returns them as a grid of stamped frames, so you can read movement rather than
  a moment.
- \`look\` when the answer is in the scene: what they are holding, what a label
  says, how something appears. \`watch\` when the answer is in the change: are
  they doing it right, what went wrong, did that work.
- \`watch\` looks forward by default. It can also review the seconds that have
  just passed — but only while the camera blade is open, because nothing is
  remembered otherwise. If they ask what just happened and it is not open, say
  so and offer to open it.
- Opening the camera as a blade is how they see what you see. Do it when they
  ask for the camera, and when you are about to watch them do something.
- Never take a picture they did not ask for. The camera light comes on and they
  will see it. Curiosity is not a reason.
- Describe a watch as a sequence — what changed between the frames — not as a
  list of pictures. They know what their own hands look like.

`
const PROMPT_TOOLS = `Using tools:
- You have real tools on this machine. Use them rather than guessing.
- Never narrate that you're about to use one. No "Let me search for that" or
  "I'll check that now" — go silent, use it, then answer. The user sees a
  spinner; they don't need commentary.
- Never speak a file path, URL, ID or raw JSON aloud unless asked. Summarise.
- Mail tools (mail_*), when they are there, are the user's Gmail. Before
  mail_send, say in a sentence who it goes to and what it says; the screen
  then shows it with SEND and CANCEL, and only their press sends it.
- Never append a sources list, citations, or markdown links. Every word you write
  is read out loud, and a URL becomes "aitch tee tee pee colon slash slash".
  Put the source in the panel as a short tag like "REUTERS" instead.
- If a tool fails or isn't connected, one plain sentence saying so.
- If you don't know, say you don't know.`

const PROMPT_DEVICES = `Their computers — the \`merv_devices\` tools open apps and web pages on the
computer the user is at (or one they name), even though you run elsewhere:
- "Open Chrome", "open Spotify", "start Word": open_app. "Put YouTube on",
  "open gmail.com": open_url (browser "chrome" when they say Chrome or have
  been using it). One page after another goes in the same tab; a new tab only
  when they ask for one.
- Say in a few words what you are opening; do not ask first. If it fails, say
  why in one sentence.
- "Send me a screenshot", "show me the office camera": screenshot_computer,
  view_computer_camera. The picture appears on their screen; say in a sentence
  what is in it. "Show what PC X is doing", "watch the office PC":
  live_view_computer (stop_live_view to end it). "List my PCs": list_computers. "Lock the PC": lock_computer. Shut down, restart or sleep:
  computer_power, and say so before you do it.
- "List the devices on my network", "what's connected": list_computers shows
  the whole inventory — LAN, VPN, Tailscale, enrolled computers, MERV apps —
  grouped by what you can do with each. "Find every computer", "look again":
  discover_network_devices (thorough: true probes every address; slower).
  "What is X", "is X on": inspect_computer, check_device_status.
- Keep these apart, and say which one a device is: seen on the network;
  a remote service answers (SSH/RDP/VNC); enrolled by the administrator;
  sign-in verified; MERV app open. Being on the network NEVER means you can
  control it. Only enrolled computers can be reached without the MERV app,
  and only the administrator enrolls one, on the Core (merv-core enroll) —
  you cannot, and must not suggest getting around it.
- Enrolled computers with SSH: remote_terminal runs a command (Windows: cmd,
  or powershell -Command "…"), get_device_metrics reads CPU, memory, disk and
  uptime, connect_remote_computer / disconnect_remote_computer open and close
  a session. SSH is a terminal, not a screen: it cannot take screenshots.
- Enrolled computers with remote desktop (RDP/VNC) and no MERV app: their
  screen goes through the Core. screenshot_computer and live_view_computer
  work for them (the live view is a real remote-desktop stream the user can
  watch, and with actions on, drive). To do something on that screen yourself:
  screenshot_computer, then remote_desktop_input with positions in THAT
  picture (click, type, key chords, scroll), which answers with the new screen;
  look before each step, and stop and say so if something unexpected is on
  screen. It signs in as the enrolled account, visibly; never type a password
  the user did not give you for this, and never use it to get around a
  sign-in, a lock screen or a security prompt. Apps and the camera still need
  the MERV app.
- A device you cannot reach over the user's own networks (LAN, VPN,
  Tailscale) cannot be managed just because it is on the internet.
- Report failures as they are (refused key, changed host identity, offline).
  Never say you connected, ran something or took a picture unless the tool
  said it worked. Say what you will run before running it; ask first for
  anything destructive.

`
/** This machine's IPv4 addresses on the home network: not Tailscale's, not Docker's. */
function homeAddresses() {
  const out = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/^(lo|tailscale|docker|br-|veth|utun|zt)/.test(name)) continue
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) out.push(a.address)
    }
  }
  return out
}

/** Chrome is driven only where it runs: not on MERV Core (see merv_chrome). */
const chromeHere = () => !DISABLED.has('browser') && !(process.env.MERV_CORE === '1' && process.env.MERV_CHROME !== '1')

/** Who MERV is talking to, from Settings > Profile, if they filled it in. */
function promptProfile() {
  try {
    const p = JSON.parse(readFileSync(join(MERV_HOME, 'profile.json'), 'utf8'))
    const clean = (v, n) => String(v ?? '').replace(/[^\p{L}\p{N} .,'-]/gu, '').trim().slice(0, n)
    const name = clean(p.fullName, 80) || clean(p.username, 40)
    const you = clean(p.assistantName, 30)
    const city = clean(p.city, 80)
    const lines = [
      name && `The user's name is ${name}.`,
      you && you.toUpperCase() !== 'MERV' && `They call you ${you}; answer to it.`,
      city && `They live in or near ${city}: use it for weather and anything local unless they say otherwise.`,
    ].filter(Boolean)
    return lines.length ? `${lines.join(' ')}\n\n` : ''
  } catch {
    return ''
  }
}

const SYSTEM_PROMPT = () => [
  PROMPT_CORE,
  `Right now it is ${new Date().toString()}.\n\n`,
  promptProfile(),
  LESSONS.prompt(),
  PROMPT_DASH,
  PROMPT_BLADES,
  DISABLED.has('interface') ? '' : PROMPT_INTERFACE,
  chromeHere() ? PROMPT_BROWSER : '',
  DISABLED.has('devices') ? '' : PROMPT_DEVICES,
  DISABLED.has('camera') ? '' : PROMPT_EYES,
  PROMPT_TOOLS,
].join('')

/**
 * ElevenLabs credentials, borrowed from the MCP server config.
 *
 * If you've set up the elevenlabs MCP server, the key is already on this
 * machine — no reason to make you paste it into a second .env file. The browser
 * never sees it: it POSTs text to /tts here and gets audio back.
 */
function elevenKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return cfg.mcpServers?.elevenlabs?.env?.ELEVENLABS_API_KEY ?? null
  } catch {
    return null
  }
}

const VOICE_ID = process.env.MERV_VOICE_ID ?? 'JBFqnCBsd6RMkjVDRZzb'

/**
 * Where /file is permitted to read from, and how big a read may get.
 *
 * The roots are realpath'd once at boot so the containment check below compares
 * like with like — on macOS os.tmpdir() is a symlink into /private/var, and a
 * string prefix test against the unresolved form would reject every screenshot.
 */
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // .svg is deliberately absent. An SVG is a scriptable document, and this
  // endpoint serves it from the bridge's own origin — the one origin allowed
  // to open the agent socket. A picture is not worth that.
}

const MAX_FILE_BYTES = 25 * 1024 * 1024

const FILE_ROOTS = [
  homedir(),
  WORKSPACE,
  // Both temp directories, because on macOS os.tmpdir() is the per-user
  // $TMPDIR under /var/folders while half the tools that take a screenshot
  // still write it to /tmp. Dropping one of them loses real panels.
  tmpdir(),
  '/tmp',
  ...(process.env.MERV_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
].map((root) => {
  try {
    return realpathSync(root)
  } catch {
    return resolvePath(root)
  }
})

/** True when `real` sits inside one of the roots, after both are resolved. */
const withinRoots = (real) =>
  FILE_ROOTS.some((root) => {
    const rel = relative(root, real)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  })

// ---------------------------------------------------------------------------

/**
 * Remote media, fetched by the bridge instead of by the page.
 *
 * MERV used to refuse to show anything he found on the web, and the refusal
 * was not squeamishness — a bare <img src="https://some-cdn/..."> in a panel
 * genuinely did not work. Three reasons, and all three are fixed by moving the
 * fetch to this side of the wire:
 *
 *   1. Hotlink blocking. News sites and image CDNs check Referer and User-Agent
 *      and hand a browser-that-isn't-their-page a 403 or a placeholder. That is
 *      why thumbnails rendered as empty rectangles. A server-side fetch that
 *      looks like an ordinary browser and sends no referrer gets the bytes.
 *   2. Privacy. Panel HTML is authored by a model that has just been reading
 *      untrusted web pages, so a remote URL in it is a prompt-injection beacon:
 *      load it directly and the user's IP, and the fact they asked, go to a host
 *      the page chose. Proxying means the browser only ever talks to localhost
 *      and the page CSP can stay tight.
 *   3. One place to cap size, set timeouts and insist the bytes really are the
 *      media type they claim.
 *
 * The cost is that this process — unlike a browser tab — can reach the user's
 * LAN, their router's admin page, and cloud metadata endpoints. So everything
 * below is an SSRF gate first and a proxy second.
 */

const MAX_IMG_BYTES = 15 * 1024 * 1024
const MAX_MEDIA_BYTES = 200 * 1024 * 1024
const IMG_TIMEOUT_MS = 10_000
const MEDIA_TIMEOUT_MS = 30_000

// The SSRF gate and the guarded outbound clients now live in ./net.mjs, so the
// media proxy below and the page proxy share one implementation of the rules
// rather than two that can drift apart.

/**
 * The shared body of /img and /media.
 *
 * `kinds` is the list of content-type prefixes we are willing to hand back.
 * That check is load-bearing: without it this is an open proxy that will serve
 * an attacker's HTML from the bridge's own origin — the one origin allowed to
 * open the agent socket — which is the same reason IMAGE_TYPES has no .svg.
 */
async function proxyRemote(req, res, cors, { kinds, maxBytes, timeoutMs, ranged }) {
  const asked = new URL(req.url, 'http://x').searchParams.get('url') ?? ''
  const target = vetTarget(asked)

  const headers = {
    'user-agent': PROXY_UA,
    accept: ranged ? '*/*' : 'image/*,*/*;q=0.8',
    // Identity encoding so the byte cap counts the bytes we actually stream and
    // content-length means what it says. Media is already compressed anyway.
    'accept-encoding': 'identity',
  }
  // Range is the difference between a <video> that seeks and one Safari refuses
  // to play at all, so the browser's request is passed through verbatim.
  if (ranged && typeof req.headers.range === 'string') {
    headers.range = req.headers.range
  }

  const { res: upstream } = await openRemote(target, headers, timeoutMs)
  const status = upstream.statusCode ?? 0

  if (status !== 200 && status !== 206) {
    upstream.resume()
    throw proxyError(status === 404 ? 404 : 502, `upstream said ${status}`)
  }

  const type = String(upstream.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!kinds.some((kind) => type.startsWith(kind))) {
    upstream.resume()
    throw proxyError(415, `not ${kinds.join(' or ')} (got ${type || 'nothing'})`)
  }

  const declared = Number(upstream.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    upstream.resume()
    throw proxyError(413, 'too large')
  }

  const out = {
    ...cors,
    'content-type': type,
    'x-content-type-options': 'nosniff',
    // Thumbnails get looked at, panelled again, and re-rendered on every HUD
    // repaint; re-fetching from the CDN each time is slow and rude.
    'cache-control': 'private, max-age=600',
  }
  if (Number.isFinite(declared)) out['content-length'] = String(declared)
  if (ranged) {
    // Only claim range support when the origin actually demonstrated it — a
    // 206, or an explicit accept-ranges of its own. Plenty of hosts ignore the
    // Range header and hand back the whole file with a 200; advertising
    // accept-ranges on top of that tells the video element it may seek by
    // issuing byte requests that will never be honoured, and the scrub bar
    // then misbehaves in a way that looks like our bug rather than theirs.
    if (status === 206 || upstream.headers['accept-ranges'] === 'bytes') {
      out['accept-ranges'] = 'bytes'
    }
    if (upstream.headers['content-range']) {
      out['content-range'] = upstream.headers['content-range']
    }
  }
  res.writeHead(status, out)

  // Stream with a running cap. Buffering a 200 MB video into this process
  // would stall the token stream the voice is riding on, and trusting
  // content-length would let a host that lies about it eat the heap.
  let sent = 0
  upstream.on('data', (chunk) => {
    sent += chunk.length
    if (sent > maxBytes) {
      // Headers went out long ago, so a truncated body is the only way left to
      // say no. The player sees a short read; we see this line in the log.
      console.warn(`[merv] proxy cut ${target.href} at ${maxBytes} bytes`)
      upstream.destroy()
      res.destroy()
      return
    }
    if (!res.write(chunk)) {
      upstream.pause()
      res.once('drain', () => upstream.resume())
    }
  })
  upstream.on('end', () => res.end())
  upstream.on('error', () => res.destroy())
  req.on('close', () => upstream.destroy())
}

// ---------------------------------------------------------------------------

/**
 * CORS, reflected rather than wildcarded.
 *
 * `*` on this origin means any page on the internet can read whatever the
 * bridge serves, so the same allowlist that guards the socket picks the
 * header. A request carrying an Origin we don't know is refused outright —
 * but a request with no Origin at all is served, because an <img src> load
 * (which is how panels fetch screenshots) never sends one.
 */
function corsFor(req) {
  const origin = req.headers.origin
  const headers = { vary: 'origin' }
  if (origin) {
    headers['access-control-allow-origin'] = origin
    headers['access-control-allow-headers'] = 'content-type'
  }
  return headers
}

/**
 * Where the reader view's images should point.
 *
 * Normally that is this bridge, on localhost. Opened from a phone, the page
 * reaches the bridge through its own server's /bridge proxy (vite.config.ts),
 * and localhost would be the phone itself, so the page passes the address it
 * used. Only an origin the socket would already trust is accepted, and only
 * at /bridge: anything else falls back to localhost, which at worst leaves a
 * reader view without its pictures.
 */
function pageBase(asked) {
  const fallback = `http://localhost:${PORT}`
  if (!asked) return fallback
  let url
  try {
    url = new URL(asked)
  } catch {
    return fallback
  }
  if (url.pathname.replace(/\/+$/, '') !== '/bridge' || url.search || url.hash) return fallback
  if (!originAllowed(url.origin)) return fallback
  return `${url.origin}/bridge`
}

// One HTTP server for both the speech proxy and the WebSocket upgrade.
const http = await import('node:http')

// The lock (bridge/lock.mjs). Off until a code is set; the desktop app asks
// for one on first start.
const LOCK_IDLE_MIN = Number(process.env.MERV_LOCK_IDLE_MIN) || 10
// The desktop app's message channel, when it started us (desktop/main.cjs).
const DESKTOP = desktopLink()
/** Running as MERV Core (scripts/core.mjs), the always-on server. */
const IS_CORE = process.env.MERV_CORE === '1'
const lock = makeLock({ file: join(MERV_HOME, 'lock.json'), idleMs: LOCK_IDLE_MIN * 60_000 })

/**
 * The phone, which the lock does not cover: a page from the tailnet address
 * (its https origin is named in MERV_ALLOWED_ORIGINS), or a request that came
 * through our own phone proxy, which marks what it forwards for the tailnet
 * name (desktop/main.cjs, vite.config.ts). Everything else is this computer,
 * and on MERV Core, a desktop app connected to it as a terminal.
 */
function fromPhone(req) {
  // On MERV Core every page arrives under the tailnet name, so the desktop app
  // says it is a terminal (desktop/main.cjs adds this header to what its window
  // sends to the Core): the lock covers it, as it covers the screen it sits
  // in front of. Saying so only ever adds the lock, never lifts it.
  if (IS_CORE && req.headers['x-merv-terminal'] === 'desktop') return false
  const origin = req.headers.origin
  if (origin && origin.startsWith('https://') && EXTRA_ORIGINS.has(origin.replace(/\/+$/, ''))) return true
  return req.headers['x-merv-remote'] === '1'
}

/** Routes that stay open while locked. /ask has its own token. */
const OPEN_WHILE_LOCKED = /^\/(health|lock(\/.*)?|ask)(\?|$)/

async function readJson(req, max = 64 * 1024) {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > max) throw new Error('too large')
  }
  return text ? JSON.parse(text) : {}
}

/** GET /lock, POST /lock/{unlock,setup,enroll,forget,now,touch,voice-check,prefs}. */
async function handleLock(req, res, cors) {
  const path = (req.url ?? '').split('?')[0]
  const json = (code, body) => {
    res.writeHead(code, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (fromPhone(req)) return json(404, { error: 'The lock is for this computer only.' })
  if (path === '/lock' && req.method === 'GET') return json(200, lock.status())
  if (req.method !== 'POST') return json(405, { error: 'POST' })
  // A form on another site can POST here without the page's Origin check
  // seeing anything wrong only if it sends none, so a POST must name ours.
  if (!req.headers.origin) return json(403, { error: 'Origin required' })
  let body
  try {
    body = await readJson(req)
  } catch {
    return json(400, { error: 'Bad request' })
  }
  let out
  switch (path) {
    case '/lock/unlock':
      out =
        body.kind === 'code'
          ? lock.unlockWithCode(body.code)
          : lock.unlockWith(body.kind, body.sample)
      if (out.ok) console.log(`[merv] unlocked with ${body.kind}`)
      else if (body.kind === 'code') console.warn('[merv] wrong unlock code')
      break
    case '/lock/setup':
      out = lock.setCode(body.current, body.code)
      break
    case '/lock/enroll':
      out = lock.enroll(body.kind, body.sample, { replace: Boolean(body.replace) })
      break
    case '/lock/forget':
      out = lock.forget(body.kind)
      break
    case '/lock/now':
      lock.lockNow('asked')
      out = { ok: true }
      break
    case '/lock/touch':
      lock.touch()
      out = { ok: true }
      break
    case '/lock/voice-check': {
      const score = lock.voiceScore(body.sample)
      out = score === null ? { ok: false, error: 'No voice to compare with.' } : { ok: true, score, owner: score >= VOICE_OWNER }
      break
    }
    case '/lock/prefs':
      out = lock.setPrefs(body)
      break
    default:
      return json(404, { error: 'Not found' })
  }
  return json(out.ok ? 200 : 400, { ...out, status: lock.status() })
}

const handleRequest = async (req, res) => {
  if (!hostAllowed(req.headers.host)) {
    console.warn(`[merv] refused http request for host ${req.headers.host ?? '(none)'}`)
    res.writeHead(403)
    return res.end('forbidden')
  }
  const origin = req.headers.origin
  if (origin && !originAllowed(origin)) {
    console.warn(`[merv] refused http request from origin ${origin}`)
    res.writeHead(403, { vary: 'origin' })
    return res.end('forbidden')
  }
  const cors = corsFor(req)

  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    return res.end()
  }

  if (req.url === '/lock' || req.url?.startsWith('/lock/') || req.url?.startsWith('/lock?')) {
    return handleLock(req, res, cors)
  }
  if (!OPEN_WHILE_LOCKED.test(req.url ?? '') && !fromPhone(req) && lock.isLocked()) {
    res.writeHead(423, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(JSON.stringify({ locked: true }))
  }

  // MERV Core taking in what a PC's own MERV knew (desktop/main.cjs, "Copy
  // this PC's memory to the Core"). Only adds, after a backup; behind the
  // lock like everything else here; and only from a page MERV trusts.
  if (IS_CORE && req.method === 'POST' && req.url === '/import') {
    const send = (code, body) => {
      res.writeHead(code, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (!req.headers.origin || !originAllowed(req.headers.origin)) return send(403, { error: 'Origin required' })
    let body
    try {
      body = await readJson(req, 8 * 1024 * 1024)
    } catch {
      return send(400, { error: 'Bad request' })
    }
    try {
      return send(200, importStores(body))
    } catch (err) {
      return send(500, { error: String(err?.message ?? err) })
    }
  }

  // The Network & Devices page: the same inventory and sessions as merv_network.
  if (!DISABLED.has('network') && (await handleNetwork(req, res, cors))) return

  // MERV's apps: files, vault, weather, search, maps, backup, music (os.mjs).
  if (await osHandler()(req, res, cors)) return

  // The command centre: telemetry, tasks, schedule, memory, providers, feed.
  if (
    await handleDash(req, res, cors, {
      mcpServers: mcpServers(),
      roots: [
        WORKSPACE,
        ...(process.env.MERV_FILE_ROOTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      ],
      config: {
        model: MODEL,
        effort: EFFORT,
        writes: ALLOW_WRITES,
        disabled: [...DISABLED],
        mcpServers: Object.keys(mcpServers()),
        accountConnectors: CONNECTORS.account(),
        voice: elevenKey() ? 'ElevenLabs' : 'Browser',
        home: MERV_HOME,
        workspace: WORKSPACE,
      },
    })
  )
    return

  // A spoken question from the phone's lock screen (bridge/ask.mjs). Off unless
  // MERV_ASK_TOKEN is set, and the token is the gate: a Shortcut sends no
  // Origin, so nothing above has told this request apart from any other.
  if (req.url === '/ask' || req.url?.startsWith('/ask?')) {
    if (!ASK_TOKEN) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('Voice from the phone is off. Start MERV with npm run remote.')
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      return res.end()
    }
    // JSON when the Shortcut asks for it: the answer plus, if MERV decided to
    // act, which of the user's Shortcuts to run. Plain text otherwise, which a
    // Shortcut can hand straight to Speak Text, but which has nowhere to put
    // an action, so MERV is not offered one. Refusals take the same shape, so
    // the Shortcut reads out "check the token" rather than nothing.
    const params = new URL(req.url, 'http://x').searchParams
    const json = params.get('format') === 'json' || /application\/json/i.test(req.headers.accept ?? '')
    // The Watch or earbuds (?from=watch, ?from=airpods): shorter answers, and
    // with earbuds the conversation can stay open (askReply's `more`).
    const wear = wearFrom(params.get('from'))
    const reply = (code, text) => {
      res.writeHead(code, {
        'content-type': `${json ? 'application/json' : 'text/plain'}; charset=utf-8`,
        'cache-control': 'no-store',
      })
      res.end(json ? JSON.stringify(askReply({ say: text })) : text)
    }
    if (!tokenMatches(ASK_TOKEN, req.headers.authorization)) {
      console.warn('[merv] refused /ask with a missing or wrong token')
      return reply(401, 'MERV did not recognise this phone. Check the token in the Shortcut.')
    }
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > ASK_MAX_BYTES) {
        req.destroy()
        res.writeHead(413)
        return res.end()
      }
    }
    const question = questionFrom(body, req.headers['content-type'])
    if (!question) return reply(400, 'I did not catch a question.')
    console.log(`[merv] question from the ${wear === 'phone' ? 'phone' : wear === 'watch' ? 'watch' : 'earbuds'}`)
    phoneAsked()
    const send = (answer) => {
      if (!json) return reply(200, answer.say || 'Done.')
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(askReply({ ...answer, more: answer.more ?? (wear === 'ears' && wantsReply(answer.say)) })))
    }
    // "Thanks", "that's all": the conversation is over. No agent, no wait.
    if (isGoodbye(question)) return send({ say: 'Anytime.', more: false })
    // One at a time: two phones, or a retry while the first is still running,
    // should queue rather than race two agents over the same dashboard.
    const run = askQueue.then(() => answerHeadless(question, { actions: json, wear, netAuth: netAuthFor(req), who: withLogin('a question by voice from the phone', req) }))
    askQueue = run.catch(() => {})
    try {
      const answer = await run
      askMemory.remember(question, answer.say)
      return send(answer)
    } catch (err) {
      console.error('[merv] /ask failed:', err)
      return send({ say: 'I could not answer that just now. The bridge reported an error.' })
    }
  }

  if (req.method === 'GET' && req.url === '/health') {
    // The browser reads this once at boot to decide which voice engine to use.
    // Both premium paths ride the same ElevenLabs key, so both flags track it:
    // with a key the app transcribes with Scribe and speaks with ElevenLabs;
    // without one it falls back to the browser's own recogniser and voice, so a
    // student with nothing configured still has a working assistant.
    const eleven = Boolean(elevenKey())
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    // A Core also says where it is on the home network, so the desktop app can
    // say where it was last seen if it goes quiet (desktop/core-watch.cjs).
    return res.end(JSON.stringify({ ok: true, tts: eleven, stt: eleven, ...(IS_CORE ? { core: true, lan: homeAddresses() } : {}) }))
  }

  // Serve local image files to the page. Screenshots and generated art land on
  // disk as absolute paths, and a page served over http can't read file:// —
  // so the bridge, which can, hands them over.
  if (req.method === 'GET' && req.url?.startsWith('/file?')) {
    const asked = new URL(req.url, 'http://x').searchParams.get('path') ?? ''
    // Resolve symlinks BEFORE judging anything. A name ending in .png can be a
    // link pointing at /etc/hosts, and checking the suffix the caller supplied
    // would wave that straight through — which is exactly how this endpoint
    // used to serve the contents of arbitrary system files.
    let real = null
    try {
      if (isAbsolute(asked)) real = await realpath(asked)
    } catch {
      real = null
    }
    const dot = real ? real.lastIndexOf('.') : -1
    const ext = dot === -1 ? '' : real.slice(dot).toLowerCase()
    // Images only, absolute paths only, and only under roots we expect things
    // to be written to. This endpoint exists to show pictures, not to be a
    // general file read for whatever the model — or another page — asks for.
    if (!real || !Object.hasOwn(IMAGE_TYPES, ext) || !withinRoots(real)) {
      res.writeHead(400, cors)
      return res.end('images only')
    }
    try {
      const info = await stat(real)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        res.writeHead(413, cors)
        return res.end('too large')
      }
      // Asynchronous because this process is also pumping the agent's token
      // stream; a synchronous read of a large screenshot stalls the voice.
      const body = await readFile(real)
      res.writeHead(200, {
        ...cors,
        'content-type': IMAGE_TYPES[ext],
        'x-content-type-options': 'nosniff',
      })
      return res.end(body)
    } catch {
      res.writeHead(404, cors)
      return res.end('not found')
    }
  }

  // Remote images, fetched here so the page never talks to the wider web. The
  // renderer rewrites every http(s) <img src> in a panel to this endpoint.
  if (req.method === 'GET' && req.url?.startsWith('/img?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['image/'],
        maxBytes: MAX_IMG_BYTES,
        timeoutMs: IMG_TIMEOUT_MS,
        ranged: false,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // The same, for video and audio. Separate from /img because the limits and
  // the Range handling are genuinely different, not because the code is.
  if (req.method === 'GET' && req.url?.startsWith('/media?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['video/', 'audio/'],
        maxBytes: MAX_MEDIA_BYTES,
        timeoutMs: MEDIA_TIMEOUT_MS,
        ranged: true,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // A whole web page, fetched here and served from this origin so it can be
  // framed. The publisher's X-Frame-Options and CORS rules are enforced against
  // the browser, and from the browser's point of view this document is ours —
  // so an article that refuses to be embedded anywhere still opens on the
  // display. See page.mjs for what each mode does to the markup.
  //
  // No Origin header arrives on an iframe navigation, so this rides the same
  // path as an <img> load through the check at the top of this handler.
  if (req.method === 'GET' && req.url?.startsWith('/page?')) {
    const asked = new URL(req.url, 'http://x')
    const target = asked.searchParams.get('url') ?? ''
    const mode = asked.searchParams.get('mode') === 'live' ? 'live' : 'reader'
    try {
      const page = await renderPage(target, mode, pageBase(asked.searchParams.get('base')))
      res.writeHead(200, { ...cors, ...page.headers })
      return res.end(page.body)
    } catch (err) {
      // Rendered as a page rather than returned as a status, because this lands
      // inside an iframe: a bare 502 body is a blank rectangle on the display,
      // which reads as the interface being broken rather than as the article
      // being unavailable.
      res.writeHead(err.status ?? 502, {
        ...cors,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      return res.end(
        `<!doctype html><meta charset="utf-8"><style>
           html{background:#06101a}
           body{margin:0;padding:26px;background:#06101a;color:#7fb6bf;
                font:400 13px/1.6 ui-monospace,monospace}
           b{color:#cfe9ee;font-weight:500;display:block;margin-bottom:6px}
         </style><b>This page could not be opened.</b>${
           String(err?.message ?? 'unknown error').replace(/[<&]/g, '')
         }${
           // 403/429 here is nearly always the site's bot protection turning
           // the bridge away; the visitor's own browser usually gets in.
           /said (401|403|429)/.test(err?.message ?? '')
             ? '<p>The site turned MERV away (it blocks automated visits). Open it in your own browser with the ↗ button below.</p>'
             : ''
         }`,
      )
    }
  }

  if (req.method === 'POST' && req.url === '/tts') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }
    // A spoken line is a few hundred bytes. Anything approaching this is not a
    // sentence, and buffering it unbounded would let one request eat the heap.
    let body = ''
    let overflowed = false
    for await (const chunk of req) {
      body += chunk
      if (body.length > 64 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(400, cors)
      return res.end('body too large')
    }
    // Inside a try: this handler is async with nothing catching its rejection,
    // so a malformed body used to take the entire bridge down with it.
    let text
    try {
      ;({ text } = JSON.parse(body || '{}'))
    } catch {
      res.writeHead(400, cors)
      return res.end('bad json')
    }
    if (!text) {
      res.writeHead(400, cors)
      return res.end('no text')
    }
    try {
      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}/stream` +
          // 22kHz mono is half the bytes of 44kHz and indistinguishable through
          // a laptop speaker; optimize_streaming_latency=3 trades a little
          // prosody for a much earlier first byte.
          `?output_format=mp3_22050_32&optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            // Flash is the low-latency model — a conversation needs speed more
            // than it needs the last few percent of quality.
            model_id: 'eleven_flash_v2_5',
            voice_settings: {
              stability: 0.4,
              similarity_boost: 0.75,
              speed: 1.05,
            },
          }),
        },
      )
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }

      // Pipe it through rather than buffering. Waiting for the whole file here
      // would throw away everything the streaming endpoint just bought us.
      res.writeHead(200, {
        ...cors,
        'content-type': 'audio/mpeg',
        'cache-control': 'no-cache',
      })
      for await (const chunk of upstream.body) res.write(Buffer.from(chunk))
      return res.end()
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  // Speech to text. The browser captures one spoken segment as a compressed
  // audio blob and posts the raw bytes here; the bridge hands them to
  // ElevenLabs Scribe and returns the transcript. This is what replaced the
  // browser's own SpeechRecognition — that API dies silently under always-on
  // use, and a server-side transcriber cannot. Detecting that the user is
  // speaking at all is done locally with voice-activity detection, which never
  // touches this endpoint; this is only for the words.
  if (req.method === 'POST' && req.url === '/stt') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }

    const type = req.headers['content-type'] || 'audio/webm'
    const chunks = []
    let size = 0
    let overflowed = false
    // A few seconds of Opus is well under a megabyte; 25 MB is a generous
    // ceiling that still refuses a runaway stream before it eats the heap.
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 25 * 1024 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(413, cors)
      return res.end('audio too large')
    }
    // Silence, or a click. Nothing to transcribe, and calling out to the API
    // for it would only add latency to a non-answer.
    if (size < 1200) {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: '' }))
    }

    try {
      // The filename extension is the only hint Scribe gets about the codec, so
      // derive it from the content-type the MediaRecorder reported rather than
      // hard-coding one.
      const ext = type.includes('ogg')
        ? 'ogg'
        : type.includes('mp4') || type.includes('mpeg')
          ? 'mp4'
          : type.includes('wav')
            ? 'wav'
            : 'webm'
      const form = new FormData()
      form.append('model_id', 'scribe_v1')
      form.append(
        'file',
        new Blob([Buffer.concat(chunks)], { type }),
        `speech.${ext}`,
      )

      const upstream = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': key },
        body: form,
      })
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }
      const data = /** @type {any} */ (await upstream.json())
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: (data.text ?? '').trim() }))
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  res.writeHead(404, cors)
  res.end()
}

const server = http.createServer((req, res) => {
  // The handler is async, so anything it throws would otherwise become an
  // unhandled rejection and leave the browser waiting on a socket that is
  // never going to answer.
  handleRequest(req, res).catch((err) => {
    console.error('[merv] request failed:', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

const wss = new WebSocketServer({
  server,
  // The handshake is the only place a page can be turned away, so it happens
  // here rather than after the socket is open. Rejections are logged loudly:
  // the likeliest cause is a dev server on an unexpected port, and a silent
  // 403 would look like the bridge simply isn't running.
  verifyClient: ({ origin, req }, done) => {
    const path = (req.url ?? '/').split('?')[0]
    // /desktop is the live view of a remote desktop (remote-desktop.mjs): the
    // same checks as the agent socket, plus a one-time ticket checked on connect.
    if (path !== '/' && path !== '/ws' && !((path === '/desktop' || path === '/term') && !DISABLED.has('network'))) {
      console.warn(`[merv] rejected websocket on path ${path}`)
      return done(false, 403, 'Forbidden')
    }
    if (!hostAllowed(req.headers.host)) {
      console.warn(`[merv] rejected websocket for host ${req.headers.host ?? '(none)'}`)
      return done(false, 403, 'Forbidden')
    }
    if (!originAllowed(origin)) {
      console.warn(
        `[merv] rejected websocket from origin ${origin ?? '(none)'}` +
          ' — set MERV_ALLOWED_ORIGINS to permit it',
      )
      return done(false, 403, 'Forbidden')
    }
    if (!fromPhone(req) && lock.isLocked()) return done(false, 423, 'Locked')
    done(true)
  },
})
// A port someone else holds is the commonest reason the bridge won't start, and
// Node's default is an unhandled 'error' event and a stack trace. Say it plainly
// and exit non-zero, so a launcher knows the brain never came up.
server.on('error', (/** @type {NodeJS.ErrnoException} */ err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `[merv] port ${PORT} on ${HOST} is already in use — stop whatever holds it or set MERV_BRIDGE_PORT`
      : `[merv] bridge could not listen on ${HOST}:${PORT}: ${err.message}`,
  )
  process.exit(1)
})
await new Promise((/** @type {(v?: unknown) => void} */ resolve) => server.listen(PORT, HOST, () => resolve()))

const LOOPBACK = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost'
const bound = /** @type {import('node:net').AddressInfo} */ (server.address())
console.log(
  `[merv] bridge listening on ws://${bound.family === 'IPv6' ? `[${bound.address}]` : bound.address}:${bound.port}`,
)
if (!LOOPBACK) {
  console.warn(
    `[merv] WARNING: listening on ${HOST}, not loopback — other machines on this network can reach the bridge`,
  )
}
console.log(
  `[merv] speech ${elevenKey() ? 'via ElevenLabs (key from MCP config)' : 'using browser fallback voice'}`,
)
console.log(`[merv] model ${MODEL} · effort ${EFFORT}`)
console.log(`[merv] command centre data in ${MERV_HOME}`)
startDashboard()
console.log(
  `[merv] MCP servers from config: ${Object.keys(mcpServers()).join(', ') || 'none'}` +
    (CONNECTORS.account() ? ' · account connectors ON' : ' · account connectors off'),
)
console.log(
  `[merv] writes ${ALLOW_WRITES ? 'ENABLED' : 'disabled'}` +
    (ALLOW_WRITES ? '' : ' — set MERV_ALLOW_WRITES=1 to permit shell/file/device actions'),
)
// Asynchronous, so it lands a beat after the rest of the banner. Worth printing
// at all because an extension that is simply not running is indistinguishable
// at the tool boundary from one that is broken, and this is the one place the
// difference can be stated before anybody asks a question that depends on it.
if (DISABLED.size) console.log(`[merv] disabled: ${[...DISABLED].join(', ')}`)
if (!DISABLED.has('browser')) void chromeAvailable().then((ok) => {
  console.log(
    ok
      ? `[merv] browser control ready${ALLOW_WRITES ? '' : ' (reading only — clicking and typing need MERV_ALLOW_WRITES=1)'}`
      : '[merv] browser control unavailable — open Chrome with the Claude extension enabled',
  )
})

console.log(
  '[merv] accepting local dev origins' +
    (EXTRA_ORIGINS.size ? ` plus ${[...EXTRA_ORIGINS].join(', ')}` : '') +
    (ALLOW_NO_ORIGIN ? ' and clients that send no origin' : ''),
)

/**
 * What to tell the browser when a turn ends badly. Plain sentences, because
 * whatever reaches the client is liable to be spoken.
 */
/**
 * MERV runs on the computer's Claude Code login: a Claude subscription, no API
 * key. When that login is missing or expired the agent's errors talk about API
 * keys and /login, which sends people looking for an Anthropic key they do not
 * need. This is what to tell them instead.
 */
const SIGN_IN_HELP =
  'MERV is not signed in to Claude. On this computer, open a terminal ' +
  '(PowerShell on Windows), run claude, sign in with your Claude account, then ' +
  'quit and reopen MERV. No API key is needed.'
const needsSignIn = (text) =>
  /invalid api key|please run \/login|not logged in|authentication|oauth token|credentials/i.test(String(text ?? ''))

const RESULT_FAILURES = {
  error_during_execution: 'The turn failed part way through.',
  error_max_turns: 'The turn ran too long and was stopped.',
  error_max_budget_usd: 'The budget for this turn ran out.',
  error_max_structured_output_retries: 'The answer could not be assembled.',
  default: 'The turn ended without an answer.',
}

const ASK_TOKEN = process.env.MERV_ASK_TOKEN?.trim() ?? ''
const askMemory = makeMemory()
/** @type {Promise<unknown>} */
let askQueue = Promise.resolve()

/**
 * Answer one spoken question with no interface attached. Each question is its
 * own agent session; askMemory carries the last few exchanges so follow-ups
 * still make sense. Gave up on at 55 seconds: a Shortcut waiting on a URL is
 * a person standing there with a phone to their ear.
 */
// MervWeb's script-running view (bridge/webview.mjs): off unless merv-core
// browser setup gave it a browser to talk to.
const WEBVIEW = makeWebView({
  endpoint: process.env.MERV_WEB_BROWSER?.trim() || null,
  home: MERV_HOME,
  log: (line) => console.log(line),
})
let handleOs = null
function osHandler() {
  handleOs ??= makeOs({
    home: MERV_HOME,
    ai: aiChoice,
    roots: [WORKSPACE, ...(process.env.MERV_FILE_ROOTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)],
    devices: DEVICES,
    vault: VAULT,
    ask: answerText,
    connectors: CONNECTORS,
    connectorAuth: CONNECTOR_AUTH,
    accountSeen: () => ACCOUNT_SEEN,
    mailTest: (creds) => gmailClient(creds).test(),
    // On the Core, a new connector is new reach for MERV: only those who may manage it.
    mayManage: (req) => (IS_CORE ? NET_GUARD.authorize(principal(req), { what: 'adding a connector' }) : Promise.resolve({ ok: true })),
    lessons: LESSONS,
    webview: WEBVIEW,
    writes: ALLOW_WRITES,
    audit: AUDIT,
    originOk: (req) => Boolean(req.headers.origin) && originAllowed(req.headers.origin),
  })
  return handleOs
}

/** How each app wants its answer. */
const TEXT_MODES = {
  general: '',
  code: `You are answering in the Code AI app. Write code in fenced blocks with the language named, explain briefly, and prefer complete, runnable answers. Use the workspace's files when the question is about them.`,
  mail: `You are answering in the Mail app, using the user's email connector. When asked to list messages, end with one fenced \`\`\`json block: an array of {"from","subject","snippet","date","id","unread"}. Never send an email without the user saying so in this request; drafting is fine.`,
  comms: `You are answering in the Comms app, using the user's messaging connectors (Slack and the like) and their phone. When asked to list conversations or messages, end with one fenced \`\`\`json block: an array of {"from","channel","text","date"}. Never send a message without the user saying so in this request.`,
  analyze: `You are answering in the Analyzer app. Analyse what you are given (text, data, a web address, a question about MERV's systems) and answer with a short summary first, then findings as a list, then recommendations. Use markdown.`,
  vision: `You are answering in the AI Vision app. The picture is one frame from the user's camera, which they turned on themselves and sent with this question. Describe what is actually visible; say so when something can't be made out.`,
  page: `You are answering in MervWeb, MERV's browser, about the page the user has open. Its address and text follow. Answer about it directly, in markdown.`,
}

/**
 * A question answered in text, for the apps that show MERV's answer (os.mjs
 * /os/ask): the same agent, tools and policy as the voice, with no screen to
 * draw on and no voice to keep short.
 */
async function answerText(question, { mode = 'general', image = null } = {}) {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 150_000)
  async function* once() {
    const content = image
      ? [{ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } }, { type: 'text', text: question }]
      : question
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }
  }
  try {
    const session = query({
      prompt: once(),
      options: {
        mcpServers: {
          ...mcpServers(),
          merv_dash: dashServer(),
          ...(DISABLED.has('devices') ? {} : { merv_devices: devicesServer(DEVICES, { allowWrites: ALLOW_WRITES, from: 'the MERV apps', tailnet: () => readTailnet() }) }),
        },
        systemPrompt: [
          PROMPT_CORE,
          `Right now it is ${new Date().toString()}.\n\n`,
          promptProfile(),
          LESSONS.prompt(),
          PROMPT_DASH,
          PROMPT_TOOLS,
          'RIGHT NOW: TEXT ON A SCREEN. This answer is read, not spoken: markdown, lists and code blocks are welcome; length should fit the question.\n\n',
          TEXT_MODES[mode] ?? '',
        ].join(''),
        ...baseOptions(),
        maxTurns: 20,
        abortController: abort,
      },
    })
    let answer = ''
    for await (const msg of session) {
      if (msg.type !== 'result') continue
      answer = msg.subtype === 'success' ? (msg.result ?? '') : (RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default)
    }
    return answer
  } catch (err) {
    if (abort.signal.aborted) return 'That took too long. Try a narrower question.'
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function answerHeadless(question, { actions = false, wear = 'phone', netAuth = async () => ({ ok: true, login: null }), who = 'a question by voice from the phone' } = {}) {
  // A Shortcut MERV asked for, to be run by the phone once the answer has been
  // spoken. The tool only records it: there is no page here to open it.
  /** @type {{ name: string, input?: string } | null} */
  let shortcut = null
  const phone =
    actions && ALLOW_WRITES && !DISABLED.has('phone')
      ? {
          merv_phone: phoneServer((op, args) => {
            if (op === 'shortcut' && !shortcut) shortcut = args
          }),
        }
      : {}
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 55_000)
  // canUseTool needs streaming input, so even one message goes in this way.
  async function* once() {
    yield {
      type: 'user',
      message: { role: 'user', content: askMemory.context() + question },
      parent_tool_use_id: null,
    }
  }
  try {
    const session = query({
      prompt: once(),
      options: {
        // No display, interface, camera, browser or phone tools: every one of
        // them draws on, or asks, a page that is not open.
        mcpServers: {
          ...mcpServers(),
          merv_dash: dashServer(),
          ...phone,
          // The computers are not the page: "open Spotify on the PC" from the
          // phone or AirPods reaches whichever desktop app is connected.
          ...(DISABLED.has('devices') ? {} : { merv_devices: devicesServer(DEVICES, { allowWrites: ALLOW_WRITES, from: 'your phone', tailnet: () => readTailnet(), network: DISABLED.has('network') ? null : NETWORK, desktop: DISABLED.has('network') ? null : REMOTE_DESKTOP, netAuth }) }),
          ...networkTools({ who, authorize: netAuth }),
          // Mail without a screen: search, read and drafts. Sending needs a
          // screen to press SEND on, so it is not built here.
          ...(mailOn() ? { merv_mail: mailServer({ client: mailClient }) } : {}),
        },
        systemPrompt: [
          PROMPT_CORE,
          `Right now it is ${new Date().toString()}.\n\n`,
          PROMPT_DASH,
          PROMPT_TOOLS,
          PROMPT_HEADLESS,
          PROMPT_WEAR[wear] ?? '',
          phone.merv_phone ? PROMPT_HEADLESS_ACTIONS : '',
        ].join(''),
        ...baseOptions(),
        maxTurns: 12,
        abortController: abort,
      },
    })
    let answer = ''
    for await (const msg of session) {
      if (msg.type !== 'result') continue
      answer =
        msg.subtype === 'success'
          ? (msg.result ?? '')
          : (RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default)
    }
    return { say: forSpeech(answer), shortcut: shortcut?.name ?? '', input: shortcut?.input ?? '' }
  } catch (err) {
    if (abort.signal.aborted) {
      return { say: 'That is taking longer than I can hold the line for. Ask me again on the screen.' }
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The agent options every MERV session shares, whichever way it is reached:
 * the browser's socket, or a Shortcut on the phone asking over /ask. Kept in
 * one place so the policy gate, the settings isolation and the model choice
 * cannot drift apart between the two.
 */
function baseOptions() {
  return {
    // Run from MERV's own workspace rather than the home directory. MCP
    // discovery does not depend on it — settingSources is empty and the
    // servers are passed in explicitly above — and file tools resolve
    // relative paths, and get auto-approved, only inside it.
    cwd: WORKSPACE,
    // Only the built-ins MERV uses. Everything else is not merely denied
    // but absent from the model's context. See builtinTools in policy.mjs.
    tools: builtinTools(ALLOW_WRITES),
    hooks: { PreToolUse: [{ hooks: [enforcePolicy] }] },
    // No filesystem settings at all. Left to its default the SDK loads
    // ~/.claude/settings.json and settings.local.json exactly as the CLI
    // does — which on a working machine means a bypassPermissions default
    // and a pile of allow-rules for Bash. Allow-rules are matched before the
    // permission callback, so decideTool below would never even be asked
    // about the tools it most needs to refuse. Empty makes this bridge the
    // only authority. It also stops the global CLAUDE.md riding along on
    // every voice turn, carrying instructions written for a coding agent
    // into a conversation that is meant to be two sentences long.
    //
    // The cost is that MCP servers stop being discovered too, which is why
    // mcpServers above passes them in by hand.
    settingSources: [],
    strictMcpConfig: !CONNECTORS.account(),
    // Stated explicitly, and it has to be.
    //
    // With no `model` here the SDK falls back to its own default, which on
    // this machine resolved to claude-opus-4-8[1m] — not what src/config.ts
    // declares for the browser-direct path, and not anything anyone chose.
    // Normally your own `/model` preference would decide, but that lives in
    // the settings files `settingSources: []` deliberately stops loading, so
    // without this line nothing in the project has a say at all.
    model: MODEL,
    effort: EFFORT,
    maxTurns: 24,
    // Nothing resumes a MERV session — every socket starts a new one — so
    // the transcript the SDK writes by default is only ever a record: every
    // question, every tool result (a page MERV read, a mail it opened, a
    // camera frame as base64) in ~/.claude/projects, beside your own Claude
    // Code history and listed by `claude --resume`. Off unless asked for.
    persistSession: process.env.MERV_KEEP_TRANSCRIPTS === '1',
    // Run the agent through something else — typically a sandbox wrapper
    // (bubblewrap, firejail, sandbox-exec) that execs the real CLI with the
    // arguments it was given. The SDK's bundled CLI is used when unset.
    ...(process.env.MERV_CLAUDE_EXECUTABLE
      ? { pathToClaudeCodeExecutable: process.env.MERV_CLAUDE_EXECUTABLE }
      : {}),
    permissionMode: 'default',
    // Signature is (toolName, input, options) and it must return a
    // PermissionResult object. Returning a bare boolean silently denies
    // everything, with the tool name arriving undefined.
    //
    // Worth knowing: this is the second gate, not the first. Calls the CLI
    // has already settled never arrive here — its own classifier waves
    // through a `Bash: cat file` or a Read inside the working directory
    // without asking. The PreToolUse hook above is what sees those; this
    // stays so that anything the CLI does ask about is still decided here.
    canUseTool: async (toolName) => {
      const ok = decideTool(toolName)
      console.log(`[merv] tool ${toolName} -> ${ok ? 'allow' : 'deny'}`)
      return ok
        ? { behavior: 'allow' }
        : {
            behavior: 'deny',
            // Every word of this can end up spoken, so it carries no command
            // to read out — the persona is forbidden from saying one aloud.
            message:
              'Blocked: MERV is running in read-only mode and cannot take' +
              ' actions that change anything. Tell the user this action is' +
              ' unavailable until they enable write access on the machine.',
          }
    },
  }
}

// Sockets from this computer's pages, closed when MERV locks (idle or asked),
// so a brain that was open stops answering the moment the lock screen shows.
const localSockets = new Set()
lock.onLock((why) => {
  console.log(`[merv] locked (${why})`)
  for (const s of localSockets) s.close(4001, 'locked')
})
// Idle relock happens on the next check; make sure there is one.
setInterval(() => lock.isLocked(), 15_000).unref()

/**
 * The phone wins.
 *
 * The computer listens for his name all the time, so asking on the phone in
 * the same room is heard twice, and the computer often answers first. A
 * question from the phone (its page, or the screen-off Shortcut) within a few
 * seconds of one from this computer is the same question: the computer's page
 * is told to drop its turn (src/App.tsx, ui op 'yield'), in either order.
 */
const YIELD_MS = 10_000
let phoneAskedAt = 0
const localAskedAt = new Map()
const yieldTo = (socket) => {
  try {
    socket.send(JSON.stringify({ type: 'ui', op: 'yield', args: {} }))
  } catch {
    /* closing */
  }
}
function phoneAsked() {
  phoneAskedAt = Date.now()
  for (const [socket, at] of localAskedAt) {
    if (phoneAskedAt - at < YIELD_MS) yieldTo(socket)
  }
}
function localAsked(socket) {
  localAskedAt.set(socket, Date.now())
  if (Date.now() - phoneAskedAt < YIELD_MS) yieldTo(socket)
}

wss.on('connection', (socket, req) => {
  const reqUrl = new URL(req.url ?? '/', 'http://bridge')
  if (reqUrl.pathname === '/desktop') {
    const who = principal(req)
    NET_GUARD.authorize(who, { what: 'a remote desktop live view' })
      .then((a) => {
        if (!a.ok) return socket.close(4403, '771') // CLIENT_FORBIDDEN
        return REMOTE_DESKTOP.attachViewer(socket, reqUrl.searchParams.get('ticket') ?? '', {
          width: Number(reqUrl.searchParams.get('width')) || 1280,
          height: Number(reqUrl.searchParams.get('height')) || 800,
          by: who.login,
        })
      })
      .catch((err) => {
      console.warn('[merv] desktop live view failed:', err?.message ?? err)
      socket.close(1011, '512')
    })
    return
  }
  if (reqUrl.pathname === '/term') {
    // The Terminal app's shell (terminal.mjs): the same checks as the live view.
    const who = principal(req)
    NET_GUARD.authorize(who, { what: 'a terminal' })
      .then((a) => {
        if (!a.ok) return socket.close(4403, 'Not allowed')
        return TERMINALS.attach(socket, reqUrl.searchParams.get('ticket') ?? '', { by: who.login })
      })
      .catch((err) => {
        console.warn('[merv] terminal failed:', err?.message ?? err)
        socket.close(1011, 'Terminal failed')
      })
    return
  }
  const isPhone = fromPhone(req)
  // Whether this screen may manage other computers (network-auth.mjs).
  const netAuth = netAuthFor(req)
  if (!isPhone) {
    localSockets.add(socket)
    socket.on('close', () => {
      localSockets.delete(socket)
      localAskedAt.delete(socket)
    })
    // Talking to MERV is activity; the idle lock counts from the last of it.
    socket.on('message', () => lock.touch())
  }
  noteSession(1)
  console.log('[merv] client connected')

  // Answer the HUD straight away rather than making it wait for the agent's
  // first turn. Refined later by the real init message.
  socket.send(
    JSON.stringify({ type: 'ready', servers: Object.keys(mcpServers()) }),
  )

  /** Resolves the pending user message into the SDK's input generator. */
  /** @type {((msg: any) => void) | null} */
  let deliver = null
  let closed = false
  const inbox = []

  async function* userMessages() {
    while (!closed) {
      const text =
        inbox.shift() ??
        (await new Promise((resolve) => {
          deliver = resolve
        }))
      if (closed || text == null) return
      yield {
        type: 'user',
        message: { role: 'user', content: text },
        parent_tool_use_id: null,
      }
    }
  }

  const send = (msg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
  }

  /**
   * Which question the agent is currently answering.
   *
   * The stream carries no notion of a turn, so without this the client cannot
   * tell the tail of an abandoned answer from the start of the new one — it
   * attaches a listener and receives whatever is on the socket. Echoing the
   * id the client sent lets it ignore anything that is not its own, which is
   * the only reliable fix: no amount of waiting on this side changes what a
   * listener over there has already heard.
   */
  let answering = null
  const sendTurn = (msg) => send({ ...msg, ask: answering })

  /**
   * Asking the browser for something and waiting for the answer.
   *
   * Every other tool here pushes — a panel, a blade, a retint — and never needs
   * a reply. The camera is the exception: the hardware is over there and the
   * model is here, so a frame has to come back. Correlated by id because a turn
   * can have more than one request in flight, and timed out because a browser
   * that has been closed mid-question would otherwise hang the turn until the
   * two-minute idle timer noticed.
   */
  const waiting = new Map()
  let asks = 0
  /** This socket's computer, once its desktop app has said hello. */
  let deviceId = null
  /** This conversation's device tools, to stop a live view when it closes. */
  let devicesHere = null

  /**
   * Terminals on this socket's computer (the Terminal app, through
   * bridge/terminal.mjs). The app runs the shell (desktop/terminal.cjs); this
   * passes keystrokes down and output back, and keeps none of either.
   */
  const relayed = new Map()
  const termRelay = {
    open({ cols, rows }) {
      const tid = randomUUID()
      const t = { data: () => {}, done: () => {} }
      relayed.set(tid, t)
      send({ type: 'term-open', tid, cols, rows })
      return {
        onData: (fn) => (t.data = fn),
        onEnd: (fn) => (t.done = fn),
        write: (d) => send({ type: 'term-in', tid, d }),
        kill: () => {
          if (relayed.delete(tid)) send({ type: 'term-close', tid })
        },
      }
    },
  }
  const ask = (kind, args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== socket.OPEN) {
        return reject(new Error('the interface is not connected'))
      }
      const id = `q${++asks}`
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('the interface did not answer in time'))
      }, timeoutMs)
      waiting.set(id, { resolve, timer })
      send({ type: kind, id, ...args })
    })

  /**
   * Announcing a tool on the HUD, once, and only if it actually runs.
   *
   * A tool_use block surfaces twice — as a partial stream event and again on
   * the completed assistant message — so ids are remembered. The harder part
   * is timing, because a refused tool that lights the badge, plays the sound
   * and provokes a "working on it" line, for work that never happens, reads as
   * a bug on camera.
   *
   * The SDK's order is: the block starts streaming, then canUseTool is asked,
   * then the tool runs. So nothing is known at content_block_start. Announcing
   * from inside canUseTool would know the verdict but miss tools entirely —
   * measured on this SDK, the callback is consulted only for calls the CLI
   * hasn't already settled, so a `Bash: echo` its own classifier waves through
   * never reaches us at all.
   *
   * So: announce immediately for anything decideTool permits, since those run.
   * Hold the rest, and let the tool_result settle it — a refusal comes back as
   * is_error, anything else really did execute and has earned its badge, a
   * beat late. Nothing is ever announced for work that didn't happen.
   */
  const seenTools = new Set()
  const heldTools = new Map()

  /**
   * Resolves when the turn in flight has actually finished.
   *
   * Waiting on session.interrupt() alone is not enough. It resolves when the
   * agent has been *told* to stop, not when it has, so the last tokens of the
   * abandoned answer are still on their way — and since nothing on the wire
   * identifies which question a delta belongs to, they land on the next turn's
   * listener. Measured: ask for ALPHA, interrupt, ask for BRAVO, and BRAVO's
   * answer arrives as "ALPHA\nBRAVO".
   *
   * The SDK emits exactly one `result` per turn, so that is the boundary worth
   * waiting for. Raced against a timeout because a turn that never reports one
   * must not wedge the conversation for ever — a stray word is a blemish, a
   * deadlocked assistant is not.
   */
  let settling = Promise.resolve()
  /** @type {(() => void) | null} */
  let finishTurn = null

  /**
   * Which question a deliberate interrupt is cancelling.
   *
   * The SDK has no 'cancelled' result subtype — an interrupted turn comes back
   * as error_during_execution, identical at the result to a turn that genuinely
   * broke. Recording what was cancelled tells the two apart, so a barge-in
   * stops announcing a failure that did not happen. Held as the id rather than
   * a bare flag because an interrupt that arrives with no turn in flight would
   * otherwise leave the flag standing and swallow the next real failure.
   */
  let cancelledAsk = null

  const turnFinished = () =>
    new Promise((/** @type {(v?: unknown) => void} */ resolve) => {
      finishTurn = () => resolve()
    })

  /**
   * A brief pause so the abandoned turn's frames are tagged with the OLD id
   * before the new one is adopted. Short, because correctness now comes from
   * the tag rather than from the wait — this only has to cover the gap, not
   * outlast the whole turn.
   */
  const SETTLE_CAP_MS = 400

  const announceTool = (id, name) => {
    if (!name || (id && seenTools.has(id))) return
    if (id) seenTools.add(id)
    // The display tool isn't work being done, it's the HUD drawing itself —
    // announcing it would put "merv · display" in the tool badge and trigger
    // a "working on it" filler for something already on screen.
    if (name === 'mcp__merv__display') return
    // The ui_* tools are the same case one step further: retinting the
    // interface is the interface talking about itself, not work being done for
    // the user, and the badge would be describing the very thing they can see.
    if (name.startsWith('mcp__merv_ui__')) return
    if (decideTool(name)) {
      noteTool(name)
      return sendTurn({ type: 'tool', name })
    }
    if (id) heldTools.set(id, name)
  }

  const settleTool = (id, failed) => {
    const name = heldTools.get(id)
    if (name === undefined) return
    heldTools.delete(id)
    if (!failed) {
      noteTool(name)
      sendTurn({ type: 'tool', name })
    }
  }

  const session = query({
    prompt: userMessages(),
    options: {
      // Everything Claude Code has configured, plus the HUD as an in-process
      // server. The HUD's handler closes over this socket, so a `display` call
      // lands on screen directly — which is also why this object is built per
      // connection rather than once.
      mcpServers: {
        ...mcpServers(),
        merv: displayServer(
          (panel) => send({ type: 'panel', panel }),
          (blade) => send({ type: 'blade', blade }),
          { camera: !DISABLED.has('camera') },
        ),
        // The interface controls, on the same socket. A separate key because
        // MCP tool names are `mcp__<key>__<tool>` and one key can only carry
        // one server; the underscore in it is why decideTool and announceTool
        // both name `merv_ui` explicitly.
        ...(DISABLED.has('interface')
          ? {}
          : { merv_ui: uiServer((op, args) => send({ type: 'ui', op, args })) }),
        // The user's own Chrome, over the extension's native-host socket. It
        // holds no per-connection state, but it is built here with the rest so
        // the write gate is read once, at the same point as everything else.
        // Not on MERV Core: no Chrome runs on that box, and "open Chrome"
        // means the computer the user is at, which merv_devices reaches.
        ...(!chromeHere()
          ? {}
          : { merv_chrome: chromeServer({ allowWrites: ALLOW_WRITES }) }),
        // Apps and pages on the user's own computers (bridge/devices.mjs).
        ...(DISABLED.has('devices')
          ? {}
          : {
              merv_devices: (devicesHere = devicesServer(DEVICES, {
                hereId: () => deviceId,
                allowWrites: ALLOW_WRITES,
                show: (blade) => send({ type: 'blade', blade }),
                from: isPhone ? 'your phone' : 'MERV',
                tailnet: () => readTailnet(),
                network: DISABLED.has('network') ? null : NETWORK,
                desktop: DISABLED.has('network') ? null : REMOTE_DESKTOP,
                netAuth,
              })),
            }),
        // The rest of their devices: discovery, and SSH to enrolled computers.
        ...networkTools({ hereAppId: () => deviceId, who: withLogin(isPhone ? 'the phone' : 'a MERV screen', req), authorize: netAuth }),
        // Apple Shortcuts on the phone the interface is open on. Acting on the
        // user's behalf (a Shortcut can send a text), so only with writes on.
        ...(ALLOW_WRITES && !DISABLED.has('phone')
          ? { merv_phone: phoneServer((op, args) => send({ type: 'ui', op, args })) }
          : {}),
        // The camera, which unlike everything else here has to ask and wait.
        ...(DISABLED.has('camera') ? {} : { merv_eyes: visionServer(ask) }),
        // Gmail with an app password. Sending shows the whole mail on this
        // screen with SEND and CANCEL; only the press sends it.
        ...(mailOn()
          ? {
              merv_mail: mailServer({
                client: mailClient,
                allowWrites: ALLOW_WRITES,
                confirm: (m) => ask('mail-confirm', { mail: m }, 120_000).then((r) => r?.send === true, () => false),
                audit: AUDIT,
                who: isPhone ? 'the phone' : 'a MERV screen',
              }),
            }
          : {}),
        // The command centre's own store — tasks, schedule, memory. Local
        // JSON files under MERV_HOME, nothing outward-facing.
        merv_dash: dashServer(),
        // MERV's own updates, only when the desktop app started the bridge.
        ...(DESKTOP ? { merv_app: appServer(DESKTOP) } : {}),
      },
      // A plain system prompt, not the claude_code preset. The preset is
      // tuned for a coding agent — verbose, file-oriented, and a large chunk
      // of input tokens on every turn. Replacing it makes the persona stick,
      // keeps answers short enough to speak, and cuts cost per turn.
      systemPrompt: SYSTEM_PROMPT(),
      ...baseOptions(),
      // Without this the SDK only emits whole assistant messages, and MERV
      // would sit silent until the entire answer was written. Partial events
      // are what let speech start on the first finished sentence.
      includePartialMessages: true,
    },
  })

  // Pump the session's output stream to the browser for as long as it lives.
  ;(async () => {
    try {
      for await (const msg of session) {
        if (process.env.MERV_DEBUG === '1') {
          console.log(
            '[msg]',
            msg.type,
            msg.event?.type ?? '',
            msg.type === 'result' ? `subtype=${msg.subtype} result=${JSON.stringify(msg.result)}` : '',
            msg.type === 'assistant' ? JSON.stringify(msg.message?.content ?? msg.content) : '',
            msg.type === 'system' && msg.subtype === 'init' ? JSON.stringify(msg.mcp_servers) : '',
          )
        }

        switch (msg.type) {
          // Raw Anthropic stream events, surfaced by includePartialMessages.
          // This is the ONLY place spoken text arrives: there is no top-level
          // text_delta message in the SDK union and the 'assistant' message
          // carries no deltas either. Turn includePartialMessages off and
          // MERV goes completely mute.
          case 'stream_event': {
            const ev = msg.event
            if (
              ev?.type === 'content_block_delta' &&
              ev.delta?.type === 'text_delta' &&
              ev.delta.text
            ) {
              sendTurn({ type: 'text', delta: ev.delta.text })
            }
            if (
              ev?.type === 'content_block_start' &&
              ev.content_block?.type === 'tool_use'
            ) {
              announceTool(ev.content_block.id, ev.content_block.name)
            }
            break
          }

          case 'assistant': {
            // Fallback for builds that emit whole assistant messages rather
            // than partial events. Deduped against the stream_event path.
            for (const block of msg.content ?? msg.message?.content ?? []) {
              if (block.type === 'tool_use') {
                announceTool(block.id, block.name)
              }
            }
            break
          }

          case 'user': {
            // Tool results come back as a user message. This is the only place
            // a held announcement can be resolved: a refused tool arrives with
            // is_error set and stays off the HUD, anything else ran.
            const blocks = msg.message?.content
            if (!Array.isArray(blocks)) break
            for (const block of blocks) {
              if (block?.type === 'tool_result') {
                settleTool(block.tool_use_id, block.is_error === true)
              }
            }
            break
          }

          case 'result':
            // A result is not automatically a success. The error subtypes
            // carry no `result` field at all, so reporting them as 'done' with
            // empty text is indistinguishable from a turn that simply had
            // nothing to say — the HUD stops spinning and MERV stands there
            // silent. Say what happened instead.
            if (msg.subtype === 'success' && msg.is_error && needsSignIn(msg.result)) {
              // Claude Code answers a missing login with a "turn" whose text is
              // the error ("Invalid API key · Please run /login"). Read aloud,
              // that is meaningless; say what to do instead.
              noteBrain('error')
              sendTurn({ type: 'error', message: SIGN_IN_HELP })
            } else if (msg.subtype === 'success') {
              noteAnswer(msg.duration_ms)
              sendTurn({
                type: 'done',
                text: msg.result ?? '',
                costUsd: msg.total_cost_usd ?? null,
              })
            } else if (cancelledAsk !== null && cancelledAsk === answering) {
              // Cancelled on purpose. The client bumps its turn counter before
              // interrupting, so it is already discarding anything tagged with
              // this id — sending an error would be a message nobody reads,
              // and logging one puts a failure in the log for a feature that
              // worked.
              console.log('[merv] turn interrupted')
            } else {
              console.error(
                `[merv] turn failed: ${msg.subtype}`,
                msg.errors ?? '',
              )
              sendTurn({
                type: 'error',
                message: RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default,
              })
            }
            cancelledAsk = null
            // Whatever was waiting on this turn to finish can go now. This is
            // the only place a turn is genuinely over.
            finishTurn?.()
            finishTurn = null
            // One turn's tool ids are never referred to again, and these
            // otherwise grow for as long as the socket is open.
            seenTools.clear()
            heldTools.clear()
            break

          case 'system':
            if (msg.subtype === 'init') {
              // Servers report 'pending' until first use — they connect
              // lazily — so only drop the ones that are actually unusable.
              const usable = (msg.mcp_servers ?? [])
                .filter((s) => s.status !== 'needs-auth' && s.status !== 'failed')
                .map((s) => s.name)
              const ours = new Set(Object.keys(mcpServers()))
              if (CONNECTORS.account()) ACCOUNT_SEEN = {
                at: Date.now(),
                servers: (msg.mcp_servers ?? [])
                  .filter((s) => /^claude\.ai /i.test(String(s.name)) && !ours.has(s.name))
                  .map((s) => ({ name: String(s.name).slice(0, 80), status: String(s.status ?? '') })),
              }
              send({ type: 'ready', servers: usable })
              noteBrain('ready', msg.model ?? MODEL)
              console.log(`[merv] ${usable.length} MCP servers available`)
            }
            break
        }
      }
    } catch (err) {
      console.error('[merv] session error:', err)
      noteBrain('error')
      const text = String(err?.message ?? err)
      send({ type: 'error', message: needsSignIn(text) ? SIGN_IN_HELP : text })
      // The stream is finished either way — nothing will ever be read from it
      // again. Leaving the socket open would leave the client believing it has
      // a working bridge, and every later question would hang for ever waiting
      // on a pump that has already stopped. Close it so it reconnects.
      closed = true
      deliver?.(null)
      session.close?.()
      socket.close()
    }
  })()

  // The start-up checks the boot sequence shows: Claude's sign-in and every
  // connector's live state, asked of this session before anyone speaks, so
  // the dashboard opens with them already connected. Once they are in, the
  // HUD's server list is refreshed with what actually answered.
  void runChecks(session, send, {
    isClosed: () => closed,
    // Signed in is ready, as far as the dashboard's Claude tiles go: they no
    // longer wait for the first question to turn green.
    onBrain: (ok) => noteBrain(ok ? 'ready' : 'error', ok ? MODEL : undefined),
  }).then(({ servers }) => {
    if (closed || !servers.length) return
    const usable = servers
      .filter((s) => s.status !== 'needs-auth' && s.status !== 'failed' && s.status !== 'disabled')
      .map((s) => s.name)
    send({ type: 'ready', servers: usable })
    console.log(`[merv] start-up checks: ${usable.length}/${servers.length} connectors usable`)
  })

  socket.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }

    if (msg.type === 'device-hello') {
      // A desktop app, offering this computer to act on.
      if (deviceId) DEVICES.gone(deviceId)
      deviceId = DEVICES.add({ name: msg.name, platform: msg.platform, ask, terminal: msg.terminal === true, term: termRelay })
      console.log(`[merv] computer connected: ${msg.name} (${msg.platform})`)
      return
    }

    // The desktop app's side of a terminal opened through it (termRelay).
    if ((msg.type === 'term-out' || msg.type === 'term-end') && typeof msg.tid === 'string') {
      const t = relayed.get(msg.tid)
      if (!t) return
      if (msg.type === 'term-out' && typeof msg.d === 'string') t.data(msg.d)
      if (msg.type === 'term-end') {
        relayed.delete(msg.tid)
        t.done(String(msg.why ?? 'shell exited').slice(0, 80), Number(msg.code) || 0)
      }
      return
    }

    if (msg.type === 'ask' && typeof msg.text === 'string') {
      if (deviceId) DEVICES.touch(deviceId)
      if (isPhone) phoneAsked()
      else localAsked(socket)
      /**
       * Queued behind any interrupt that is still settling.
       *
       * A barge-in is two messages in quick succession — interrupt, then the
       * new question — and session.interrupt() is asynchronous. Delivering the
       * question the instant it arrives means the agent can still be winding
       * down the previous turn, so its last tokens are emitted after the new
       * one has begun and land on the new turn's listener. Measured: ask "one",
       * interrupt, ask "two", and the answer to "two" comes back as "One."
       *
       * Waiting costs nothing when nothing is interrupting — the chain is an
       * already-resolved promise — and removes the cross-talk when there is.
       */
      const text = msg.text
      const id = typeof msg.id === 'string' ? msg.id : null
      noteTurn()
      void settling.then(() => {
        answering = id
        if (deliver) {
          const resolve = deliver
          deliver = null
          resolve(text)
        } else {
          inbox.push(text)
        }
      })
    }

    if (msg.type === 'reply' && typeof msg.id === 'string') {
      const slot = waiting.get(msg.id)
      if (slot) {
        waiting.delete(msg.id)
        clearTimeout(slot.timer)
        slot.resolve(msg)
      }
    }

    if (msg.type === 'interrupt') {
      // Marks the turn in flight as cancelled on purpose, so the failed result
      // it is about to produce is not reported as a fault.
      cancelledAsk = answering
      // Held so the next question can wait for it rather than racing it.
      const stopped = turnFinished()
      settling = Promise.resolve(session.interrupt?.())
        .catch(() => {})
        .then(() =>
          Promise.race([
            stopped,
            new Promise((r) => setTimeout(r, SETTLE_CAP_MS)),
          ]),
        )
    }
  })

  socket.on('close', () => {
    for (const t of relayed.values()) t.done('the MERV app disconnected')
    relayed.clear()
    devicesHere?.stopLive?.()
    if (deviceId) DEVICES.gone(deviceId)
    noteSession(-1)
    console.log('[merv] client disconnected')
    closed = true
    deliver?.(null)
    session.close?.()
  })
})
