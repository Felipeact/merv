import { useMemo, useState } from 'react'
import { Brain, Cloud, GitBranch, HardDrive, Plus, Search, Tag, Trash2 } from 'lucide-react'
import { useStore } from '../../../../store'
import { api, type Memory } from '../../../../lib/dash'
import { mono, raj } from '../../theme'
import { os } from '../api'
import { launch } from '../registry'
import { Bar, Btn, Empty, Err, useLoad } from '../ui'

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })

/**
 * Everything MERV remembers, as a timeline: search it, filter by tag, add
 * to it, forget. The sync line says where it is kept: on this MERV, and in
 * the git backup when Cloud Sync is set up.
 */
export default function MemoryApp() {
  // The whole list (the dashboard's poll carries only the newest few),
  // fetched again whenever the count changes.
  const count = useStore((s) => s.dash?.memoryCount ?? 0)
  const store = useLoad(() => api.searchMemory(''), [count])
  const all: Memory[] = store.data ?? []
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<typeof all | null>(null)
  const [tag, setTag] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [tags, setTags] = useState('')
  const [error, setError] = useState<string | null>(null)
  const sync = useLoad(() => os.sync(), [])

  const list = (hits ?? all).filter((m) => !tag || m.tags.includes(tag))
  const tagCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const x of all) for (const t of x.tags) m.set(t, (m.get(t) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24)
  }, [all])
  const groups = useMemo(() => {
    const g = new Map<string, typeof list>()
    for (const m of [...list].sort((a, b) => b.at.localeCompare(a.at))) {
      const k = day(m.at)
      g.set(k, [...(g.get(k) ?? []), m])
    }
    return [...g.entries()]
  }, [list])

  async function search(v: string) {
    setQ(v)
    if (!v.trim()) return setHits(null)
    try {
      setHits(await api.searchMemory(v.trim()))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function add() {
    if (!text.trim()) return
    try {
      await api.remember(text.trim(), tags.split(',').map((t) => t.trim()).filter(Boolean))
      setText('')
      setTags('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const s = sync.data
  return (
    <div className="ap-split">
      <div className="ap-col">
        <Bar>
          <label className="ap-search">
            <Search size={13} />
            <input value={q} onChange={(e) => void search(e.target.value)} placeholder="Search memories…" style={{ ...raj }} />
          </label>
          <span className="me-sync" style={{ ...mono }} title="Where memories are kept">
            <HardDrive size={11} /> LOCAL ✓
            <GitBranch size={11} /> {s?.configured ? (s.last ? `GIT ${new Date(s.last.at).toLocaleDateString()}` : 'GIT · NOT YET') : 'GIT OFF'}
            <Cloud size={11} />
            <button onClick={() => launch('sync')}>SYNC</button>
          </span>
        </Bar>
        <Err text={error} />
        <div className="me-tags">
          <button className={!tag ? 'on' : ''} onClick={() => setTag(null)} style={{ ...mono }}>
            ALL {all.length}
          </button>
          {tagCounts.map(([t, n]) => (
            <button key={t} className={tag === t ? 'on' : ''} onClick={() => setTag(tag === t ? null : t)} style={{ ...mono }}>
              <Tag size={9} /> {t} {n}
            </button>
          ))}
        </div>
        <div className="me-timeline">
          {list.length === 0 && <Empty icon={<Brain size={28} />} title={q ? 'Nothing matches' : 'No memories yet'} sub="SAY “REMEMBER THAT…” OR ADD ONE HERE" />}
          {groups.map(([d, items]) => (
            <section key={d}>
              <h4 style={{ ...mono }}>{d}</h4>
              {items.map((m) => (
                <div key={m.id} className="me-item">
                  <i />
                  <div>
                    <p style={{ ...raj }}>{m.text}</p>
                    <span style={{ ...mono }}>
                      {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {m.tags.map((t) => (
                        <em key={t}>#{t}</em>
                      ))}
                    </span>
                  </div>
                  <button onClick={() => confirm('Forget this?') && void api.forget(m.id)} aria-label="Forget">
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
      <aside className="ap-side">
        <div className="ap-label" style={{ ...mono }}>ADD A MEMORY</div>
        <textarea className="ap-textarea" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Something MERV should remember…" />
        <input className="ap-input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags, separated by commas" />
        <Btn onClick={() => void add()} disabled={!text.trim()}>
          <Plus size={13} /> REMEMBER
        </Btn>
        <div className="ap-label" style={{ ...mono }}>KEPT</div>
        <small style={{ ...raj, opacity: 0.7, lineHeight: 1.5 }}>
          On this MERV{s?.configured ? `, and backed up to ${s.remote}` : '. Set a Git URL in the Vault and use Cloud Sync to keep a copy elsewhere.'}
        </small>
      </aside>
    </div>
  )
}
