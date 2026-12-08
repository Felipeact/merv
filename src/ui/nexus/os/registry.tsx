import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import {
  Activity, Bell, BookOpen, Bot, Brain, CalendarDays, Clock, Cloud, CloudSun, Code2, Eye, FolderOpen, Globe, Hand, HardDrive,
  KeyRound, ListChecks, Mail, Map as MapIcon, MessagesSquare, MessageCircle, Music, Network, Orbit, Power, Scan, ScanSearch,
  Settings as Gear, Shield, Star, Terminal, Video, Workflow, Wrench, type LucideIcon,
} from 'lucide-react'
import { create } from 'zustand'
import { useStore, type View } from '../../../store'
import { C } from '../theme'
import { openOverlay, type Overlay } from '../overlay'
import { defaultSizes, openApp } from './wm'

export type Cat = 'System' | 'AI' | 'Media' | 'Comms' | 'Tools'
export type AppProps = { arg?: unknown; rev: number }

export type AppDef = {
  id: string
  name: string
  icon: LucideIcon
  color: string
  cat: Cat
  /** What it does, for the launcher and for MERV. */
  about: string
  /** A window with its own component… */
  app?: LazyExoticComponent<ComponentType<AppProps>>
  /** …or one of MERV's pages in a window… */
  page?: View
  /** …or a full-screen overlay, or the focus core. */
  overlay?: Exclude<Overlay, null>
  core?: true
  size?: { w: number; h: number }
}

const L = (f: () => Promise<{ default: ComponentType<AppProps> }>) => lazy(f)

export const APPS: AppDef[] = [
  // System
  { id: 'terminal', name: 'Terminal', icon: Terminal, color: C.cyan, cat: 'System', about: 'A shell on your enrolled computers, over MERV Core\'s SSH', app: L(() => import('./apps/TerminalApp')), size: { w: 860, h: 520 } },
  { id: 'settings', name: 'Settings', icon: Gear, color: C.sky, cat: 'System', about: 'Voice, AI model, profile, keys, security', overlay: 'settings' },
  { id: 'monitor', name: 'Monitor', icon: Activity, color: C.green, cat: 'System', about: 'Live CPU, memory, disk and network', app: L(() => import('./apps/MonitorApp')), size: { w: 760, h: 560 } },
  { id: 'security', name: 'Security', icon: Shield, color: C.red, cat: 'System', about: 'Lock, encryption, sessions and the audit log', app: L(() => import('./apps/SecurityApp')), size: { w: 760, h: 560 } },
  { id: 'storage', name: 'Storage', icon: HardDrive, color: C.amber, cat: 'System', about: 'Disk space and what MERV keeps', app: L(() => import('./apps/StorageApp')), size: { w: 560, h: 480 } },
  { id: 'network', name: 'Network', icon: Network, color: '#8b5cf6', cat: 'System', about: 'Devices, remote desktop, sessions', page: 'network', size: { w: 1080, h: 680 } },
  { id: 'tools', name: 'Tools & Skills', icon: Wrench, color: '#06b6d4', cat: 'System', about: 'What MERV can use', page: 'tools' },
  { id: 'scan', name: 'System Check', icon: Scan, color: C.cyan, cat: 'System', about: 'Check every part of MERV', overlay: 'scan' },
  { id: 'gesture', name: 'Hand Control', icon: Hand, color: C.green, cat: 'System', about: 'Control MERV with your hands', overlay: 'gesture' },
  // AI
  { id: 'core', name: 'NEXUS Core', icon: Orbit, color: C.purple, cat: 'AI', about: 'Full-screen focus on MERV', core: true },
  { id: 'vision', name: 'AI Vision', icon: Eye, color: C.pink, cat: 'AI', about: 'Camera, object detection, and MERV looking', app: L(() => import('./apps/VisionApp')), size: { w: 900, h: 620 } },
  { id: 'analyzer', name: 'Analyzer', icon: ScanSearch, color: '#06b6d4', cat: 'AI', about: 'Analyse text, data, a page or MERV itself', app: L(() => import('./apps/AnalyzerApp')), size: { w: 820, h: 600 } },
  { id: 'code', name: 'Code AI', icon: Code2, color: '#10b981', cat: 'AI', about: 'Write, explain and fix code with MERV', app: L(() => import('./apps/CodeApp')), size: { w: 880, h: 620 } },
  { id: 'memory', name: 'Memory', icon: Brain, color: '#f97316', cat: 'AI', about: 'What MERV remembers', app: L(() => import('./apps/MemoryApp')), size: { w: 820, h: 600 } },
  { id: 'vault', name: 'Vault', icon: KeyRound, color: '#6366f1', cat: 'AI', about: 'API keys, encrypted, never shown', app: L(() => import('./apps/VaultApp')), size: { w: 640, h: 600 } },
  { id: 'agents', name: 'Agents', icon: Bot, color: C.purple, cat: 'AI', about: 'MERV\'s agents at work', page: 'agents' },
  { id: 'knowledge', name: 'Knowledge', icon: BookOpen, color: C.amber, cat: 'AI', about: 'Documents MERV reads', page: 'knowledge' },
  { id: 'conversations', name: 'Conversations', icon: MessagesSquare, color: C.sky, cat: 'AI', about: 'Past conversations', page: 'conversations' },
  { id: 'workflows', name: 'Workflows', icon: Workflow, color: C.green, cat: 'AI', about: 'Saved routines', page: 'workflows' },
  // Media
  { id: 'web', name: 'MervWeb', icon: Globe, color: C.sky, cat: 'Media', about: 'Browse and search the web, through MERV', app: L(() => import('./apps/WebApp')), size: { w: 1040, h: 680 } },
  { id: 'spotify', name: 'Spotify', icon: Music, color: '#1db954', cat: 'Media', about: 'Control Spotify on your computer', app: L(() => import('./apps/SpotifyApp')), size: { w: 560, h: 640 } },
  { id: 'video', name: 'HoloVid', icon: Video, color: C.amber, cat: 'Media', about: 'Find and watch videos', app: L(() => import('./apps/VideoApp')), size: { w: 980, h: 640 } },
  { id: 'map', name: 'NexMap', icon: MapIcon, color: '#06b6d4', cat: 'Media', about: 'Maps and places', app: L(() => import('./apps/MapApp')), size: { w: 960, h: 640 } },
  // Comms
  { id: 'mail', name: 'Mail', icon: Mail, color: C.purple, cat: 'Comms', about: 'Your inbox, through MERV\'s mail connector', app: L(() => import('./apps/MailApp')), size: { w: 900, h: 620 } },
  { id: 'comms', name: 'Comms', icon: MessageCircle, color: C.green, cat: 'Comms', about: 'Messages, through MERV\'s connectors', app: L(() => import('./apps/CommsApp')), size: { w: 820, h: 600 } },
  { id: 'sync', name: 'Cloud Sync', icon: Cloud, color: C.sky, cat: 'Comms', about: 'Back up MERV\'s memory to git', app: L(() => import('./apps/SyncApp')), size: { w: 560, h: 520 } },
  { id: 'files', name: 'Files', icon: FolderOpen, color: C.amber, cat: 'Comms', about: 'MERV\'s files: browse, preview, upload', app: L(() => import('./apps/FilesApp')), size: { w: 900, h: 600 } },
  // Tools
  { id: 'calendar', name: 'Calendar', icon: CalendarDays, color: C.pink, cat: 'Tools', about: 'Your schedule', page: 'calendar' },
  { id: 'tasks', name: 'Tasks', icon: ListChecks, color: C.cyan, cat: 'Tools', about: 'Your tasks', page: 'tasks' },
  { id: 'chronos', name: 'ChronOS', icon: Clock, color: '#8b5cf6', cat: 'Tools', about: 'World clocks, timers, stopwatch, alarms', app: L(() => import('./apps/ChronosApp')), size: { w: 720, h: 560 } },
  { id: 'weather', name: 'Weather', icon: CloudSun, color: C.sky, cat: 'Tools', about: 'Weather where you are', app: L(() => import('./apps/WeatherApp')), size: { w: 620, h: 560 } },
  { id: 'power', name: 'Power AI', icon: Power, color: '#f97316', cat: 'Tools', about: 'Sleep, lock, restart or shut down your computers', app: L(() => import('./apps/PowerApp')), size: { w: 680, h: 560 } },
  { id: 'intel', name: 'Intel Feed', icon: Bell, color: '#eab308', cat: 'Tools', about: 'What MERV noticed', page: 'intel' },
  { id: 'favorites', name: 'Favorites', icon: Star, color: '#eab308', cat: 'Tools', about: 'Your dock, pinned apps and saved pages', app: L(() => import('./apps/FavoritesApp')), size: { w: 720, h: 560 } },
]

