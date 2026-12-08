import { Component, Suspense, useEffect, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore, type View } from '../../../store'
import { AgentsView, CalendarView, ConversationsView, IntelView, KnowledgeView, TasksView, ToolsView, WorkflowsView, MemoryView } from '../../dash/Views'
import { NetworkView } from '../../dash/NetworkView'
import { openOverlay, useOverlay } from '../overlay'
import { mono } from '../theme'
import { appById, APPS, launch } from './registry'
import { Spin } from './ui'
import { Window } from './Window'
import { useWM } from './wm'
import './chronos'

const PAGES: Partial<Record<View, ReactNode>> = {
  agents: <AgentsView />,
  tasks: <TasksView />,
  calendar: <CalendarView />,
  memory: <MemoryView />,
  conversations: <ConversationsView />,
  knowledge: <KnowledgeView />,
  tools: <ToolsView />,
  workflows: <WorkflowsView />,
  network: <NetworkView />,
  intel: <IntelView />,
}

/** One app failing to load or crashing takes its own window down, not MERV. */
class Guard extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(e: Error) {
    return { error: e.message }
  }
  render() {
    if (this.state.error)
      return (
        <div className="ap-empty">
          <b>This app stopped.</b>
          <small style={{ ...mono }}>{this.state.error}</small>
        </div>
      )
    return this.props.children
  }
}

/**
 * The open windows, and the minimised ones as chips above the dock. MERV's
 * pages asked for by name ("show my tasks") open as windows too.
 */
export function Desktop({ phone }: { phone: boolean }) {
  const wins = useWM((s) => s.wins)
  const view = useStore((s) => s.view)
  const overlay = useOverlay((s) => s.open)

  // The old way of asking for a page (the HUD, MERV's own tools): a window now.
  useEffect(() => {
    if (view === 'command' || view === 'core') return
    const app = APPS.find((a) => a.page === view) ?? appById(view)
    if (app) useWM.getState().open(app.id, undefined, app.size)
    useStore.getState().setView('command')
  }, [view])

  // MERV opening (or closing) an app by voice: ui_open_app.
  useEffect(() => {
    const on = (e: Event) => {
      const { app, arg } = (e as CustomEvent).detail as { app: string; arg: string }
      if (app === 'apps') return openOverlay('apps')
      if (app === 'close') {
        const id = APPS.find((a) => a.id === arg || a.name.toLowerCase() === String(arg).toLowerCase())?.id
        if (id) useWM.getState().close(id)
        else useWM.getState().closeTop()
        return
      }
      const a = appById(app)
      if (a) launch(a, arg || undefined)
    }
    window.addEventListener('merv:app', on)
    return () => window.removeEventListener('merv:app', on)
  }, [])

  // Escape closes the window on top, unless an overlay has it.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useOverlay.getState().open) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('.xterm')) return
      if (useWM.getState().closeTop()) {
        e.stopPropagation()
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [])

  const minimised = wins.filter((w) => w.min)
  return (
    <>
      <AnimatePresence>
        {wins
          .filter((w) => !w.min)
          .map((w) => {
            const app = appById(w.id)
            if (!app) return null
            const App = app.app
            return (
              <Window key={w.id} win={w} title={app.name.toUpperCase()} icon={<app.icon size={15} />} color={app.color} phone={phone}>
                <Guard>
                  <Suspense fallback={<Spin label="LOADING" />}>
                    {App ? <App arg={w.arg} rev={w.rev} /> : app.page ? <div className="nx-page nx-win-page">{PAGES[app.page]}</div> : null}
                  </Suspense>
                </Guard>
              </Window>
            )
          })}
      </AnimatePresence>
      {minimised.length > 0 && !overlay && (
        <div className="nx-tray">
          {minimised.map((w) => {
            const app = appById(w.id)
            if (!app) return null
            return (
              <motion.button
                key={w.id}
                className="nx-tray-chip"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                onClick={() => useWM.getState().open(w.id)}
                style={{ ['--ac' as string]: app.color }}
              >
                <app.icon size={13} style={{ color: app.color }} />
                <span style={{ ...mono }}>{app.name}</span>
              </motion.button>
            )
          })}
        </div>
      )}
    </>
  )
}
