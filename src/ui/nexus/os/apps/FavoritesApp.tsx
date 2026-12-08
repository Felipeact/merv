import { Reorder } from 'framer-motion'
import { Globe, GripVertical, Pin, PinOff, RotateCcw, Star, Trash2 } from 'lucide-react'
import { mono, raj } from '../../theme'
import { APPS, DOCK_DEFAULT, appById, launch, useFavs } from '../registry'
import { Btn, Empty } from '../ui'

/** The dock's apps and order, and the pages saved in MervWeb. */
export default function FavoritesApp() {
  const { dock, setDock, toggleDock, bookmarks, toggleBookmark } = useFavs()
  const rest = APPS.filter((a) => !dock.includes(a.id))
  return (
    <div className="ap-col pad fv">
      <div className="ap-row">
        <span className="ap-label" style={{ ...mono }}>
          DOCK · DRAG TO REORDER · {dock.length}/12
        </span>
        <span style={{ flex: 1 }} />
        <Btn small tone="ghost" onClick={() => setDock(DOCK_DEFAULT)}>
          <RotateCcw size={12} /> DEFAULT
        </Btn>
      </div>
      <Reorder.Group axis="y" values={dock} onReorder={setDock} className="fv-dock">
        {dock.map((id) => {
          const a = appById(id)
          if (!a) return null
          return (
            <Reorder.Item key={id} value={id} className="fv-row" style={{ ['--c' as string]: a.color }}>
              <GripVertical size={14} className="fv-grip" />
              <span className="fv-icon">
                <a.icon size={15} />
              </span>
              <b style={{ ...raj }}>{a.name}</b>
              <small style={{ ...raj }}>{a.about}</small>
              <button onClick={() => toggleDock(id)} aria-label={`Unpin ${a.name}`}>
                <PinOff size={13} />
              </button>
            </Reorder.Item>
          )
        })}
      </Reorder.Group>

      <span className="ap-label" style={{ ...mono }}>
        ADD TO THE DOCK
      </span>
      <div className="fv-add">
        {rest.map((a) => (
          <button key={a.id} disabled={dock.length >= 12} onClick={() => toggleDock(a.id)} style={{ ['--c' as string]: a.color, ...raj }}>
            <a.icon size={13} /> {a.name} <Pin size={11} />
          </button>
        ))}
      </div>

      <span className="ap-label" style={{ ...mono }}>
        SAVED PAGES
      </span>
      {bookmarks.length === 0 ? (
        <Empty icon={<Star size={20} />} title="No saved pages" sub="Press the star in MervWeb to keep a page here." />
      ) : (
        <div className="fv-marks">
          {bookmarks.map((b) => (
            <div key={b.url} className="fv-mark">
              <Globe size={13} />
              <button className="fv-open" onClick={() => launch('web', b.url)} style={{ ...raj }}>
                <b>{b.title || b.url}</b>
                <small style={{ ...mono }}>{b.url.replace(/^https?:\/\//, '').slice(0, 60)}</small>
              </button>
              <button onClick={() => toggleBookmark(b)} aria-label="Remove">
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
