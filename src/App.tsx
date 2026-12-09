import { useEffect, useRef } from 'react'
import { Scene } from './scene/Scene'
import { Hud } from './ui/Hud'
import { Boot } from './ui/Boot'
import { Ignition } from './ui/Ignition'
import { LockScreen } from './ui/LockScreen'
import { useLockGate } from './ui/useLockGate'
import { desktop, TERMINAL } from './lib/desktop'
import { runShortcut } from './lib/shortcuts'
import { Diagnostics } from './ui/Diagnostics'
import { MailConfirm } from './ui/MailConfirm'
import { Nexus } from './ui/nexus/Nexus'
import { registerActions } from './lib/actions'
import { startDash } from './lib/dash'
import { useStore } from './store'
import type { Check } from './lib/bridge'
import { startVoice, type Voice, type VoiceMode } from './lib/voice'
import { createSpeaker, cycleVoice, currentVoiceName, unlockSpeech } from './lib/tts'
import * as sfx from './lib/sfx'
import * as music from './lib/music'
import * as hands from './lib/hands'
import { listenForClap } from './lib/clap'
import * as camera from './lib/camera'
import * as kokoro from './lib/kokoro'
import { AUTOSTART, QUICK_BOOT, QUICK_LISTEN, QUIET_START, TTS_ENGINE } from './config'
import { forTool, attention } from './lib/fillers'
import {
  ask,
  warm,
  interrupt,
  watchServers,
  watchChecks,
  watchPanels,
  watchBlades,
  watchCapture,
  watchUi,
  watchConnection,
  connectedLabels,
  usingBridge,
  type Msg,
} from './lib/brain'
import { startAnalyser, micLevel } from './lib/audio'
import { probeCapabilities } from './lib/capabilities'
import { env } from './config'

/**
 * The conversation.
 *
 * This used to be a sequential loop — greet, await a capture, await an answer,
 * repeat — with the microphone opened and closed around each step. That shape
 * cannot be interrupted: while it is awaiting the answer, nothing is listening,
 * so there is no way for the user to get a word in.
 *
 * It is an event machine now. The voice loop runs continuously and pushes
 * events at us; every one of them is legal in every phase. Saying anything at
 * all stops him talking, and whatever you say next becomes the new turn.
 */

/** How long to wait for someone to start speaking after he wakes. Generous:
 *  people say his name and *then* think about what they wanted. */
const AWAIT_SPEECH_MS = 14000

/** After an answer, how long the mic stays open for a follow-up before he
 *  drops back to standby. Long enough that you don't have to say the name
 *  again to continue a thought. */
const FOLLOW_UP_MS = 11000

/** A yes to MERV's question, in the words people use for one. */
const SAID_YES = /^\W*(yes|yeah|yep|yup|sure|ok(ay)?|please|go ahead|do it|install( it)?|sim|pode|claro)\b/i

/** crypto.randomUUID needs a secure context, which a LAN address over plain
 *  http is not. Not worth failing a whole turn over an id. */
