import { useThree } from '@react-three/fiber'
import { Text } from '@react-three/drei'
import { Handle, defaultApply, type HandleState } from '@react-three/handle'
import { useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { DragCatcher } from './DragCatcher'
import { loadPrefs, savePrefs, type Layout } from './layout'
import { type Catalog, type PanelSpec } from './sessions'
import { ViewControls } from './View'

const COLUMN = 0.82
// Narrower columns when there are three, so the board stays within reach.
const NARROW = 0.66
const GUTTER = 0.03
const ROW = 0.05
const HEADER = 0.06
const MAX_ROWS = 18
// Waist height, in front, tilted back like a lectern so it reads from above
// and stays out of the way of the panels.
const DEFAULT: Layout = { position: [0, 0.8, -0.95], yaw: 0, scale: 1 }
const TILT = -0.55
// Where a newly opened panel goes: this far in front of your eyes.
const OPEN_DISTANCE = 1.3

const STATUS_COLOUR: Record<string, string> = {
  working: '#e0af68',
  blocked: '#f7768e',
  done: '#9ece6a',
  idle: '#cbbfa8',
}

type Row = { key: string; text: string; detail?: string; colour?: string; open?: string; spec?: PanelSpec }

// One line per row: a long pane title would otherwise wrap into the next.
function clip(text: string, length: number) {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text
}

// The Mac's windows, in two columns: any of them can be brought into the
// room as a panel (bridge.py, serve_window).
function windowRows(catalog: Catalog | undefined, open: PanelSpec[]): Row[][] {
  const list: Row[] = (catalog?.windows ?? []).map((w) => {
    const already = open.find((spec) => spec.kind === 'window' && spec.window === w.id)
    return {
      key: `window:${w.id}`,
      text: w.app,
      detail: w.title || `${Math.round(w.w)} × ${Math.round(w.h)}`,
      open: already?.id,
      spec: { id: `window:${w.id}`, kind: 'window', label: w.app, window: w.id },
    }
  })
  if (list.length === 0) list.push({ key: 'none', text: 'no windows', detail: 'build pty/windows, allow Screen Recording' })
  return [list.slice(0, MAX_ROWS), list.slice(MAX_ROWS, 2 * MAX_ROWS)].filter((column) => column.length > 0)
}

// Columns: places to log in; Herdr panes; iTerm2 sessions (each only if
// there is something in it).
function rows(catalog: Catalog | undefined, open: PanelSpec[]): Row[][] {
  const list: Row[] = [
    { key: 'local-new', text: '+ new local shell', spec: { id: `local-${Date.now()}`, kind: 'local', label: 'local' } },
  ]
  // The room's browser: one panel, a Chrome on the Mac (bridge.py).
  const browser = open.find((spec) => spec.kind === 'browser')
  list.push({ key: 'browser', text: 'browser', detail: 'Chrome on this Mac', open: browser?.id, spec: { id: 'browser', kind: 'browser', label: 'browser' } })
  for (const host of catalog?.ssh ?? []) {
    const already = open.find((spec) => spec.kind === 'ssh' && spec.host === host.host)
    const port = host.port && host.port !== '22' ? `:${host.port}` : ''
    list.push({
      key: `ssh:${host.host}`,
      text: `ssh  ${host.host}`,
      detail: `${host.user ?? ''}@${host.hostname ?? host.host}${port}`,
      open: already?.id,
      spec: { id: `ssh:${host.host}`, kind: 'ssh', label: `ssh ${host.host}`, host: host.host },
    })
  }
  for (const session of catalog?.tmux ?? []) {
    const already = open.find((spec) => spec.kind === 'tmux' && spec.session === session.name)
    list.push({
      key: `tmux:${session.name}`,
      text: `tmux  ${session.name}`,
      detail: `${session.windows} window${session.windows === 1 ? '' : 's'}${session.attached ? ', attached' : ''}`,
      open: already?.id,
      spec: { id: `tmux:${session.name}`, kind: 'tmux', label: `tmux ${session.name}`, session: session.name },
    })
  }
  // Panes with an agent first: those are the ones worth watching.
  const panes = [...(catalog?.herdr ?? [])].sort((a, b) => Number(Boolean(b.agent)) - Number(Boolean(a.agent)))
  const herdr: Row[] = []
  for (const pane of panes) {
    const already = open.find((spec) => spec.kind === 'herdr' && spec.pane === pane.pane)
    herdr.push({
      key: `herdr:${pane.pane}`,
      text: `herdr  ${pane.title || pane.pane}`,
      detail: pane.agent ? `${pane.agent} ${pane.status}` : (pane.cwd ?? '').replace(/^\/Users\/[^/]+/, '~'),
      colour: pane.agent ? STATUS_COLOUR[pane.status ?? ''] : undefined,
      open: already?.id,
      spec: { id: `herdr:${pane.pane}`, kind: 'herdr', label: 'herdr', pane: pane.pane },
    })
  }
  // iTerm2 sessions with Claude Code first, working ones before idle.
  const rank = (s: { agent?: string | null; status?: string | null }) => (s.agent ? (s.status === 'working' ? 0 : 1) : 2)
  const iterm: Row[] = []
  for (const session of [...(catalog?.iterm ?? [])].sort((a, b) => rank(a) - rank(b))) {
    const already = open.find((spec) => spec.kind === 'iterm' && spec.session === session.session)
    const tty = (session.tty ?? '').replace('/dev/', '')
    iterm.push({
      key: `iterm:${session.session}`,
      text: `iterm  ${session.title || tty}`,
      detail: session.agent ? `${session.agent}${session.status ? ` ${session.status}` : ''} · ${tty}` : `${session.job ?? ''} · ${tty}`,
      colour: session.agent ? STATUS_COLOUR[session.status ?? ''] : undefined,
      open: already?.id,
      spec: { id: `iterm:${session.session}`, kind: 'iterm', label: `iterm ${session.title || tty}`, session: session.session },
    })
  }
  return [list, herdr, iterm].map((column) => column.slice(0, MAX_ROWS)).filter((column) => column.length > 0)
}

export function SessionsBoard({
  catalog,
  error,
  refresh,
  open,
  onOpen,
  onFocus,
}: {
  catalog: Catalog | undefined
  error: string | undefined
  refresh: () => void
  open: PanelSpec[]
  onOpen: (spec: PanelSpec, layout: Layout) => void
  onFocus: (id: string) => void
}) {
  const camera = useThree((state) => state.camera)
  const [hover, setHover] = useState<string>()
  const [collapsed, setCollapsed] = useState(() => loadPrefs('board').collapsed ?? false)
  const [dragging, setDragging] = useState(false)
  // The view controls (tilt and turn for lying down), shown above the header.
  const [viewing, setViewing] = useState(false)
  // What the board lists: sessions to open, or the Mac's windows.
  const [listing, setListing] = useState<'sessions' | 'windows'>('sessions')
  const frame = useRef<THREE.Group>(null)

  useLayoutEffect(() => {
    const group = frame.current
    if (!group) return
    const at = loadPrefs('board').layout ?? DEFAULT
    group.position.set(...at.position)
    group.rotation.set(0, at.yaw, 0)
    group.scale.setScalar(at.scale)
  }, [])

  const apply = (state: HandleState<unknown>, target: THREE.Object3D) => {
    defaultApply(state, target)
    if (state.first) setDragging(true)
    if (state.last) {
      setDragging(false)
      savePrefs('board', {
        layout: {
          position: [target.position.x, target.position.y, target.position.z],
          yaw: new THREE.Euler().setFromQuaternion(target.quaternion, 'YXZ').y,
          scale: target.scale.x,
        },
      })
    }
  }

  // A new panel opens in front of your eyes, level, facing you: level in the
  // room, which may be tilted for lying down (View.tsx), so measured in the
  // room's own coordinates.
  const inFront = (): Layout => {
    const toRoom = new THREE.Matrix4().copy(frame.current?.parent?.matrixWorld ?? new THREE.Matrix4()).invert()
    const eye = camera.getWorldPosition(new THREE.Vector3()).applyMatrix4(toRoom)
    const look = camera.getWorldDirection(new THREE.Vector3()).transformDirection(toRoom).setY(0)
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1)
    look.normalize()
    const at = eye.clone().addScaledVector(look, OPEN_DISTANCE)
    return {
      position: [at.x, Math.max(0.9, eye.y - 0.05), at.z],
      yaw: Math.atan2(-look.x, -look.z),
      scale: 1,
    }
  }

  const columns = collapsed ? [] : listing === 'windows' ? windowRows(catalog, open) : rows(catalog, open)
  const columnWidth = columns.length > 2 ? NARROW : COLUMN
  const clipAt = columns.length > 2 ? 0.8 : 1
  const WIDTH = Math.max(1, columns.length) * columnWidth + Math.max(0, columns.length - 1) * GUTTER
  const height = HEADER + Math.max(0, ...columns.map((column) => column.length)) * ROW + 0.02

  return (
    <group ref={frame}>
      <group rotation={[TILT, 0, 0]}>
        {/* Header: grab to move the board. Pinch "refresh" to reload the list. */}
        <Handle targetRef={frame} apply={apply} scale={false} rotate={{ x: false, y: true, z: false }}>
          <mesh position={[0, -HEADER / 2, -0.004]}>
            <planeGeometry args={[WIDTH, HEADER]} />
            <meshBasicMaterial color="#8a7a52" />
          </mesh>
          {dragging && <DragCatcher position={[0, -HEADER / 2, -0.02]} />}
        </Handle>
        <Text position={[-WIDTH / 2 + 0.015, -HEADER / 2, 0.001]} fontSize={0.03} color="#16130f" anchorX="left" anchorY="middle">
          {`${listing === 'windows' ? 'Mac windows' : 'Sessions'}${error ? `  ·  ${error}` : ''}`}
        </Text>
        {/* Windows: list the Mac's windows instead of sessions, and back. */}
        <group
          position={[WIDTH / 2 - 0.56, -HEADER / 2, 0.002]}
          onClick={(event) => {
            event.stopPropagation()
            setListing(listing === 'windows' ? 'sessions' : 'windows')
          }}
        >
          <mesh>
            <planeGeometry args={[0.14, HEADER - 0.014]} />
            <meshBasicMaterial color="#16130f" />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.024} color="#f4efe6" anchorX="center" anchorY="middle">
            {listing === 'windows' ? 'sessions' : 'windows'}
          </Text>
        </group>
        {/* View: tilt and turn the room, for lying down. */}
        <group
          position={[WIDTH / 2 - 0.40, -HEADER / 2, 0.002]}
          onClick={(event) => {
            event.stopPropagation()
            setViewing(!viewing)
          }}
        >
          <mesh>
            <planeGeometry args={[0.14, HEADER - 0.014]} />
            <meshBasicMaterial color={viewing ? '#f4efe6' : '#16130f'} />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.024} color={viewing ? '#16130f' : '#f4efe6'} anchorX="center" anchorY="middle">
            view
          </Text>
        </group>
        {viewing && <ViewControls width={WIDTH} y={0.03} />}
        {/* Fold the board down to this header, or open it again. */}
        <group
          position={[WIDTH / 2 - 0.24, -HEADER / 2, 0.002]}
          onClick={(event) => {
            event.stopPropagation()
            const next = !collapsed
            setCollapsed(next)
            savePrefs('board', { collapsed: next })
          }}
        >
          <mesh>
            <planeGeometry args={[0.14, HEADER - 0.014]} />
            <meshBasicMaterial color="#16130f" />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.024} color="#f4efe6" anchorX="center" anchorY="middle">
            {collapsed ? 'show' : 'hide'}
          </Text>
        </group>
        <group
          position={[WIDTH / 2 - 0.08, -HEADER / 2, 0.002]}
          onClick={(event) => {
            event.stopPropagation()
            refresh()
          }}
        >
          <mesh>
            <planeGeometry args={[0.14, HEADER - 0.014]} />
            <meshBasicMaterial color="#16130f" />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.024} color="#f4efe6" anchorX="center" anchorY="middle">
            refresh
          </Text>
        </group>

        {!collapsed && (
          <mesh position={[0, -HEADER - (height - HEADER) / 2, -0.006]}>
            <planeGeometry args={[WIDTH, height - HEADER]} />
            <meshBasicMaterial color="#16130f" />
          </mesh>
        )}

        {columns.map((column, c) =>
          column.map((row, index) => {
            const x = -WIDTH / 2 + columnWidth / 2 + c * (columnWidth + GUTTER)
            const y = -HEADER - 0.01 - ROW / 2 - index * ROW
            const lit = hover === row.key
            return (
              <group
                key={row.key}
                position={[x, y, 0]}
                onPointerOver={() => setHover(row.key)}
                onPointerOut={() => setHover((current) => (current === row.key ? undefined : current))}
                onClick={(event) => {
                  event.stopPropagation()
                  if (row.open) onFocus(row.open)
                  else if (row.spec) onOpen(row.spec, inFront())
                }}
              >
                <mesh position={[0, 0, -0.002]}>
                  <planeGeometry args={[columnWidth - 0.02, ROW - 0.006]} />
                  <meshBasicMaterial color={lit ? '#3a3228' : '#1f1b16'} />
                </mesh>
                <Text position={[-columnWidth / 2 + 0.02, 0, 0.001]} fontSize={0.024} color="#f4efe6" anchorX="left" anchorY="middle">
                  {clip(row.text, Math.round(30 * clipAt))}
                </Text>
                <Text position={[columnWidth / 2 - 0.02, 0, 0.001]} fontSize={0.02} color={row.colour ?? '#8a7a52'} anchorX="right" anchorY="middle">
                  {clip(row.open ? `open${row.detail ? '  ·  ' + row.detail : ''}` : (row.detail ?? ''), Math.round(34 * clipAt))}
                </Text>
              </group>
            )
          }),
        )}
      </group>
    </group>
  )
}
