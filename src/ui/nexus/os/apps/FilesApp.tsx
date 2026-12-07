import { useRef, useState } from 'react'
import { ChevronRight, Download, File, FileText, Film, Folder, FolderPlus, Image, Music, Pencil, RefreshCw, Save, Trash2, Upload } from 'lucide-react'
import { mono, raj } from '../../theme'
import { fmtBytes, os, type FileItem } from '../api'
import { Bar, Btn, Empty, Err, Spin, useLoad } from '../ui'
import { notify } from '../../data'

const kind = (n: string) =>
  /\.(png|jpe?g|gif|webp)$/i.test(n) ? 'image' : /\.(mp4|webm|mov)$/i.test(n) ? 'video' : /\.(mp3|wav|ogg|m4a)$/i.test(n) ? 'audio' : /\.pdf$/i.test(n) ? 'pdf' : /\.(txt|md|markdown|json|csv|log|ya?ml|toml|ini|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|sh|sql|go|rs|java|c|h|cpp)$/i.test(n) ? 'text' : 'other'

function Icon({ it }: { it: FileItem }) {
  if (it.dir) return <Folder size={16} style={{ color: '#f59e0b' }} />
  const k = kind(it.name)
  const C = k === 'image' ? Image : k === 'video' ? Film : k === 'audio' ? Music : k === 'text' ? FileText : File
  return <C size={16} style={{ color: k === 'image' ? '#ec4899' : k === 'video' ? '#f59e0b' : k === 'audio' ? '#22c55e' : '#00f5ff' }} />
}

/**
 * MERV's files: his workspace and the folders named in MERV_FILE_ROOTS.
 * Browse, preview pictures, video, sound and text, edit text, upload by
 * dropping, download, rename, delete. Nothing outside those folders.
 */
