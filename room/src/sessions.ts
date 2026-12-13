import { useCallback, useEffect, useState } from 'react'
import { announceUnpaired, NOT_PAIRED, openSocket } from './auth'
import { pushPrefs } from './sync'

// Which panels are open, and what each one is attached to. Kept in this
// browser next to the layouts (layout.ts), so the room comes back the way it
// was left. Closing a panel keeps its layout and theme, so reopening the same
// session puts it back where it was.
export type PanelSpec =
  | { id: string; kind: 'local'; label: string }
  | { id: string; kind: 'tmux'; label: string; session: string }
  | { id: string; kind: 'herdr'; label: string; pane?: string }
  | { id: string; kind: 'ssh'; label: string; host: string }
  | { id: string; kind: 'iterm'; label: string; session: string }
  | { id: string; kind: 'browser'; label: string }
  | { id: string; kind: 'window'; label: string; window: number }

// What a first visit shows. The ids are the ones these panels had before
// panels could be opened and closed, so saved layouts and themes still apply.
const DEFAULT_OPEN: PanelSpec[] = [
  { id: 'local', kind: 'local', label: 'local' },
  { id: 'tmux', kind: 'tmux', label: 'tmux vroom', session: 'vroom' },
  { id: 'herdr', kind: 'herdr', label: 'herdr' },
]

const KEY = 'vroom.open.v1'

export function loadOpen(): PanelSpec[] {
  try {
    const saved = localStorage.getItem(KEY)
    return saved ? (JSON.parse(saved) as PanelSpec[]) : DEFAULT_OPEN
  } catch {
    return DEFAULT_OPEN
  }
}

export function saveOpen(open: PanelSpec[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(open))
    pushPrefs()
  } catch {
    // Not remembered; the room opens with the defaults next time.
  }
}

export function urlFor(spec: PanelSpec): string {
  const base = `wss://${location.host}`
  switch (spec.kind) {
    case 'local':
      return `${base}/pty`
    case 'tmux':
      return `${base}/tmux?session=${encodeURIComponent(spec.session)}`
    case 'herdr':
      return spec.pane ? `${base}/herdr?pane=${encodeURIComponent(spec.pane)}` : `${base}/herdr`
    case 'ssh':
      return `${base}/ssh?host=${encodeURIComponent(spec.host)}`
    case 'iterm':
      return `${base}/iterm?session=${encodeURIComponent(spec.session)}`
    case 'browser':
      return `${base}/browser`
    case 'window':
      return `${base}/window?id=${spec.window}`
  }
}

// What the bridge reports as openable (bridge.py, serve_catalog).
export type Catalog = {
  ssh: { host: string; user?: string; hostname?: string; port?: string }[]
  // Public facts about SSH keys only: never key material (bridge.py, ssh_keys).
  keys: {
    fingerprint: string
    type: string
    bits: number | null
    comment: string
    file: string | null
    agent: boolean
    hosts: string[]
    /** When its .pub file was made, and the last ssh to a host it is used for (unix seconds). */
    created?: number
    lastSsh?: number | null
  }[]
  tmux: { name: string; attached: number; windows: number }[]
  herdr: { pane: string; title?: string | null; agent?: string | null; status?: string | null; cwd?: string | null }[]
  // Sessions open in iTerm2, shared with it (bridge.py, serve_iterm).
  // Windows on the Mac's screen (bridge.py, mac_windows).
  windows?: { id: number; app: string; title: string; w: number; h: number }[]
  iterm?: {
    session: string
    title: string
    tty?: string | null
    job?: string | null
    agent?: string | null
    status?: string | null
  }[]
}

export function fetchCatalog(): Promise<Catalog> {
  return new Promise((resolve, reject) => {
    const socket = openSocket(`wss://${location.host}/catalog`)
    let settled = false
    const settle = (finish: () => void) => {
      if (settled) return
      settled = true
      finish()
    }
    socket.addEventListener('message', (event) => {
      settle(() => resolve(JSON.parse(String(event.data)) as Catalog))
      socket.close()
    })
    socket.addEventListener('error', () => settle(() => reject(new Error('catalog unavailable'))))
    socket.addEventListener('close', (event) => {
      if (event.code === NOT_PAIRED) announceUnpaired()
      settle(() => reject(new Error(event.code === NOT_PAIRED ? 'not paired' : 'catalog closed')))
    })
  })
}

/** The catalog, refreshed every 5 s while `live`: agent statuses change on
 * their own, but a folded board needs nothing. */
export function useCatalog(live = true) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState<string>()
  const refresh = useCallback(
    () =>
      fetchCatalog()
        .then((next) => {
          setCatalog(next)
          setError(undefined)
        })
        .catch((reason: Error) => setError(reason.message)),
    [],
  )
  useEffect(() => {
    if (!live) return
    refresh()
    const timer = setInterval(refresh, 5000)
    return () => clearInterval(timer)
  }, [refresh, live])
  return { catalog, error, refresh }
}
