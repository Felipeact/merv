/**
 * The start-up checks: real ones, shown during the boot sequence.
 *
 * Each socket gets its own agent session, and as soon as that session exists
 * this asks it two things, neither of which costs a token:
 *
 *   - accountInfo(): is Claude signed in, and on what plan. That is the brain.
 *   - mcpServerStatus(): every connector's live state (Gmail, Drive, Calendar
 *     and whatever else is configured), polled until none is still connecting
 *     or the deadline passes.
 *
 * Every change is pushed to the browser as a `checks` frame, so the boot log
 * fills in line by line as things come up, and the dashboard opens with the
 * connections already made rather than making the first question wait on them.
 */

/** MERV's own in-process servers. Always there and never worth a line. */
const OWN = /^merv(_|$)/

/** "claude.ai Gmail" / "claude_ai_Google_Drive" → "Gmail" / "Google Drive". */
export function prettyName(name) {
  return (
    String(name)
      .replace(/^claude[._ ]?ai[._ ]*/i, '')
      .replace(/[_-]+/g, ' ')
      .trim() || String(name)
  )
}

/** One server's status as a boot-log line: state plus a short detail. */
export function describeServer(s) {
  const name = prettyName(s.name)
  switch (s.status) {
    case 'connected': {
      const n = s.tools?.length
      return { id: s.name, name, state: 'ok', detail: n ? `${n} tool${n === 1 ? '' : 's'}` : 'online' }
    }
    case 'needs-auth':
      return { id: s.name, name, state: 'warn', detail: 'sign-in needed' }
    case 'failed':
      return { id: s.name, name, state: 'fail', detail: shortError(s.error) }
    case 'disabled':
      return { id: s.name, name, state: 'off', detail: 'off' }
    default:
      return { id: s.name, name, state: 'pending', detail: 'connecting' }
  }
}

function shortError(e) {
  const text = String(e ?? 'failed').split('\n')[0]
  return text.length > 48 ? `${text.slice(0, 45)}…` : text
}

/** Describes the account behind the session for the brain's line. */
export function describeAccount(info) {
  const plan = info?.subscriptionType
  const provider = info?.apiProvider
  const detail =
    plan ? (/plan|api/i.test(plan) ? plan : `${plan} plan`) : provider && provider !== 'firstParty' ? provider : info?.apiKeySource ? 'API key' : 'signed in'
  return { id: 'claude', name: 'Claude', state: 'ok', detail }
}

function withTimeout(p, ms) {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/**
 * Runs the checks against one session and reports each change through `send`.
 *
 * `isClosed` stops it early when the socket goes. Resolves with the final
 * list; never throws, because a check that cannot run is a line that says so,
 * not a broken connection.
 * @param {any} session
 * @param {(msg: object) => void} send
 * @param {{ isClosed?: () => boolean, onBrain?: (ok: boolean) => void, deadlineMs?: number, pollMs?: number, sleep?: (ms: number) => Promise<unknown> }} [opts]
 */
export async function runChecks(
  session,
  send,
  { isClosed = () => false, onBrain = () => {}, deadlineMs = 20_000, pollMs = 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
) {
  const items = new Map([['claude', { id: 'claude', name: 'Claude', state: 'pending', detail: 'signing in' }]])
  const report = (done) => {
    if (!isClosed()) send({ type: 'checks', items: [...items.values()], done })
  }
  report(false)

  const brain = withTimeout(session.accountInfo(), deadlineMs)
    .then((info) => {
      items.set('claude', describeAccount(info))
      onBrain(true)
    })
    .catch((err) => {
      items.set('claude', { id: 'claude', name: 'Claude', state: 'fail', detail: shortError(err?.message ?? err) })
      // Slow is not signed out: only a real answer marks the brain as failed.
      if (!/timed out/.test(String(err?.message))) onBrain(false)
    })
    .finally(() => report(false))

  const started = Date.now()
  let servers = []
  let answered = false
  while (!isClosed()) {
    try {
      servers = (await withTimeout(session.mcpServerStatus(), pollMs * 5)).filter((s) => !OWN.test(s.name))
      answered = true
      for (const s of servers) items.set(s.name, describeServer(s))
      report(false)
    } catch {
      /* not ready yet: the next poll asks again */
    }
    if (answered && !servers.some((s) => s.status === 'pending')) break
    if (Date.now() - started >= deadlineMs) break
    await sleep(pollMs)
  }

  await brain
  // Anything still connecting at the deadline connects on first use. Say so
  // rather than leaving a spinner on a screen that is about to go away.
  for (const [id, it] of items) {
    if (it.state === 'pending') items.set(id, { ...it, state: 'standby', detail: 'on first use' })
  }
  report(true)
  return { items: [...items.values()], servers }
}
