import { Text } from '@react-three/drei'
import { useFrame, type RootState } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import * as THREE from 'three'
import { loadPrefs, savePrefs } from './layout'

// Lying down: the whole room, panels and all, turns around your head, so
// what was in front of you is where you now look. Only the room moves; the
// passthrough window and the floor switch belong to your body and stay put.
//
// The turn is pitch (tilt) and yaw (turn) about a pivot at your head. The
// room's design viewpoint (ANCHOR, a seated eye) is carried to the pivot, so
// lying on a sofa you see the room from a chair's height. Level and unturned,
// it is no transform at all.
//
// Controls: the left stick walks you around the room (the way you are
// looking), the right stick right/left turns 10° (what was on that side
// comes to the front) and up/down raises and lowers you; clicking either
// stick recenters to your view. Tilting is on the Sessions board's buttons. The Sessions board has the same as buttons
// (ViewControls), for hands without controllers. Changes arrive as
// `vroom-view` window events, so anything in the room can send one.

export type ViewAction =
  | { action: 'recenter' }
  | { action: 'level' }
  | { action: 'tilt'; by: number }
  | { action: 'turn'; by: number }
  | { action: 'walk'; x: number; z: number; y?: number }
  | { action: 'settle' }

type View = {
  pitch: number
  yaw: number
  pivot: [number, number, number]
  anchor: [number, number, number]
}

const LEVEL: View = { pitch: 0, yaw: 0, pivot: [0, 0, 0], anchor: [0, 0, 0] }
const SEATED_EYE = 1.2 // the height the room is laid out for
const TURN = Math.PI / 18 // 10°
const TILT = Math.PI / 18
const WALK = 1.4 // metres a second, stick fully pushed
const CLIMB = 0.8 // metres a second up or down, right stick fully pushed
// Looking this far up (or less, once tilted) for this long suggests a change.
const LYING_PITCH = 0.8 // about 45°
const SUGGEST_AFTER = 4 // seconds

export function sendView(action: ViewAction) {
  window.dispatchEvent(new CustomEvent('vroom-view', { detail: action }))
}

function load(): View {
  const saved = loadPrefs('view').view
  return saved ? { ...LEVEL, ...saved } : LEVEL
}

function viewerOf(state: RootState): THREE.Camera {
  return state.gl.xr.isPresenting ? state.gl.xr.getCamera() : state.camera
}

/** Head position and look angles (yaw about up, pitch above level). */
function head(camera: THREE.Camera) {
  const at = camera.getWorldPosition(new THREE.Vector3())
  const euler = new THREE.Euler().setFromQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()), 'YXZ')
  return { at, yaw: euler.y, pitch: euler.x }
}

