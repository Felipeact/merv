import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * The lock: who may use MERV on this computer.
 *
 * A code is the lock. Face and voice are quick ways past it: they are compared
 * here, against samples taken when they were set up, but the measurements
 * themselves come from the page (bridge/../src/lib/faceid.ts, voiceid.ts), and
 * a good photo or a recording can fool recognition of this kind. So they only
 * ever open what the code could open, and the code always works.
 *
 * Enforced here rather than only on screen: while locked the bridge refuses
 * the brain and every data route to the computer's own pages (server.mjs). The
 * phone (over Tailscale) and the screen-off Shortcut are not covered: they
 * have their own guards, and the operator chose to lock the desktop only.
 *
 * Stored in MERV_HOME/lock.json, owner-only: the code as a salted scrypt hash,
 * the face and voice samples as numbers. Nothing here is a secret that would
 * help someone who can already read files in your home folder.
 */

export const CODE_MIN = 4
export const CODE_MAX = 64
/** Same-person threshold for face descriptors, on @vladmandic/human's scale. */
export const FACE_MATCH = 0.55
/** Cosine threshold for WavLM speaker embeddings (the model card's 0.86). */
export const VOICE_MATCH = 0.86
/**
 * Looser: is this the owner talking, for ignoring other voices in the room.
 * Everyday speech is shorter and noisier than the setup samples, and ignoring
 * the owner is worse than letting a stranger's sentence through, which still
 * cannot unlock anything.
 */
export const VOICE_OWNER = 0.7
const SAMPLES = 5
const FACE_DIM = [512, 2048]
const VOICE_DIM = [128, 2048]

/** Wrong codes in a row before waiting, then the wait doubles, up to 15 min. */
const CODE_FREE_TRIES = 5
const CODE_WAIT_MS = 30_000
const CODE_WAIT_MAX_MS = 15 * 60_000
/** Failed face/voice tries in a row before those pause for a minute. */
const BIO_FREE_TRIES = 12
const BIO_WAIT_MS = 60_000

function hashCode(code, salt = randomBytes(16)) {
  const hash = scryptSync(String(code), salt, 32, { N: 16384, r: 8, p: 1 })
  return { salt: salt.toString('base64'), hash: hash.toString('base64') }
}

function codeMatches(stored, code) {
  if (!stored?.salt || !stored?.hash) return false
  const want = Buffer.from(stored.hash, 'base64')
  const got = scryptSync(String(code ?? ''), Buffer.from(stored.salt, 'base64'), want.length, {
    N: 16384,
    r: 8,
    p: 1,
  })
  return timingSafeEqual(want, got)
}

/** @vladmandic/human's similarity (src/face/match.ts), so the scale matches its docs. */
export function faceSimilarity(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2
  const dist = Math.round(100 * 25 * sum) / 100
  if (dist === 0) return 1
  const norm = (1 - Math.sqrt(dist) / 100 - 0.2) / (0.8 - 0.2)
  return Math.round(100 * Math.max(Math.min(norm, 1), 0)) / 100
}

export function cosine(a, b) {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/**
 * A list of finite numbers of a plausible length, or null.
 * @param {unknown} v
 * @param {number[]} range
 */
function vector(v, [min, max]) {
  if (!Array.isArray(v) || v.length < min || v.length > max) return null
  for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x)) return null
  return v
}

/**
 * @param {{ file: string, idleMs?: number, now?: () => number }} opts
 */