const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `id${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

/** The same mishearings voice.ts accepts for the wake word — otherwise a turn
 *  that woke him as "murph" gets that word sent on to the model as a question. */
const NAME = '(?:merv|merve|murv|mirv|merf|murf|murph|mervs)'
/** A bare vocative — "Merv", "hey merv", "hello merv" — with nothing asked. */
const BARE_NAME = new RegExp(`^(?:hey|hi|hello|hallo|ok|okay|yo)?\\s*${NAME}[\\s,.!?]*$`, 'i')
/** A leading vocative on a real command: "Merv, what's the weather". */
const LEADING_NAME = new RegExp(`^(?:hey|hi|hello|hallo|ok|okay|yo)?\\s*${NAME}\\b[\\s,.:!?-]*`, 'i')


/** "MERV online. All systems connected." — or which ones need a look. */
function introLine(checks: Check[]): string {
  const trouble = checks.filter((c) => c.state === 'fail' || c.state === 'warn').map((c) => c.name)
  if (!checks.length) return 'MERV online.'
  if (!trouble.length) return 'MERV online. All systems connected.'
  const list = trouble.length === 1 ? trouble[0] : `${trouble.slice(0, -1).join(', ')} and ${trouble.at(-1)}`
  return `MERV online. ${list} ${trouble.length === 1 ? 'needs' : 'need'} attention.`
}

/** Resolves once the bridge's start-up checks are done, or after `capMs`. */
function checksSettled(capMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (useStore.getState().checksDone) return resolve()
    const stop = useStore.subscribe((s) => {
      if (s.checksDone) finish()
    })
    const timer = setTimeout(finish, capMs)
    function finish() {
      stop()
      clearTimeout(timer)
      resolve()
    }
  })
}

export default function App() {
  const store = useStore
  const phase = useStore((s) => s.phase)
  const view = useStore((s) => s.view)
  const history = useRef<Msg[]>([])
  const speaker = useRef<ReturnType<typeof createSpeaker> | null>(null)
  const voice = useRef<Voice | null>(null)

  /**
   * Monotonic turn counter. Every await in a turn checks it on the way out:
   * if it has moved, that turn was superseded by a barge-in and must not touch
   * the phase, the speaker, or the busy state on its way to the floor.
   */
  const turn = useRef(0)
  // The lock (bridge/lock.mjs): nothing starts until the person is let in.
  const lock = useLockGate()
  // Set when MERV has just asked whether to install an update, so the reply
  // ("yes", "not now") reaches the brain with what it answers.
  const updateNote = useRef<string | null>(null)
  /** As a terminal: the version just offered, so a yes installs it here. */
  const updateAsked = useRef<string | null>(null)
  const booting = useRef(false)
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const voicePoll = useRef<ReturnType<typeof setInterval> | null>(null)

  // -- helpers --------------------------------------------------------------

  const clearIdle = () => {
    if (idleTimer.current) clearTimeout(idleTimer.current)
    idleTimer.current = null
  }

  const silence = () => {
    speaker.current?.cancel()
    speaker.current = null
  }

  const goDormant = () => {
    clearIdle()
    silence()
    turn.current++
    const s = store.getState()
    s.setCaption('')
    s.setActiveTool(null)
    music.working(false)
    music.duck(false)
    sfx.duck(false)
    s.setPhase('dormant')
  }

  /** Open the mic and wait. `window` is how long before he gives up. */
  const listen = (window: number) => {
    clearIdle()
    const s = store.getState()
    s.setCaption('')
    s.setPhase('listening')
    sfx.play('listen')
    idleTimer.current = setTimeout(goDormant, window)
  }

  // -- one turn -------------------------------------------------------------

  const respond = async (said: string): Promise<void> => {
    const mine = ++turn.current
    const stale = () => mine !== turn.current

    clearIdle()
    const s = store.getState()
    // Last turn's panels and blades go now, before the new answer starts
    // putting its own up. Anything the model marked sticky survives.
    s.clearPanels()
    s.clearBlades()
    s.setCaption('')
    s.pushTurn({ id: newId(), role: 'user', text: said })
    s.setPhase('thinking')

    const spk = createSpeaker()
    speaker.current = spk
    sfx.duck(true)
    music.duck(true)

    const turnId = newId()
    let started = false
    let filled = false

    try {
      const note = updateNote.current
      updateNote.current = null
      const offered = updateAsked.current
      updateAsked.current = null
      // As a terminal, a yes to the update is answered here: the brain is on
      // MERV Core and can't install this computer's app.
      const answer: typeof ask =
        offered && desktop && SAID_YES.test(said)
          ? async (_q, _h, handlers) => {
              const r = await desktop!.installUpdate()
              const text = r.ok
                ? `Installing version ${r.version ?? offered}. I'll be back in about a minute.`
                : `I couldn't install it. ${r.error ?? ''}`.trim()
              handlers.onText(text)
              return { text, tools: [] }
            }
          : ask
      const { text } = await answer(note ? `${note}\n\n${said}` : said, history.current, {
        onText: (delta) => {
          if (stale()) return
          if (!started) {
            started = true
            store.getState().setPhase('speaking')
            // The answer arriving is what ends the tool phase — a timer would
            // clear the readout while a slow tool was still running.
            store.getState().setActiveTool(null)
            music.working(false)
            store.getState().pushTurn({ id: turnId, role: 'merv', text: '' })
          }
          store.getState().appendToLastTurn(delta)
          spk.push(delta)
        },
        onTool: (name) => {
          if (stale()) return
          // Only claim the tooling phase while he has nothing to say yet.
          // Setting it unconditionally pinned the machine in 'tooling' for the
          // rest of any answer that called a tool after it started talking,
          // which also broke the reactor's lip-sync for the remainder.
          if (!started) store.getState().setPhase('tooling')
          store.getState().setActiveTool(name)
          sfx.play('tool')
          music.working(true)
          // Say something the moment work starts — a tool can take ten seconds
          // and silence that long reads as a crash. Once per turn only; a
          // chain of five tools shouldn't produce five apologies.
          if (!filled && !started) {
            filled = true
            spk.say(forTool(name))
          }
        },
      })

      if (stale()) return

      // The bridge keeps conversation state in its own session, so history is
      // only threaded through on the direct path.
      if (!usingBridge) {
        history.current.push({ role: 'user', content: said })
        history.current.push({ role: 'assistant', content: text || '…' })
        if (history.current.length > 16) {
          history.current = history.current.slice(-16)
        }
      }

      await spk.end()
      if (stale()) return
      sfx.play('done')
    } catch (err) {
      if (stale()) return
      console.error(err)
      sfx.play('error')
      store
        .getState()
        .setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      if (!stale()) {
        speaker.current = null
        sfx.duck(false)
        music.duck(false)
        store.getState().setActiveTool(null)
        music.working(false)
        // Stay open. Having to say his name again to add one more sentence is
        // the difference between a conversation and a vending machine.
        listen(FOLLOW_UP_MS)
      }
    }
  }

  // -- voice events ---------------------------------------------------------

  /** What the voice loop should do with what it hears, derived from phase. */
  const mode = (): VoiceMode => {
    switch (store.getState().phase) {
      case 'offline':
      case 'boot':
        return 'deaf'
      case 'dormant':
        return 'wake'
      case 'waking':
      case 'listening':
        return 'command'
      default:
        return 'guard' // thinking, tooling, speaking
    }
  }

  const onWake = (trailing: string) => {
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return

    store.getState().setError(null)
    sfx.play('wake')

    // "Merv, what's happening in AI this week" in one breath. Waiting for a
    // greeting he didn't need is the most common way an assistant wastes time.
    if (trailing) {
      void respond(trailing)
      return
    }

    store.getState().setPhase('waking')

    // Answer to his name. Deliberately NOT awaited any more: the microphone is
    // already open and the echo filter knows his voice, so the user can talk
    // straight over the greeting instead of waiting it out.
    const greeting = createSpeaker()
    speaker.current = greeting
    greeting.say(attention())
    void greeting.end()

    listen(AWAIT_SPEECH_MS)
  }

  /**
   * Someone started talking. This is the whole point of the rewrite: he stops,
   * immediately, whatever he was doing.
   */
  const onSpeechStart = () => {
    clearIdle()
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot' || phase === 'dormant') return

    const wasBusy =
      phase === 'thinking' || phase === 'tooling' || phase === 'speaking'

    silence()
    if (wasBusy) {
      // Abandon the answer in flight. The turn counter moves in respond()'s
      // replacement; bumping it here covers the case where nothing replaces it.
      turn.current++
      interrupt()
      store.getState().setActiveTool(null)
      music.working(false)
      sfx.duck(false)
      music.duck(false)
    }
    store.getState().setPhase('listening')
  }

  const onUtterance = (text: string) => {
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot' || phase === 'dormant') return

    // People keep using his name as a vocative once they're already talking to
    // him. Strip it rather than sending "merv" to the model as a question.
    if (BARE_NAME.test(text)) {
      listen(AWAIT_SPEECH_MS)
      return
    }
    const said = text.replace(LEADING_NAME, '').trim()
    if (!said) {
      listen(AWAIT_SPEECH_MS)
      return
    }

    void respond(said)
  }

  const onPartial = (text: string) => {
    store.getState().setCaption(text)
  }

  const onVoiceError = (message: string) => {
    store.getState().setError(message)
  }

  // -- power on -------------------------------------------------------------

  const powerOn = async () => {
    // The ignition button and the space bar can both land here, and the phase
    // only moves after the first await — so without this a double press boots
    // twice, arming two voice loops and two download polls.
    if (booting.current) return
    // Nothing starts him while the lock screen is up, setup included: a clap
    // (or the voice line you are recording) must not boot him behind it.
    if (!lock.isOpen()) return
    booting.current = true

    try {
      await ignite()
      // Opened with ?listen: the tap that powered him up was the request to
      // talk, so go straight to listening rather than waiting for his name.
      if (QUICK_LISTEN) onWake('')
    } catch (err) {
      // The guard must not outlive a failed boot. Audio unlock can be refused,
      // the microphone prompt dismissed, the bridge unreachable at the wrong
      // moment — and with the flag still latched the ignition button was dead
      // for the rest of the page, recoverable only by reloading. Reset it and
      // put the button back so the user can simply press it again.
      booting.current = false
      console.error('[merv] power-up failed:', err)
      store.getState().setPhase('offline')
      store
        .getState()
        .setError(
          err instanceof Error
            ? `Power-up failed: ${err.message}`
            : 'Power-up failed. Click to try again.',
        )
    }
  }

  const ignite = async () => {
    const s = store.getState()

    // First, before any await: iOS only lets speech start inside the tap.
    unlockSpeech()

    // Must happen inside the click handler — browsers won't start an
    // AudioContext or speech synthesis without a user gesture.
    await sfx.unlockAudio()
    if (!QUICK_BOOT) sfx.play('boot')
    // The score. Must be started from inside this click handler for the same
    // reason as the rest of the audio.
    music.enable()
    if (!QUICK_BOOT) music.playBoot()
    // No ambient bed from a window that opened itself at login.
    if (!QUIET_START) music.startAmbient()

    s.setPhase('boot')

    watchServers((servers) => store.getState().setConnected(servers))
    watchChecks((items, done) => store.getState().setChecks(items, done))
    watchPanels((panel) => store.getState().pushPanel(panel))
    watchBlades((blade) => store.getState().pushBlade(blade))

    /**
     * MERV asking to see something.
     *
     * Announced on screen for as long as it takes, with whatever he said he was
     * looking for. The camera's own light is on too, but a hardware light that
     * appears with no explanation is exactly the thing that makes people
     * distrust an assistant — so the interface says it before they have to ask.
     */
    watchCapture(async (req) => {
      const note =
        req.mode === 'watch'
          ? req.when === 'past'
            ? req.reason || 'reviewing the last few seconds'
            : `${req.reason || 'watching'} · ${req.seconds}s`
          : req.reason || 'taking a look'
      store.getState().setLooking(note)

      // The past is only available if something has been remembering it, and
      // that only happens while the camera is on screen. Answering plainly
      // beats opening the camera and recording the next few seconds instead,
      // which is a different question from the one that was asked.
      if (req.mode === 'watch' && req.when === 'past' && camera.bufferedSeconds() < 1) {
        store.getState().setLooking(null)
        return {
          error:
            'There is no recent footage — the camera has to be open on screen ' +
            'for me to remember what just happened. Ask me to open the camera, ' +
            'and I can watch from then on.',
        }
      }

      // Held for the whole capture. Without this the stream can be torn down by
      // whoever else was using it half way through a six-second watch.
      let held = false
      try {
        await camera.holdCamera()
        held = true
        if (req.mode === 'look') return camera.grabFrame()
        if (req.when === 'past') {
          const grid = camera.recentGrid(req.seconds, 9)
          return grid ?? { error: 'There is not enough recent footage to review.' }
        }
        return await camera.watchAhead(req.seconds, 9)
      } catch (err) {
        return {
          error:
            (err as DOMException)?.name === 'NotAllowedError'
              ? 'The camera is not permitted, so I cannot see anything.'
              : `The camera could not be read: ${(err as Error)?.message ?? err}`,
        }
      } finally {
        if (held) camera.releaseCamera()
        store.getState().setLooking(null)
      }
    })

    // The interface is MERV's to drive. These arrive out of band, pushed
    // mid-turn the way panels are, so a command can retint the reactor or put
    // something into orbit while he is still speaking the sentence about it.
    watchUi((op, args) => {
      const s = store.getState()
      const a = (args ?? {}) as Record<string, never>
      switch (op) {
        case 'patch':
          s.applyUi(args)
          break
        case 'orbit':
          if (a.action === 'add') s.addOrbit(args)
          else if (a.action === 'remove') s.removeOrbit(String(a.id))
          else s.clearOrbits()
          break
        case 'effect':
          s.fireEffect(a.kind)
          break
        case 'reset':
          s.resetUi()
          break
        case 'yield':
          // The same question was just asked on the phone, which answers it
          // (bridge/server.mjs, "The phone wins"). Drop ours without a word.
          if (s.phase !== 'offline' && s.phase !== 'boot' && s.phase !== 'dormant') {
            interrupt()
            goDormant()
          }
          break
        case 'screen':
          s.clearScreen(a.what ?? 'all')
          break
        // MERV's apps (src/ui/nexus/os): the scanning hologram, and opening a window.
        case 'scan':
        case 'app':
          window.dispatchEvent(new CustomEvent(`merv:${op}`, { detail: args }))
          break
        case 'shortcut': {
          const problem = runShortcut(String(a.name ?? ''), String(a.input ?? ''))
          if (problem) s.setError(problem)
          break
        }
        default:
          console.warn('[merv] unknown ui op:', op, args)
      }
    })
    // In bridge mode the conversation lives in the agent session, which is tied
    // to the socket — so a drop silently wipes his memory while the transcript
    // on screen still shows it. Better to say so than to let him quietly forget.
    watchConnection((state) => {
      if (state === 'lost') {
        store.getState().setError('Bridge connection lost — reconnecting.')
      } else if (state === 'reconnected') {
        store
          .getState()
          .setError('Bridge reconnected. The previous conversation was not kept.')
      }
    })
    const warming = warm().catch((err: Error) => s.setError(err.message))

    if (!usingBridge && !env.anthropicKey) {
      s.setError(
        'No Anthropic API key — copy .env.example to .env.local and set VITE_ANTHROPIC_API_KEY.',
      )
    }

    // Pull the neural voice down during the boot sequence so the first
    // "Hey Merv" isn't waiting on an 86MB download. Deliberately not awaited
    // — if it's slow, MERV comes up on the system voice and swaps over the
    // moment the model is ready.
    if (TTS_ENGINE === 'kokoro') {
      void kokoro.load()
      voicePoll.current = setInterval(() => {
        const p = kokoro.loadProgress()
        if (kokoro.isReady() || kokoro.isUnavailable()) {
          store.getState().setBootNote('')
          if (voicePoll.current) clearInterval(voicePoll.current)
          voicePoll.current = null
        } else if (p > 0 && p < 1) {
          store.getState().setBootNote(`voice ${Math.round(p * 100)}%`)
        }
      }, 200)
    }

    // Long enough for the four-beat start-up sequence in Boot.tsx to play —
    // status bar, rings, suit schematic, reactor power-up — before the live
    // interface takes over. Kept a touch under the boot cue so the music is
    // still rising as the reactor lands.
    await new Promise((r) => setTimeout(r, QUICK_BOOT ? 300 : 9200)) // boot sequence
    await warming
    // The boot log shows real checks — Claude signed in, each connector up —
    // so the dashboard waits for them to settle, and opens already connected.
    // Capped: a connector that is slow to answer connects on first use, and
    // is not worth holding the whole interface for.
    if (usingBridge && !QUICK_BOOT) await checksSettled(12_000)
    store.getState().setConnected(connectedLabels())

    // The analyser is what makes the reactor pulse with your voice. It needs a
    // getUserMedia stream; speech recognition does not, and gets its own. So a
    // failure here costs the animation and nothing else — saying "voice input
    // is unavailable" was both alarming and untrue.
    try {
      await startAnalyser()
    } catch {
      console.warn(
        '[merv] no microphone stream — the reactor will not pulse with your ' +
          'voice. Speech recognition is unaffected.',
      )
    }

    // Ask the bridge which speech engines exist before the loop starts, so the
    // first turn already uses ElevenLabs when a key is present and the browser
    // fallback when it is not — no flag, no reload. The HUD label is set only
    // after this resolves, or it always reports the browser fallback voice
    // even when ElevenLabs is the one actually about to speak.
    await probeCapabilities()
    store.getState().setVoice(currentVoiceName())

    // One voice loop, started once, running until the page closes.
    voice.current = await startVoice({
      mode,
      onWake,
      onSpeechStart,
      onPartial,
      onUtterance,
      onError: onVoiceError,
    })

    store.getState().setPhase('dormant')

    // The intro, in his own voice. It used to be a recorded clip inherited
    // from the project MERV was forked from, which said the wrong name; a
    // line spoken by MERV's voice can only ever say his. It reports the
    // start-up checks too, so a connector that failed is heard, not just
    // shown. Not at login (quiet start), where nobody is listening yet.
    if (!QUICK_BOOT) {
      const intro = createSpeaker()
      speaker.current = intro
      intro.say(introLine(store.getState().checks))
      void intro.end()
    }
  }

  // -- dashboard actions ----------------------------------------------------

  /**
   * The dashboard's buttons and text boxes start turns too. Registered once;
   * the handlers read the store at call time, so they never go stale.
   */
  useEffect(() => {
    startDash()
    const ready = () => {
      const p = store.getState().phase
      if (p === 'offline' || p === 'boot') {
        store.getState().setError('MERV is not initialised yet.')
        return false
      }
      return true
    }
    registerActions({
      say: (text) => {
        if (!ready()) return
        store.getState().setError(null)
        // Typing over an answer is a barge-in, same as speaking over one.
        onSpeechStart()
        void respond(text)
      },
      talk: () => {
        if (!ready()) return
        const p = store.getState().phase
        if (p === 'thinking' || p === 'tooling' || p === 'speaking') {
          onSpeechStart()
          listen(AWAIT_SPEECH_MS)
        } else onWake('')
      },
      standDown: () => {
        if (store.getState().phase !== 'offline') goDormant()
      },
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // -- updates (desktop app) -----------------------------------------------

  /**
   * A newer MERV is out (desktop/updates.cjs). He asks, out loud, once, and
   * only when you are around: straight away if you talked to him in the last
   * few minutes, otherwise when your next conversation ends. Nothing installs
   * unless you say yes; the brain does that with install_update.
   */
  useEffect(() => {
    if (!desktop) return
    const RECENT_MS = 5 * 60_000
    let waiting: string | null = null
    let lastBusy = 0
    let pending: ReturnType<typeof setTimeout> | null = null

    const offer = () => {
      if (!waiting || !lock.isOpen()) return
      if (store.getState().phase !== 'dormant' || Date.now() - lastBusy > RECENT_MS) return
      const version = waiting
      waiting = null
      desktop?.updateOffered(version)
      store.getState().setPhase('waking')
      const spk = createSpeaker()
      speaker.current = spk
      spk.say(`A new version of MERV is ready, ${version}. Shall I install it now? I'll be gone for about a minute while I restart.`)
      void spk.end()
      listen(AWAIT_SPEECH_MS)
      updateNote.current = TERMINAL
        ? `[Not said by the user: you just asked them whether to install the MERV app update to version ${version} ` +
          'on this computer, and they did not say yes. If they said no or later, say you will ask again tomorrow, ' +
          'and that they can also install it from the tray menu.]'
        : `[Not said by the user: you just asked them whether to install the MERV update to version ${version}. ` +
          'If they say yes, call install_update. If they say no or later, say you will ask again tomorrow ' +
          'and that they can ask you about updates any time.]'
      if (TERMINAL) updateAsked.current = version
    }

    const unsub = store.subscribe((s, prev) => {
      if (s.phase === prev.phase) return
      if (s.phase !== 'dormant' && s.phase !== 'offline' && s.phase !== 'boot') lastBusy = Date.now()
      if (s.phase === 'dormant') {
        // The question went unanswered; a later "yes" is not about it.
        updateNote.current = null
        updateAsked.current = null
        if (pending) clearTimeout(pending)
        pending = setTimeout(offer, 1500)
      }
    })
    desktop.onUpdateOffer(({ version }) => {
      if (!version) return
      waiting = version
      offer()
    })
    return () => {
      unsub()
      if (pending) clearTimeout(pending)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // -- clap to start --------------------------------------------------------

  /**
   * A clap brings him up, as an alternative to the button.
   *
   * Only while the ignition screen is showing, and torn down the moment he
   * boots — the microphone is about to belong to the voice loop, and two
   * analysers arguing over the same stream is how you get an assistant that
   * hears half of what you say.
   *
   * Deliberately silent about failure. If the microphone is refused, or has not
   * been granted yet, the button is still right there; announcing an error
   * about a feature nobody asked for would be worse than quietly doing without.
   */
  useEffect(() => {
    // Not while the lock screen is up: it needs the microphone for voice
    // setup, and a sound there must not start him.
    if (phase !== 'offline' || lock.gate.mode !== 'open') return
    let live: { stop: () => void } | null = null
    let gone = false
    void listenForClap(() => {
      if (!gone) void powerOn()
    }).then((l) => {
      if (gone) l.stop()
      else live = l
    })
    return () => {
      gone = true
      live?.stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, lock.gate.mode])

  // -- level pump + keys ----------------------------------------------------

  useEffect(() => {
    let raf = 0

    const pump = () => {
      const st = store.getState()
      // While speaking, follow MERV's own output rather than the mic, so the
      // orb lip-syncs instead of reacting to room noise.
      const lvl =
        st.phase === 'speaking' && speaker.current
          ? speaker.current.level()
          : micLevel()
      st.setLevel(lvl)
      raf = requestAnimationFrame(pump)
    }
    pump()

    /** V, and the voice button in Settings. */
    const nextVoice = () => {
      const name = cycleVoice()
      store.getState().setVoice(name)
      silence()
      const demo = createSpeaker()
      speaker.current = demo
      demo.say(`Voice set to ${name.replace(/\(.*?\)/g, '').trim()}. MERV standing by.`)
      void demo.end()
    }

    /** G, and the hand button in the top bar. Never implicit: only a press
     *  turns the camera on. */
    const toggleHands = () => {
      const on = store.getState().gestures
      if (on) {
        hands.disableHands()
        store.getState().setGestures(false)
      } else {
        store.getState().setError(null)
        void hands
          .enableHands()
          .then(() => store.getState().setGestures(true))
          .catch((err: Error) => {
            store.getState().setGestures(false)
            store
              .getState()
              .setError(
                err?.name === 'NotAllowedError'
                  ? 'Camera access denied — gesture control is unavailable.'
                  : `Gesture control failed to start: ${err?.message ?? err}`,
              )
          })
      }
    }

    registerActions({ nextVoice, toggleHands, start: () => void powerOn() })

    const onKey = (e: KeyboardEvent) => {
      if (!lock.isOpen()) return
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if ((e.target as HTMLElement)?.isContentEditable) return

      // F flips between the command centre and the full-screen core.
      if (e.key === 'f' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        const s = store.getState()
        s.setView(s.view === 'core' ? 'command' : 'core')
        return
      }

      // V auditions the next British voice installed on this machine. Which
      // ones exist varies per Mac, so hearing them beats trusting a ranking.
      // Bare V only — ⌘V and ⌃V are paste, and swallowing those was rude.
      if (
        e.key === 'v' &&
        !e.repeat &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault()
        nextVoice()
        return
      }

      // G puts the camera on and starts tracking hands. Off by default and
      // never implicit: a webcam that turns itself on because an interface
      // thought it might be useful is not a trade anyone agreed to.
      if (e.key === 'g' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        toggleHands()
        return
      }

      // T speaks a fixed line, bypassing the wake word, the recogniser and the
      // model entirely. When "I can't hear him" is the report, this is the one
      // keypress that separates a broken voice engine from a broken voice loop
      // — and it prints the verdict rather than making you infer it.
      if (e.key === 't' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        silence()
        const t = createSpeaker()
        speaker.current = t
        t.say('Audio test. If you can hear this, speech output is working.')
        void t.end().then(() => {
          const d = (window as unknown as Record<string, Record<string, unknown>>).__tts
          console.info('[merv] audio test →', d)
          if (d && d.started === 0 && d.rescued === 0) {
            store.getState().setError(
              `No sound produced. engine=${d.engine} voice=${d.voice} error=${d.lastError || 'none'}`,
            )
          }
        })
        return
      }

      // Escape stands the whole thing down — the one thing the old build had
      // no key for at all.
      if (e.key === 'Escape') {
        e.preventDefault()
        if (store.getState().phase !== 'offline') goDormant()
        return
      }

      // Space starts a turn without the wake word. Worth using while filming so
      // a missed wake word doesn't cost a take.
      if (e.code !== 'Space' || e.repeat) return
      e.preventDefault()

      const phase = store.getState().phase
      if (phase === 'offline') {
        void powerOn()
      } else if (phase === 'boot') {
        /* ignore — the boot sequence owns the phase until it finishes */
      } else if (
        phase === 'thinking' ||
        phase === 'tooling' ||
        phase === 'speaking'
      ) {
        onSpeechStart()
        listen(AWAIT_SPEECH_MS)
      } else {
        onWake('')
      }
    }
    window.addEventListener('keydown', onKey)

    // The desktop app powers him on at launch (see AUTOSTART in config.ts).
    // At login the bridge or the audio device can still be coming up, so a
    // failed start is retried a few times rather than leaving the INITIALISE
    // button for someone who expected MERV to simply be on.
    let autoTimer: ReturnType<typeof setTimeout> | undefined
    if (AUTOSTART) {
      let tries = 0
      const attempt = async () => {
        await powerOn()
        if (store.getState().phase === 'offline' && ++tries < 5) {
          autoTimer = setTimeout(() => void attempt(), 3000)
        }
      }
      // Not before the lock screen has let the person in.
      void lock.whenOpen.then(attempt)
    }

    return () => {
      clearTimeout(autoTimer)
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      clearIdle()
      if (voicePoll.current) clearInterval(voicePoll.current)
      voice.current?.stop()
      speaker.current?.cancel()
      // The camera must not outlive the page that turned it on.
      hands.disableHands()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      {view === 'core' ? (
        <>
          <Scene />
          <Hud />
          <button className="core-back" onClick={() => store.getState().setView('command')}>
            ‹ COMMAND CENTER <kbd>F</kbd>
          </button>
        </>
      ) : (
        <>
          <Nexus />
          <Hud embedded />
        </>
      )}
      <Boot />
      <Diagnostics />
      <MailConfirm />
      <Ignition onStart={() => void powerOn()} />
      {(lock.gate.mode === 'unlock' || lock.gate.mode === 'setup' || lock.gate.mode === 'manage') &&
        lock.gate.status && (
          <LockScreen
            mode={lock.gate.mode}
            status={lock.gate.status}
            onOpen={lock.open}
            onClose={() => lock.open()}
          />
        )}
    </>
  )
}