export function World({ children }: { children: ReactNode }) {
  const group = useRef<THREE.Group>(null)
  const [view, setView] = useState(load)
  const viewRef = useRef(view)
  const viewer = useRef<THREE.Camera>(undefined)
  const sticks = useRef(new Map<string, { x: number; y: number; click: boolean }>())
  const [suggest, setSuggest] = useState<'tilt' | 'level'>()
  const since = useRef(0)

  const apply = (next: View) => {
    viewRef.current = next
    setView(next)
    savePrefs('view', { view: next })
  }

  useEffect(() => {
    const onView = (event: Event) => {
      const action = (event as CustomEvent<ViewAction>).detail
      const current = viewRef.current
      const camera = viewer.current
      const me = camera ? head(camera) : undefined
      const here: [number, number, number] = me ? [me.at.x, me.at.y, me.at.z] : current.pivot
      setSuggest(undefined)
      since.current = 0
      switch (action.action) {
        case 'level':
          return apply(LEVEL)
        case 'recenter': {
          if (!me) return
          // Level-ish: turn the room to face you, keep the floor where it is.
          // Looking up: bring the seated viewpoint to your head.
          const lying = me.pitch > 0.35
          return apply({
            pitch: lying ? me.pitch : 0,
            yaw: me.yaw,
            pivot: here,
            anchor: lying ? [0, SEATED_EYE, 0] : [0, here[1], 0],
          })
        }
        case 'tilt':
        case 'turn': {
          // Turn about where you are now: the pivot moves to your head, and
          // the anchor to the point of the room there, so nothing jumps.
          const base = { ...current, pivot: here, anchor: toRoom(current, here) }
          return apply(
            action.action === 'tilt'
              ? { ...base, pitch: THREE.MathUtils.clamp(base.pitch + action.by, -0.5, Math.PI / 2) }
              : { ...base, yaw: base.yaw + action.by },
          )
        }
        case 'walk': {
          // You move by moving the room the other way. Every frame, so not
          // saved each time: 'settle' saves when the stick is let go.
          const next = {
            ...current,
            pivot: [current.pivot[0] - action.x, current.pivot[1] - (action.y ?? 0), current.pivot[2] - action.z] as View['pivot'],
          }
          viewRef.current = next
          return
        }
        case 'settle':
          return apply(viewRef.current)
      }
    }
    window.addEventListener('vroom-view', onView)
    return () => window.removeEventListener('vroom-view', onView)
  }, [])

  useFrame((state, delta) => {
    const camera = viewerOf(state)
    viewer.current = camera
    const g = group.current
    if (g) {
      const v = viewRef.current
      // world = T(pivot) · R(yaw, pitch) · T(-anchor)
      const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(v.pitch, v.yaw, 0, 'YXZ'))
      const offset = new THREE.Vector3(...v.anchor).applyQuaternion(rotation)
      g.quaternion.copy(rotation)
      g.position.set(v.pivot[0] - offset.x, v.pivot[1] - offset.y, v.pivot[2] - offset.z)
    }

    // Controller sticks. Left: walk, smoothly, the way you are looking.
    // Right: turn and tilt, one step per push, not a spin while held.
    const frame = state.gl.xr.getFrame() as XRFrame | null
    if (frame) {
      for (const source of frame.session.inputSources) {
        const pad = source.gamepad
        if (!pad || source.hand) continue
        const x = pad.axes[2] ?? 0
        const y = pad.axes[3] ?? 0
        const click = pad.buttons[3]?.pressed ?? false
        const last = sticks.current.get(source.handedness) ?? { x: 0, y: 0, click: false }
        if (source.handedness === 'left') {
          const moving = Math.hypot(x, y) > 0.15
          if (moving) {
            const { yaw } = head(camera)
            const step = WALK * delta
            // Forward is where you look, flattened; right is 90° clockwise.
            const fx = -Math.sin(yaw)
            const fz = -Math.cos(yaw)
            sendView({ action: 'walk', x: (fx * -y + -fz * x) * step, z: (fz * -y + fx * x) * step })
          } else if (Math.hypot(last.x, last.y) > 0.15) {
            sendView({ action: 'settle' })
          }
        } else {
          // Sideways: a 10° turn per push. Up and down: rise and sink,
          // smoothly, while held.
          if (Math.abs(x) > 0.7 && Math.abs(last.x) <= 0.7 && Math.abs(x) > Math.abs(y)) sendView({ action: 'turn', by: x > 0 ? TURN : -TURN })
          const rising = Math.abs(y) > 0.15 && Math.abs(y) > Math.abs(x)
          if (rising) sendView({ action: 'walk', x: 0, z: 0, y: -y * CLIMB * delta })
          else if (Math.abs(last.y) > 0.15 && Math.abs(last.y) > Math.abs(last.x)) sendView({ action: 'settle' })
        }
        if (click && !last.click) sendView({ action: 'recenter' })
        sticks.current.set(source.handedness, { x, y, click })
      }
    }

    // Suggest tilting when you have been looking up for a while, and
    // levelling when you have been looking straight ahead while tilted.
    if (state.gl.xr.isPresenting) {
      const { pitch } = head(camera)
      const tilted = viewRef.current.pitch > 0.35
      const wants = !tilted && pitch > LYING_PITCH ? 'tilt' : tilted && Math.abs(pitch) < 0.2 ? 'level' : undefined
      since.current = wants ? since.current + delta : 0
      if (wants && since.current > SUGGEST_AFTER && suggest !== wants) setSuggest(wants)
      if (!wants && suggest && since.current === 0) setSuggest(undefined)
    }
  })

  return (
    <>
      <group ref={group}>{children}</group>
      {suggest && <Suggestion kind={suggest} viewer={viewer} />}
    </>
  )
}

