import { useState } from 'react'
import { Cloud, CloudOff, GitBranch, HardDrive, KeyRound, RefreshCw } from 'lucide-react'
import { mono, orb, raj } from '../../theme'
import { os } from '../api'
import { Btn, Err, Spin, useLoad } from '../ui'
import { launch } from '../registry'

/**
 * Backs MERV's tasks, schedule, memories, workflows and profile up to a git
 * repository you own. The address lives in the Vault (it may hold a token).
 */
export default function SyncApp() {
  const s = useLoad(() => os.sync())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function now() {
    setBusy(true)
    setError(null)
    try {
      const r = await os.syncNow()
      s.setData(r)
      if (r.error) setError(r.error)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (s.loading && !s.data) return <Spin label="CHECKING" />
  const d = s.data
  const when = d?.last ? new Date(d.last.at) : null
  return (
    <div className="ap-col pad sy">
      <div className={`sy-orb ${d?.configured ? 'ok' : ''} ${busy ? 'busy' : ''}`}>{d?.configured ? <Cloud size={42} /> : <CloudOff size={42} />}</div>
      <b className="sy-title" style={{ ...orb }}>
        {busy ? 'SYNCING…' : d?.configured ? 'GIT SYNC READY' : 'NOT SET UP'}
      </b>
      <Err text={error ?? s.error} />
      <div className="sy-rows">
        <div>
          <HardDrive size={14} />
          <span style={{ ...raj }}>On this computer</span>
          <b style={{ ...mono }}>ALWAYS</b>
        </div>
        <div>
          <GitBranch size={14} />
          <span style={{ ...raj }}>Git repository</span>
          <b style={{ ...mono }}>{d?.remote ?? '—'}</b>
        </div>
        <div>
          <RefreshCw size={14} />
          <span style={{ ...raj }}>Last sync</span>
          <b style={{ ...mono }}>{when ? when.toLocaleString() : 'NEVER'}</b>
        </div>
        {d?.last && (
          <div>
            <span />
            <span style={{ ...raj }}>{d.last.changed ? `Saved ${d.last.files.length} files` : 'Nothing had changed'}</span>
            <b style={{ ...mono }}>{d.last.commit.slice(0, 8)}</b>
          </div>
        )}
      </div>
      {d?.configured ? (
        <Btn onClick={() => void now()} disabled={busy}>
          <RefreshCw size={14} className={busy ? 'ap-rot' : ''} /> SYNC NOW
        </Btn>
      ) : (
        <>
          <p className="ap-note" style={{ ...raj }}>
            Make an empty <b>private</b> repository (GitHub, GitLab, your own server), then put its address in the Vault as <b>Git sync URL</b>. For HTTPS, include a token with write access, like{' '}
            <code>https://TOKEN@github.com/you/merv-backup.git</code>. The address is encrypted and never shown again.
          </p>
          <Btn tone="purple" onClick={() => launch('vault')}>
            <KeyRound size={14} /> OPEN VAULT
          </Btn>
          <Btn tone="ghost" small onClick={() => s.reload()}>
            CHECK AGAIN
          </Btn>
        </>
      )}
    </div>
  )
}
