import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * /ask: MERV without the interface, for the iPhone's lock screen.
 *
 * iOS lets nothing but Siri listen for a wake word while the screen is off. Its
 * Vocal Shortcuts can, though: a phrase you train ("Hello Merv") runs a
 * Shortcut, and that Shortcut can dictate a question, POST it here, and speak
 * the reply. This endpoint is the far end of that: text in, one spoken answer
 * out, as plain text so the Shortcut can hand it straight to Speak Text.
 *
 * It is the one door into the agent that a browser's Origin check does not
 * guard — a Shortcut sends no Origin, and neither does anything else that is
 * not a web page — so it is shut unless MERV_ASK_TOKEN is set, and every
 * request must carry that token. Compared in constant time, over digests so
 * the lengths match.
 */

export const ASK_MAX_BYTES = 8 * 1024

/** How long a follow-up still counts as the same conversation. */
const MEMORY_MS = 10 * 60_000
const MEMORY_TURNS = 6

export function tokenMatches(expected, header) {
  if (!expected) return false
  const m = /^Bearer\s+(.+)$/i.exec(String(header ?? '').trim())
  if (!m) return false
  const a = createHash('sha256').update(expected).digest()
  const b = createHash('sha256').update(m[1].trim()).digest()
  return timingSafeEqual(a, b)
}

/** The question, from a JSON `{ "text": … }` body or plain text. */
export function questionFrom(body, type = '') {
  const raw = String(body ?? '').trim()
  if (/json/i.test(type) || raw.startsWith('{')) {
    try {
      const v = JSON.parse(raw)
      return String(v?.text ?? v?.question ?? '').trim()
    } catch {
      return ''
    }
  }
  return raw
}

/**
 * Speak Text reads markup literally: "asterisk asterisk". The persona already
 * avoids it, but a list can slip through, so it is stripped on the way out.
 */
export function forSpeech(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_`]+/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/**
 * Recent exchanges, so "and tomorrow?" follows "what's the weather" — each
 * request is its own agent session, the way each phone call is its own call.
 */
export function makeMemory(now = () => Date.now()) {
  let turns = []
  return {
    context() {
      const cutoff = now() - MEMORY_MS
      turns = turns.filter((t) => t.at >= cutoff).slice(-MEMORY_TURNS)
      if (!turns.length) return ''
      return (
        'Earlier in this conversation (minutes ago, by voice):\n' +
        turns.map((t) => `They asked: ${t.q}\nYou answered: ${t.a}`).join('\n') +
        '\n\nNow they ask: '
      )
    },
    remember(q, a) {
      turns.push({ q, a, at: now() })
      turns = turns.slice(-MEMORY_TURNS)
    },
  }
}

/** Appended to the system prompt: there is no screen on this path. */
export const PROMPT_HEADLESS = `RIGHT NOW: VOICE ONLY.
This question came from the operator's iPhone, most likely with the screen off,
through a Shortcut that will read your answer aloud and then hang up. There is
no display, no dashboard on screen, no camera and no browser tab of theirs to
show anything in, so answer entirely in words. Keep it to what fits in one
breath unless they asked for a briefing. You still have your tools; use them.
`

/** Appended when MERV may act from the lock screen (JSON replies, writes on). */
export const PROMPT_HEADLESS_ACTIONS = `You can act on the phone from here: run_shortcut runs one of the operator's
Apple Shortcuts once your answer has been read out. One Shortcut per answer.
Say it as done or under way, in a few words ("Texting Ana now."), because by
the time they hear you it will be running.
`

/**
 * What MERV is being heard through, from the Shortcut's `?from=`: the Apple
 * Watch, earbuds (AirPods, with the phone in a pocket), or the phone itself.
 */
export function wearFrom(value) {
  const v = String(value ?? '').toLowerCase()
  if (v === 'watch') return 'watch'
  if (['ears', 'airpods', 'earbuds', 'headphones'].includes(v)) return 'ears'
  return 'phone'
}

/** Appended to the headless prompt for a wearable. */
export const PROMPT_WEAR = {
  watch: `They are talking to you through their Apple Watch, whose small speaker
reads your answer out and shows it on a tiny screen. One or two short
sentences: the answer first, nothing else. No lists, no numbers with many
digits read aloud unless asked.
`,
  ears: `They are talking to you hands-free, usually through their earbuds with
the phone in a pocket. Short, natural spoken answers. If you need something
from them to go on, end with a short question: the conversation stays open
for their reply. When it is finished, do not ask anything.
`,
  phone: '',
}

/** "Thanks", "that's all", "stop": the end of a conversation, answered at once. */
export function isGoodbye(question) {
  const q = String(question ?? '').toLowerCase().replace(/[^\p{L}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
  if (!q || q.split(' ').length > 5) return false
  return /^(ok(ay)? )?(thanks?( you)?|thank you( merv)?|that'?s (all|it)|nothing( else)?|no(pe)?( thanks?)?|stop|bye|goodbye|cancel|never ?mind|obrigad[oa]|tchau|valeu|para|nada)( merv)?$/.test(q)
}

/** Whether MERV's answer waits for a reply: it ends in a question. */
export function wantsReply(say) {
  return /\?["'”’)\s]*$/.test(String(say ?? '').trim())
}

/**
 * The JSON a Shortcut gets back. Every key is always present, as a string, so
 * "If shortcut has any value" in the Shortcut is a plain test, and `url` lets
 * a Shortcut that cannot take a name from a variable use Open URLs instead.
 */
export function askReply({ say = '', shortcut = '', input = '', more = false } = {}) {
  let url = ''
  if (shortcut) {
    const q = new URLSearchParams({ name: shortcut })
    if (input) {
      q.set('input', 'text')
      q.set('text', input)
    }
    url = `shortcuts://run-shortcut?${q.toString().replace(/\+/g, '%20')}`
  }
  // "yes" when MERV asked something back and the Shortcut should listen again
  // (Hello Merv's loop for AirPods); a string, like every key, for If.
  return { say: say || 'Done.', shortcut, input, url, more: more && !shortcut ? 'yes' : 'no' }
}
