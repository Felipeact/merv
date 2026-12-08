import { useEffect, useRef, useState } from 'react'
import { os, type WebAct } from '../api'
import { Spin } from '../ui'

/**
 * A page with its scripts running, in the browser on MERV Core
 * (bridge/webview.mjs). What shows here is a picture of it; clicks, scrolling
 * and typing are sent back. The page never runs in this window, so nothing on
 * it can reach MERV.
 */
const KEYS = new Set([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown',
])

export default function ScriptView({ url, onUrl, onTitle, onError }: { url: string; onUrl: (u: string) => void; onTitle: (t: string) => void; onError: (e: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const [shot, setShot] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const session = useRef<string | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const typed = useRef('')
  const typeTimer = useRef<number | null>(null)
  const scrolled = useRef(0)
  const scrollTimer = useRef<number | null>(null)

  useEffect(() => {
    let gone = false
    const el = box.current
    const width = Math.round(el?.clientWidth ?? 1200)
    const height = Math.round(el?.clientHeight ?? 800)
    setBusy(true)
    setShot(null)
    onError(null)
    os.webOpen(url, width, height)
      .then((r) => {
        if (gone) {
          void os.webClose(r.id)
          return
        }
        session.current = r.id
        setShot(r.shot)
        onTitle(r.title)
        if (r.url !== url) onUrl(r.url)
        el?.focus()
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => !gone && setBusy(false))
    return () => {
      gone = true
      if (session.current) void os.webClose(session.current)
      session.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  /** One action at a time, in order; each answers with the page as it is now. */
  function send(act: WebAct) {
    const id = session.current
    if (!id) return
    setBusy(true)
    queue.current = queue.current
      .then(() => os.webAct(id, act))
      .then((r) => {
        if (session.current !== id) return
        setShot(r.shot)
        onTitle(r.title)
        onUrl(r.url)
        onError(null)
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false))
  }

  function flushTyping() {
    if (typeTimer.current) window.clearTimeout(typeTimer.current)
    typeTimer.current = null
    if (typed.current) send({ type: 'type', text: typed.current })
    typed.current = ''
  }

  return (
    <div
      ref={box}
      className="web-frame web-script"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return
        if (e.key.length === 1) {
          e.preventDefault()
          typed.current += e.key
          if (typeTimer.current) window.clearTimeout(typeTimer.current)
          typeTimer.current = window.setTimeout(flushTyping, 250)
        } else if (KEYS.has(e.key)) {
          e.preventDefault()
          flushTyping()
          send({ type: 'key', key: e.key })
        }
      }}
      onPaste={(e) => {
        const text = e.clipboardData.getData('text/plain')
        if (!text) return
        e.preventDefault()
        flushTyping()
        send({ type: 'type', text: text.slice(0, 2000) })
      }}
      onWheel={(e) => {
        scrolled.current += e.deltaY
        if (scrollTimer.current) return
        scrollTimer.current = window.setTimeout(() => {
          scrollTimer.current = null
          const dy = Math.round(scrolled.current)
          scrolled.current = 0
          if (dy) send({ type: 'scroll', dy })
        }, 200)
      }}
    >
      {shot && (
        <img
          ref={img}
          src={shot}
          alt=""
          draggable={false}
          onClick={(e) => {
            const r = img.current?.getBoundingClientRect()
            if (!r || !img.current?.naturalWidth) return
            flushTyping()
            box.current?.focus()
            send({
              type: 'click',
              x: Math.round(((e.clientX - r.left) / r.width) * img.current.naturalWidth),
              y: Math.round(((e.clientY - r.top) / r.height) * img.current.naturalHeight),
            })
          }}
        />
      )}
      {busy && !shot && <Spin label="OPENING ON MERV CORE" />}
      {busy && shot && <span className="web-load web-script-busy" />}
    </div>
  )
}