export function makeLock({ file, idleMs = 10 * 60_000, now = () => Date.now() }) {
  let data = {}
  try {
    if (existsSync(file)) data = JSON.parse(readFileSync(file, 'utf8')) ?? {}
  } catch (err) {
    // A damaged file must not open the lock. Keep the code if it is readable;
    // otherwise MERV stays locked until the file is fixed or removed.
    console.error(`[merv] could not read ${file}: ${err.message}`)
    data = { broken: true }
  }
  data.face ??= []
  data.voice ??= []

  let unlocked = false
  let lastActive = 0
  let codeFails = 0
  let codeWaitUntil = 0
  let bioFails = 0
  let bioWaitUntil = 0
  const listeners = new Set()

  const save = () => {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    const { broken: _broken, ...rest } = data
    writeFileSync(tmp, JSON.stringify(rest), { mode: 0o600 })
    renameSync(tmp, file)
    try {
      chmodSync(file, 0o600)
    } catch {
      /* Windows: no POSIX modes; the file is in the user's own profile */
    }
  }

  const enabled = () => Boolean(data.code) || Boolean(data.broken)

  const lockNow = (why = 'locked') => {
    if (!unlocked) return
    unlocked = false
    for (const fn of listeners) fn(why)
  }

  /** Locked, counting idle time: the check itself is what relocks. */
  const isLocked = () => {
    if (!enabled()) return false
    if (unlocked && now() - lastActive > idleMs) lockNow('idle')
    return !unlocked
  }

  const open = () => {
    unlocked = true
    lastActive = now()
    codeFails = 0
    bioFails = 0
  }

  const retryIn = () => Math.max(0, codeWaitUntil - now())

  return {
    enabled,
    isLocked,
    lockNow,
    onLock(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    touch() {
      if (unlocked) lastActive = now()
    },
    status() {
      return {
        enabled: enabled(),
        locked: isLocked(),
        face: data.face.length > 0,
        voice: data.voice.length > 0,
        retryInMs: retryIn(),
        idleMinutes: Math.round(idleMs / 60_000),
        // Only answer the voice that was set up (src/lib/voicegate.ts).
        voiceOnly: data.voiceOnly !== false,
      }
    },

    /** Set the code the first time, or change it (the current one required). */
    setCode(current, next) {
      if (data.broken) return { ok: false, error: 'The lock file is damaged; remove it to start again.' }
      if (data.code && !codeMatches(data.code, current)) return { ok: false, error: 'The current code is not right.' }
      const code = String(next ?? '')
      if (code.length < CODE_MIN || code.length > CODE_MAX) {
        return { ok: false, error: `The code must be ${CODE_MIN} to ${CODE_MAX} characters.` }
      }
      data.code = hashCode(code)
      save()
      open()
      return { ok: true }
    },

    unlockWithCode(code) {
      if (!enabled()) return { ok: true }
      if (retryIn() > 0) return { ok: false, error: 'Too many tries. Wait a moment.', retryInMs: retryIn() }
      if (!data.broken && codeMatches(data.code, code)) {
        open()
        return { ok: true }
      }
      codeFails++
      if (codeFails >= CODE_FREE_TRIES) {
        const wait = Math.min(CODE_WAIT_MS * 2 ** (codeFails - CODE_FREE_TRIES), CODE_WAIT_MAX_MS)
        codeWaitUntil = now() + wait
      }
      return { ok: false, error: 'That code is not right.', retryInMs: retryIn() }
    },

    /** kind: 'face' | 'voice'. Returns the best score, for the setup screen's hints. */
    unlockWith(kind, sample) {
      if (!enabled()) return { ok: true }
      if (data.broken) return { ok: false, error: 'Use the code.' }
      const known = data[kind] ?? []
      if (!known.length) return { ok: false, error: `No ${kind} is set up.` }
      if (now() < bioWaitUntil) return { ok: false, error: 'Use the code for now.' }
      const v = vector(sample, kind === 'face' ? FACE_DIM : VOICE_DIM)
      if (!v) return { ok: false, error: 'That sample could not be read.' }
      const score = Math.max(
        ...known.filter((k) => k.length === v.length).map((k) => (kind === 'face' ? faceSimilarity(k, v) : cosine(k, v))),
        0,
      )
      if (score >= (kind === 'face' ? FACE_MATCH : VOICE_MATCH)) {
        open()
        return { ok: true, score }
      }
      if (++bioFails >= BIO_FREE_TRIES) {
        bioFails = 0
        bioWaitUntil = now() + BIO_WAIT_MS
      }
      return { ok: false, score }
    },

    /** Add a sample. Only while unlocked: the person enrolling has just proved the code. */
    enroll(kind, sample, { replace = false } = {}) {
      if (!enabled() || isLocked()) return { ok: false, error: 'Unlock first.' }
      if (kind !== 'face' && kind !== 'voice') return { ok: false, error: 'Unknown kind.' }
      const v = vector(sample, kind === 'face' ? FACE_DIM : VOICE_DIM)
      if (!v) return { ok: false, error: 'That sample could not be read.' }
      if (replace) data[kind] = []
      data[kind] = [...data[kind], v].slice(-SAMPLES)
      save()
      lastActive = now()
      return { ok: true, samples: data[kind].length }
    },

    /**
     * How much this sounds like the owner, 0..1, or null with no voice set up.
     * Opens nothing and counts no failures: it is for ignoring other people,
     * not for getting in. Only while unlocked.
     */
    voiceScore(sample) {
      if (!enabled() || isLocked() || !data.voice.length) return null
      const v = vector(sample, VOICE_DIM)
      if (!v) return null
      return Math.max(...data.voice.filter((k) => k.length === v.length).map((k) => cosine(k, v)), 0)
    },

    /** @param {{ voiceOnly?: boolean }} [prefs] */
    setPrefs({ voiceOnly } = {}) {
      if (!enabled() || isLocked()) return { ok: false, error: 'Unlock first.' }
      if (typeof voiceOnly === 'boolean') data.voiceOnly = voiceOnly
      save()
      return { ok: true }
    },

    forget(kind) {
      if (!enabled() || isLocked()) return { ok: false, error: 'Unlock first.' }
      if (kind !== 'face' && kind !== 'voice') return { ok: false, error: 'Unknown kind.' }
      data[kind] = []
      save()
      return { ok: true }
    },
  }
}
