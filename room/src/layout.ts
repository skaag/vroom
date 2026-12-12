import { pushPrefs } from './sync'

// Where each panel sits, how big it is, and its colour scheme, kept in this
// browser and copied to the bridge (sync.ts). The headset and the desktop
// page each keep their own layout.
// Storage can be missing (private window, cleared site data), so every
// read and write is allowed to fail and the room falls back to defaults.
export type Layout = {
  position: [number, number, number]
  yaw: number
  /** Full orientation, for things that turn any way (the keyboard); else yaw. */
  quaternion?: [number, number, number, number]
  scale: number
}

export type World = 'loft' | 'house'

export type PanelPrefs = {
  layout?: Layout
  theme?: string
  /** Text size steps from Cmd+ / Cmd- (0 is the starting size). */
  zoom?: number
  /** The Sessions board, folded down to its header. */
  collapsed?: boolean
  /** The terminal keyboard, shown or not. */
  visible?: boolean
  /** The shoji on the garden wall, open or shut. */
  open?: boolean
  /** Which room you are in (Room.tsx): the loft, or the house in the mountains. */
  world?: World
  /** The room's tilt and turn for lying down (View.tsx). */
  view?: { pitch: number; yaw: number; pivot: [number, number, number]; anchor: [number, number, number] }
}

const KEY = 'vroom.panels.v1'

function readAll(): Record<string, PanelPrefs> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, PanelPrefs>
  } catch {
    return {}
  }
}

export function loadPrefs(id: string): PanelPrefs {
  return readAll()[id] ?? {}
}

export function savePrefs(id: string, patch: PanelPrefs) {
  try {
    const all = readAll()
    all[id] = { ...all[id], ...patch }
    localStorage.setItem(KEY, JSON.stringify(all))
    pushPrefs()
  } catch {
    // Not persisted. The panel still moves; it just starts at the default next time.
  }
}

/** Forget where panels were put and how big they were. Themes are kept. */
export function resetLayouts() {
  try {
    const all = readAll()
    for (const prefs of Object.values(all)) delete prefs.layout
    localStorage.setItem(KEY, JSON.stringify(all))
    pushPrefs()
  } catch {
    // Nothing stored, so nothing to reset.
  }
}