/** Where a point in the room currently is, in room coordinates (for starting a turn from level). */
function toRoom(v: View, at: [number, number, number]): [number, number, number] {
  const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(v.pitch, v.yaw, 0, 'YXZ'))
  const p = new THREE.Vector3(...at).sub(new THREE.Vector3(...v.pivot)).applyQuaternion(rotation.invert()).add(new THREE.Vector3(...v.anchor))
  return [p.x, p.y, p.z]
}

// A chip in front of your eyes: pinch it to accept. It goes away by itself
// when you look elsewhere.
function Suggestion({ kind, viewer }: { kind: 'tilt' | 'level'; viewer: RefObject<THREE.Camera | undefined> }) {
  const chip = useRef<THREE.Group>(null)
  const placed = useRef(false)
  const scratch = useMemo(() => ({ at: new THREE.Vector3(), look: new THREE.Vector3(), q: new THREE.Quaternion() }), [])
  useFrame(() => {
    const g = chip.current
    const camera = viewer.current
    if (!g || !camera) return
    camera.getWorldPosition(scratch.at)
    camera.getWorldDirection(scratch.look)
    const target = scratch.at.clone().addScaledVector(scratch.look, 0.8)
    if (!placed.current) g.position.copy(target)
    else g.position.lerp(target, 0.05)
    g.quaternion.slerp(camera.getWorldQuaternion(scratch.q), placed.current ? 0.05 : 1)
    placed.current = true
  })
  return (
    <group
      ref={chip}
      onClick={(event) => {
        event.stopPropagation()
        sendView({ action: kind === 'tilt' ? 'recenter' : 'level' })
      }}
    >
      <mesh>
        <planeGeometry args={[0.36, 0.07]} />
        <meshBasicMaterial color="#8a7a52" />
      </mesh>
      <Text position={[0, 0, 0.001]} fontSize={0.024} color="#16130f" anchorX="center" anchorY="middle">
        {kind === 'tilt' ? 'Lying down? Pinch to bring the room to you' : 'Sitting up? Pinch to level the room'}
      </Text>
    </group>
  )
}

// Buttons for the same, for hands without controllers. On the Sessions board.
export function ViewControls({ width, y }: { width: number; y: number }) {
  const buttons: [string, ViewAction][] = [
    ['to my view', { action: 'recenter' }],
    ['level', { action: 'level' }],
    // The label font has no up or down arrows.
    ['tilt up', { action: 'tilt', by: TILT }],
    ['tilt down', { action: 'tilt', by: -TILT }],
    ['turn left', { action: 'turn', by: -TURN }],
    ['turn right', { action: 'turn', by: TURN }],
  ]
  const w = Math.min(0.2, (width - 0.02) / buttons.length - 0.01)
  return (
    <group position={[0, y, 0.002]}>
      {buttons.map(([label, action], i) => (
        <group
          key={label}
          position={[-width / 2 + 0.01 + w / 2 + i * (w + 0.01), 0, 0]}
          onClick={(event) => {
            event.stopPropagation()
            sendView(action)
          }}
        >
          <mesh>
            <planeGeometry args={[w, 0.04]} />
            <meshBasicMaterial color="#3a3228" />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.02} color="#f4efe6" anchorX="center" anchorY="middle">
            {label}
          </Text>
        </group>
      ))}
    </group>
  )
}
