/**
 * The conversation lives in App, but buttons all over the dashboard need to
 * start it: "Talk to MERV", the search box, quick commands, workflows. App
 * registers its handlers here once; everything else calls through.
 */

type Actions = {
  /** Send text to MERV as if it had been spoken. */
  say: (text: string) => void
  /** Open the microphone, as if the wake word had been heard. */
  talk: () => void
  /** Stop talking and stand down. */
  standDown: () => void
  /** Power MERV on from offline, as the INITIALISE button does. */
  start: () => void
  /** Turn the camera and hand tracking on or off (G). */
  toggleHands: () => void
  /** Audition the next speech voice (V). */
  nextVoice: () => void
}

const noop = () => {}
const actions: Actions = { say: noop, talk: noop, standDown: noop, start: noop, toggleHands: noop, nextVoice: noop }

export function registerActions(a: Partial<Actions>) {
  Object.assign(actions, a)
}

export const say = (text: string) => actions.say(text)
export const talk = () => actions.talk()
export const standDown = () => actions.standDown()
export const start = () => actions.start()
export const toggleHands = () => actions.toggleHands()
export const nextVoice = () => actions.nextVoice()