export default function FilesApp() {
  const roots = useLoad(() => os.roots(), [])
  const [root, setRoot] = useState(0)
  const [path, setPath] = useState('')
  const list = useLoad(() => os.list(root, path), [root, path])
  const [sel, setSel] = useState<FileItem | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const pick = useRef<HTMLInputElement>(null)

  const join = (n: string) => (path ? `${path}/${n}` : n)
  const crumbs = path ? path.split('/') : []

  async function open(it: FileItem) {
    if (it.dir) {
      setPath(join(it.name))
      setSel(null)
      return
    }
    setSel(it)
    setText(null)
    setDirty(false)
    if (kind(it.name) === 'text' && it.size < 2_000_000) {
      try {
        setText((await os.text(root, join(it.name))).text)
      } catch (e) {
        setError((e as Error).message)
      }
    }
  }

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null)
    setBusy(true)
    try {
      await fn()
      if (done) notify({ type: 'success', title: 'Files', message: done })
      list.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function upload(files: FileList | File[]) {
    for (const f of Array.from(files)) {
      await act(() => os.upload(root, join(f.name), f), `Uploaded ${f.name}`)
    }
  }

  if (roots.loading && !roots.data) return <Spin label="OPENING" />
  const items = list.data?.items ?? []

  return (
    <div
      className={`ap-split files ${drag ? 'drop' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (e.dataTransfer.files.length) void upload(e.dataTransfer.files)
      }}
    >
      <div className="ap-col">
        <Bar>
          {(roots.data?.roots.length ?? 0) > 1 && (
            <select value={root} onChange={(e) => (setRoot(Number(e.target.value)), setPath(''), setSel(null))} style={{ ...raj }}>
              {roots.data?.roots.map((r) => (
                <option key={r.i} value={r.i}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
          <nav className="fi-crumbs" style={{ ...mono }}>
            <button onClick={() => (setPath(''), setSel(null))}>{roots.data?.roots[root]?.name ?? 'files'}</button>
            {crumbs.map((c, i) => (
              <span key={i}>
                <ChevronRight size={11} />
                <button onClick={() => (setPath(crumbs.slice(0, i + 1).join('/')), setSel(null))}>{c}</button>
              </span>
            ))}
          </nav>
          <span style={{ flex: 1 }} />
          <Btn small tone="ghost" title="New folder" onClick={() => {
            const n = prompt('Folder name')
            if (n?.trim()) void act(() => os.fileOp(root, join(n.trim()), 'mkdir'))
          }}>
            <FolderPlus size={13} />
          </Btn>
          <Btn small tone="ghost" title="Upload" onClick={() => pick.current?.click()} disabled={busy}>
            <Upload size={13} />
          </Btn>
          <Btn small tone="ghost" title="Refresh" onClick={list.reload}>
            <RefreshCw size={13} />
          </Btn>
          <input ref={pick} type="file" multiple hidden onChange={(e) => e.target.files && void upload(e.target.files)} />
        </Bar>
        <Err text={error ?? list.error ?? roots.error} />
        <div className="fi-list">
          {list.loading && !list.data && <Spin />}
          {!list.loading && items.length === 0 && <Empty icon={<Folder size={28} />} title="Empty folder" sub="DROP FILES HERE TO UPLOAD" />}
          {items.map((it) => (
            <button key={it.name} className={`fi-row ${sel?.name === it.name ? 'on' : ''}`} onClick={() => void open(it)} onDoubleClick={() => !it.dir && window.open(os.raw(root, join(it.name)), '_blank')}>
              <Icon it={it} />
              <span className="fi-name" style={{ ...raj }}>{it.name}</span>
              <span className="fi-size" style={{ ...mono }}>{it.dir ? '' : fmtBytes(it.size)}</span>
              <span className="fi-date" style={{ ...mono }}>{new Date(it.modified).toLocaleDateString()}</span>
            </button>
          ))}
        </div>
      </div>
      <aside className="ap-side fi-preview">
        {!sel && <Empty icon={<File size={26} />} title="Pick a file" sub="PREVIEW · EDIT · DOWNLOAD" />}
        {sel && (
          <>
            <div className="fi-head">
              <Icon it={sel} />
              <b style={{ ...raj }}>{sel.name}</b>
            </div>
            <small style={{ ...mono, opacity: 0.6 }}>
              {fmtBytes(sel.size)} · {new Date(sel.modified).toLocaleString()}
            </small>
            <div className="fi-view">
              {kind(sel.name) === 'image' && <img src={os.raw(root, join(sel.name))} alt={sel.name} />}
              {kind(sel.name) === 'video' && <video src={os.raw(root, join(sel.name))} controls />}
              {kind(sel.name) === 'audio' && <audio src={os.raw(root, join(sel.name))} controls />}
              {kind(sel.name) === 'pdf' && <small style={{ ...mono, opacity: 0.6 }}>PDF · DOWNLOAD TO READ IT</small>}
              {text !== null && (
                <textarea
                  className="fi-text"
                  value={text}
                  spellCheck={false}
                  onChange={(e) => {
                    setText(e.target.value)
                    setDirty(true)
                  }}
                />
              )}
            </div>
            <div className="ap-row">
              {dirty && text !== null && (
                <Btn small tone="green" onClick={() => void act(() => os.fileOp(root, join(sel.name), 'write', { text }), 'Saved').then(() => setDirty(false))}>
                  <Save size={12} /> SAVE
                </Btn>
              )}
              <a className="ap-btn small cyan" href={os.raw(root, join(sel.name), true)} download={sel.name}>
                <Download size={12} /> DOWNLOAD
              </a>
              <Btn small tone="ghost" onClick={() => {
                const n = prompt('New name', sel.name)
                if (n && n.trim() && n !== sel.name) void act(() => os.fileOp(root, join(sel.name), 'rename', { to: n.trim() })).then(() => setSel(null))
              }}>
                <Pencil size={12} /> RENAME
              </Btn>
              <Btn small tone="red" onClick={() => {
                if (confirm(`Delete ${sel.name}?`)) void act(() => os.fileOp(root, join(sel.name), 'delete'), `Deleted ${sel.name}`).then(() => setSel(null))
              }}>
                <Trash2 size={12} /> DELETE
              </Btn>
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
