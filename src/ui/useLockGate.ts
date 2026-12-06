import { useCallback, useEffect, useRef, useState } from 'react'
import { IS_DESKTOP_APP } from '../config'
import { lockNow, lockStatus, touch, type LockStatus } from '../lib/lock'
import { useStore } from '../store'
import type { LockMode } from './LockScreen'

/**
 * Whether MERV may start, and the lock screen when it may not.
 *
 * At load it asks the bridge: locked → the unlock screen; no code yet in the
 * desktop app → first-time setup; otherwise open. `whenOpen` is a promise the
 * start-up waits on, so the boot show, the microphone and the brain only begin
 * once the person is let in.
 *
 * While open it keeps the idle lock fed (touch on input and on talking), and
 * checks every 20 s whether the bridge has locked; if so, it reloads into the
 * lock screen, which is the simplest way to be sure nothing of the running
 * session (microphone, brain, panels) carries on behind it.
 */

export type Gate = {
  mode: LockMode | 'checking' | 'open'
  status: LockStatus | null
}

/** Reload, skipping the boot show if this was the desktop app's own start. */
function reloadLocked() {
  const url = new URL(location.href)
  if (url.searchParams.has('autostart')) url.searchParams.set('quiet', '')
  location.replace(url)
}

export function useLockGate() {
  const [gate, setGate] = useState<Gate>({ mode: 'checking', status: null })
  const openRef = useRef(false)
  // Made once: a new Promise per render would hand its resolver to `release`
  // while the ref kept the first one, and the start-up would wait for ever.
  const release = useRef<() => void>(() => {})
  const whenOpen = useRef<Promise<void> | null>(null)
  if (!whenOpen.current) whenOpen.current = new Promise<void>((r) => (release.current = r))

  const open = useCallback((status?: LockStatus | null) => {
    openRef.current = true
    setGate((g) => ({ mode: 'open', status: status ?? g.status }))
    release.current()
  }, [])

  // First look. The bridge may still be starting, so keep asking for a while.
  useEffect(() => {
    let stop = false
    void (async () => {
      let status: LockStatus | null = null
      for (let i = 0; i < 40 && !stop && !status; i++) {
        status = await lockStatus()
        if (!status) await new Promise((r) => setTimeout(r, 500))
      }
      if (stop) return
      if (status?.enabled && status.locked) setGate({ mode: 'unlock', status })
      else if (status && !status.enabled && IS_DESKTOP_APP) setGate({ mode: 'setup', status })
      else open(status)
    })()
    return () => {
      stop = true
    }
  }, [open])

  // While open: feed the idle timer, watch for the bridge locking.
  useEffect(() => {
    if (gate.mode !== 'open' || !gate.status?.enabled) return
    const onInput = () => touch()
    window.addEventListener('keydown', onInput)
    window.addEventListener('pointerdown', onInput)
    const unsub = useStore.subscribe((s, prev) => {
      if (s.phase !== prev.phase && s.phase !== 'dormant' && s.phase !== 'offline') touch()
    })
    const poll = setInterval(async () => {
      const s = await lockStatus()
      if (s?.locked) reloadLocked()
    }, 20_000)
    return () => {
      window.removeEventListener('keydown', onInput)
      window.removeEventListener('pointerdown', onInput)
      unsub()
      clearInterval(poll)
    }
  }, [gate.mode, gate.status?.enabled])

  // The desktop tray's "Lock now" and "Lock settings…" (desktop/main.cjs).
  useEffect(() => {
    const onLockNow = async () => {
      if (!gate.status?.enabled) return setGate((g) => ({ ...g, mode: 'setup' }))
      await lockNow().catch(() => {})
      reloadLocked()
    }
    const onSettings = async () => {
      if (!openRef.current) return
      const status = await lockStatus()
      if (!status) return
      setGate({ mode: status.enabled ? 'manage' : 'setup', status })
    }
    window.addEventListener('merv:lock-now', onLockNow)
    window.addEventListener('merv:lock-settings', onSettings)
    return () => {
      window.removeEventListener('merv:lock-now', onLockNow)
      window.removeEventListener('merv:lock-settings', onSettings)
    }
  }, [gate.status?.enabled])

  return { gate, open, whenOpen: whenOpen.current, isOpen: () => openRef.current }
}