for (const a of APPS) if (a.size) defaultSizes[a.id] = a.size

export const appById = (id: string) => APPS.find((a) => a.id === id)

/** Where any app opens from: the dock, the launcher, a gesture, or MERV. */
export function launch(a: AppDef | string, arg?: unknown) {
  const app = typeof a === 'string' ? appById(a) : a
  if (!app) return
  if (app.overlay) return openOverlay(app.overlay)
  openOverlay(null)
  if (app.core) return useStore.getState().setView('core')
  openApp(app.id, arg)
}

/* ------------------------------------------------------- dock and favourites */

export const DOCK_DEFAULT = ['terminal', 'web', 'monitor', 'vision', 'spotify', 'files', 'chronos', 'settings']
type Bookmark = { url: string; title: string }
type Favs = {
  dock: string[]
  bookmarks: Bookmark[]
  setDock: (d: string[]) => void
  toggleDock: (id: string) => void
  toggleBookmark: (b: Bookmark) => void
}

const load = <T,>(k: string, d: T): T => {
  try {
    const v = JSON.parse(localStorage.getItem(k) ?? 'null') as T | null
    return v ?? d
  } catch {
    return d
  }
}
const save = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v))
  } catch {
    /* private mode */
  }
}

export const useFavs = create<Favs>((set, get) => ({
  dock: load<string[]>('merv.dock', DOCK_DEFAULT).filter((id) => appById(id)),
  bookmarks: load<Bookmark[]>('merv.bookmarks', []),
  setDock: (dock) => {
    save('merv.dock', dock)
    set({ dock })
  },
  toggleDock: (id) => {
    const d = get().dock
    get().setDock(d.includes(id) ? d.filter((x) => x !== id) : [...d, id].slice(0, 12))
  },
  toggleBookmark: (b) => {
    const has = get().bookmarks.some((x) => x.url === b.url)
    const bookmarks = has ? get().bookmarks.filter((x) => x.url !== b.url) : [b, ...get().bookmarks].slice(0, 100)
    save('merv.bookmarks', bookmarks)
    set({ bookmarks })
  },
}))
