import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Pin, PinOff, Search } from 'lucide-react'
import { CloseBtn, useEscape } from '../Overlays'
import { openOverlay, useOverlay } from '../overlay'
import { mono, orb, raj, rgb } from '../theme'
import { APPS, launch, useFavs, type Cat } from './registry'

const CATS: ('All' | Cat)[] = ['All', 'System', 'AI', 'Media', 'Comms', 'Tools']

/**
 * Every app, by category, swiped up from the dock. Tap opens; the pin puts it
 * on the dock (or takes it off), where it can be dragged into order.
 */
export function Launcher() {
  const open = useOverlay((s) => s.open === 'apps')
  const close = () => openOverlay(null)
  const [cat, setCat] = useState<'All' | Cat>('All')
  const [q, setQ] = useState('')
  const dock = useFavs((s) => s.dock)
  const toggleDock = useFavs((s) => s.toggleDock)
  useEscape(open, close)
  const words = q.trim().toLowerCase()
  const list = APPS.filter((a) => (cat === 'All' || a.cat === cat) && (!words || `${a.name} ${a.about}`.toLowerCase().includes(words)))

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="nx-overlay nx-apps"
          style={{ zIndex: 150 }}
          initial={{ opacity: 0, y: 40 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 40 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          drag="y"
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.4 }}
          onDragEnd={(_, i) => i.offset.y > 120 && close()}
        >
          <div className="nx-apps-head">
            <div>
              <h2 style={{ ...orb }}>APP LAUNCHER</h2>
              <p style={{ ...mono }}>{APPS.length} MERV MODULES · PIN TO ADD TO THE DOCK</p>
            </div>
            <label className="nx-apps-search">
              <Search size={14} />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an app…" style={{ ...raj }} />
            </label>
            <CloseBtn onClick={close} />
          </div>
          <div className="nx-apps-cats">
            {CATS.map((c) => (
              <motion.button key={c} whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={() => setCat(c)} className={`nx-cat ${cat === c ? 'on' : ''}`}>
                {c.toUpperCase()}
              </motion.button>
            ))}
          </div>
          <div className="nx-apps-grid" onPointerDown={(e) => e.stopPropagation()}>
            <AnimatePresence mode="popLayout">
              {list.map((a, i) => {
                const pinned = dock.includes(a.id)
                return (
                  <motion.div
                    key={a.id}
                    layout
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    transition={{ duration: 0.2, delay: Math.min(i, 20) * 0.02 }}
                    className="nx-app-wrap"
                  >
                    <motion.button
                      whileHover={{ scale: 1.08, y: -4 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={() => launch(a)}
                      className="nx-app"
                      title={a.about}
                      style={{ ['--ac' as string]: a.color, ['--ac-rgb' as string]: rgb(a.color) }}
                    >
                      <span className="nx-app-icon">
                        <a.icon size={28} style={{ color: a.color }} />
                      </span>
                      <span style={{ ...raj }}>{a.name}</span>
                    </motion.button>
                    <button className={`nx-app-pin ${pinned ? 'on' : ''}`} onClick={() => toggleDock(a.id)} aria-label={pinned ? `Take ${a.name} off the dock` : `Pin ${a.name} to the dock`}>
                      {pinned ? <PinOff size={11} /> : <Pin size={11} />}
                    </button>
                  </motion.div>
                )
              })}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
