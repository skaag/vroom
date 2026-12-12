import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Text } from '@react-three/drei'
import { PointerEvents, XR, XRLayer, noEvents, useXRSessionFeatureEnabled, type XRStore } from '@react-three/xr'
import { Handle, defaultApply, type HandleState } from '@react-three/handle'
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { SessionsBoard } from './Board'
import { DragCatcher } from './DragCatcher'
import { KeyCards } from './KeyCards'
import { TermKeyboard } from './TermKeyboard'
import { World } from './View'
import { blitFor } from './blit'
import { focusPanel } from './focus'
import { rendererReady } from './granted'
import { HOLE_INSET, useInsetHole } from './hole'
import { BrowserPanel } from './BrowserPanel'
import { Room } from './Room'
import { loadPrefs, savePrefs, type World as RoomChoice } from './layout'
import { loadOpen, saveOpen, urlFor, useCatalog, type PanelSpec } from './sessions'
import { startDictation, type Dictation, type DictationState } from './dictate'
import { clampZoom, openTerm, panelSize, type PaneMeta, type TermHandle } from './term'
import { nextTheme, themeNamed } from './themes'

// Height is fixed, so text stays the size you can read. Width follows the
// pane, because tmux has one size and every client has to agree with it.
const PANEL = { h: 0.66, y: 1.15, z: -1.5 }

export function App({ store }: { store: XRStore }) {
  const [open, setOpen] = useState(loadOpen)
  const { catalog, error, refresh } = useCatalog()
  // The terminal keyboard, and whether the physical one shows through. While
  // the terminal keyboard is up, the see-through window would only get in
  // its way, so it waits until the keyboard is put away.
  const [keyboard, setKeyboard] = useState(() => loadPrefs('keyboard').visible ?? false)
  const [passthrough, setPassthrough] = useState(() => loadPrefs('passthrough').visible ?? true)
  // Which room: the loft in its forest (the default), or the house in the
  // mountains. ?room=house or ?room=loft picks one for this visit.
  const [generation, setGeneration] = useState(0)
  const [world, setWorld] = useState<RoomChoice>(() => {
    const asked = new URLSearchParams(location.search).get('room')
    return asked === 'house' || asked === 'loft' ? asked : (loadPrefs('world').world ?? 'house')
  })
  const showKeyboard = (next: boolean) => {
    setKeyboard(next)
    savePrefs('keyboard', { visible: next })
  }
  // Cmd+1, Cmd+2, …: give that panel the keys (main.tsx sends the number).
  // Panels are numbered in the order they were opened; the number is on
  // each title bar.
  useEffect(() => {
    const onNumber = (event: Event) => {
      const spec = open[(event as CustomEvent<number>).detail - 1]
      if (spec) focusPanel(spec.id)
    }
    window.addEventListener('vroom-panel-number', onNumber)
    return () => window.removeEventListener('vroom-panel-number', onNumber)
  }, [open])

  // The keys button on a panel's title bar shows and hides the keyboard.
  useEffect(() => {
    const onToggle = (event: Event) => {
      const show = (event as CustomEvent<boolean | undefined>).detail
      setKeyboard((current) => {
        const next = show ?? !current
        savePrefs('keyboard', { visible: next })
        return next
      })
    }
    window.addEventListener('vroom-keyboard', onToggle)
    return () => window.removeEventListener('vroom-keyboard', onToggle)
  }, [])
  const update = (next: PanelSpec[]) => {
    setOpen(next)
    saveOpen(next)
  }
  return (
    // flat: no tone mapping. A terminal's colours are exact values; tone
    // mapping turned the near-black background into muddy grey.
    // The camera only matters on the desktop page. The headset brings its own.
    // One pointer system for mouse, controllers, and hands. R3F's own events
    // only reach onClick-style props; the grab handles listen to the XR
    // pointer system, so without this a mouse can click a panel but not drag it.
    <Canvas
      flat
      events={noEvents}
      camera={{ position: [0, 1.2, 0.4], fov: 70 }}
      // R3F aims its default camera at the origin, which is the floor here.
      // ?look=garden, tokonoma, back, board, or floor turns the desktop view that way.
      onCreated={({ camera, gl }) => {
        // A session the Quest handed back before the room was up (granted.ts).
        rendererReady(gl)
        const look = new URLSearchParams(location.search).get('look')
        if (look === 'garden') camera.lookAt(2.7, 1.1, -0.45)
        else if (look === 'tokonoma') camera.lookAt(-3.4, 1.2, 0.7)
        else if (look === 'back') camera.lookAt(0, 1.35, 1.8)
        else if (look === 'board') camera.lookAt(0, 0.7, -0.95)
        else if (look === 'floor') camera.lookAt(0, 0, 0.1)
        else if (look === 'outside') {
          // From out in the landscape, looking back at the house.
          camera.position.set(14, 7, 10)
          camera.lookAt(0, 1, 0)
        }
        else camera.lookAt(0, PANEL.y, PANEL.z)
      }}
    >
      <PointerEvents />
      <XR store={store}>
        <color attach="background" args={['#2a241c']} />
        {/* Until the garden panorama loads, the plain shell keeps an AR
            session opaque; without it the whole room would be passthrough. */}
        {/* Yours, not the room's: they stay with your body when the room
            tilts for lying down. */}
        <KeyboardWindow enabled={passthrough && !keyboard} />
        <FloorRing
          passthrough={passthrough}
          onPassthrough={() => {
            const next = !passthrough
            setPassthrough(next)
            savePrefs('passthrough', { visible: next })
            // Asking for the real keyboard puts the room's one away: the
            // see-through window only shows while that one is hidden.
            if (next && keyboard) showKeyboard(false)
          }}
          onExit={() => void store.getState().session?.end()}
          onReload={() => {
            setGeneration((n) => n + 1)
            refresh()
          }}
          world={world}
          onWorld={() => {
            const next: RoomChoice = world === 'loft' ? 'house' : 'loft'
            setWorld(next)
            savePrefs('world', { world: next })
          }}
        />
        {/* A new generation rebuilds everything in the room (reload). */}
        <World key={generation}>
        {/* The room answers pointing and pinching (the shoji), never a
            fingertip or a grab. A fingertip counts as touching anything
            whose bounding box it is inside, and your hands are always
            inside the landscape's, the sky's, and the house's: the finger
            was forever "down" on the landscape and never on a key. */}
        <group pointerEventsType={{ deny: ['touch', 'grab'] }}>
          <Suspense fallback={<Shell3D />}>
            <Room world={world} />
          </Suspense>
        </group>
        {open.map((spec, index) =>
          spec.kind === 'browser' || spec.kind === 'window' ? (
            <BrowserPanel
              key={spec.id}
              number={index + 1}
              id={spec.id}
              url={urlFor(spec)}
              kind={spec.kind}
              label={spec.label}
              onClose={() => update(open.filter((other) => other.id !== spec.id))}
            />
          ) : (
          <Shell
            key={spec.id}
            id={spec.id}
            label={spec.label}
            url={urlFor(spec)}
            place={DEFAULT_PLACE[spec.id] ?? besideRight}
            owned={spec.kind === 'local' || spec.kind === 'ssh'}
            cursor={spec.kind !== 'herdr'}
            onClose={() => update(open.filter((other) => other.id !== spec.id))}
            number={index + 1}
            resizable={spec.kind === 'iterm'}
          />
          ),
        )}
        <KeyCards keys={catalog?.keys ?? []} hostCount={catalog?.ssh.length ?? 0} world={world} />
        <TermKeyboard visible={keyboard} onHide={() => showKeyboard(false)} />
        <SessionsBoard
          catalog={catalog}
          error={error}
          refresh={refresh}
          open={open}
          onFocus={focusPanel}
          onOpen={(spec, layout) => {
            // Saved before the panel mounts, so it appears where you are
            // looking instead of at a default spot.
            savePrefs(spec.id, { layout })
            update([...open, spec])
            focusPanel(spec.id)
          }}
        />
        </World>
      </XR>
    </Canvas>
  )
}


// In an immersive-ar session three.js clears to transparent whatever the
// background colour says, and Quest shows the real world through anything
// transparent. This sphere is what keeps the room a room.
function Shell3D() {
  return (
    <mesh>
      <sphereGeometry args={[30, 32, 16]} />
      <meshBasicMaterial color="#2a241c" side={THREE.BackSide} />
    </mesh>
  )
}

// Hands in typing position: level, a keyboard's width apart, well below the
// head. Tuned by eye; adjust once there is a desk in the room.
const TYPING = { minApart: 0.12, maxApart: 0.6, minBelowHead: 0.25, maxTilt: 0.1 }

// A see-through window onto the physical keyboard.
//
// Meta's keyboard passthrough is a native OpenXR feature, and its system
// version only runs in Horizon Home. WebXR has no keyboard tracking. What it
// does have is passthrough behind transparent pixels, and hand tracking. So
// the room stays opaque, and this box writes transparent pixels wherever it
// covers the screen. It moves under your hands whenever they come down into
// typing position, and stays where it last saw them when you pick the
// controllers back up, so the keyboard is easy to find again.
function KeyboardWindow({ enabled }: { enabled: boolean }) {
  const box = useRef<THREE.Mesh>(null)
  const seen = useRef(false)
  const [left, right, head, target] = useState(() => [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ])[0]
  const [facing] = useState(() => new THREE.Quaternion())
  const [leftSeen, rightSeen] = useState(() => [new THREE.Vector3(), new THREE.Vector3()])[0]

  useFrame((state, delta) => {
    const mesh = box.current
    if (!mesh) return
    mesh.visible = enabled && seen.current
    const frame = state.gl.xr.getFrame() as XRFrame | null
    const space = state.gl.xr.getReferenceSpace()
    if (!frame || !space || !frame.getJointPose) return

    const viewer = frame.getViewerPose(space)
    if (!viewer) return
    const at = viewer.transform.position
    head.set(at.x, at.y, at.z)
    const turn = viewer.transform.orientation
    // Measured from your head, not the floor, so it works lying down too:
    // "below" is toward your chin, "level" is level across your eyes.
    facing.set(turn.x, turn.y, turn.z, turn.w).invert()

    let hands = 0
    for (const source of frame.session.inputSources) {
      const joint = source.hand?.get('middle-finger-metacarpal')
      const pose = joint && frame.getJointPose(joint, space)
      if (!pose) continue
      const p = pose.transform.position
      ;(source.handedness === 'left' ? left : right).set(p.x, p.y, p.z)
      hands += 1
    }
    if (hands < 2) return

    const apart = left.distanceTo(right)
    const knuckles = target.copy(left).add(right).multiplyScalar(0.5)
    leftSeen.copy(left).sub(head).applyQuaternion(facing)
    rightSeen.copy(right).sub(head).applyQuaternion(facing)
    const typing =
      apart > TYPING.minApart &&
      apart < TYPING.maxApart &&
      -(leftSeen.y + rightSeen.y) / 2 > TYPING.minBelowHead &&
      Math.abs(leftSeen.y - rightSeen.y) < TYPING.maxTilt
    if (!typing) return

    // Keys sit a few centimetres under the knuckles.
    knuckles.y -= 0.03
    const yaw = Math.atan2(-(right.z - left.z), right.x - left.x)
    if (!seen.current) {
      mesh.position.copy(knuckles)
      mesh.rotation.set(0, yaw, 0)
      seen.current = true
    } else {
      const k = 1 - Math.exp(-delta * 6)
      mesh.position.lerp(knuckles, k)
      mesh.rotation.y += (yaw - mesh.rotation.y) * k
    }
  })

  return (
    // Around your hands by design, so it must not catch them.
    <mesh ref={box} visible={false} renderOrder={10} pointerEvents="none">
      <boxGeometry args={[0.6, 0.14, 0.32]} />
      {/* NoBlending writes rgba(0,0,0,0) as is: a transparent pixel, which
          the compositor fills with passthrough. */}
      <meshBasicMaterial color="black" transparent opacity={0} blending={THREE.NoBlending} depthWrite={false} />
    </mesh>
  )
}


// A ring on the floor around your feet: look down to find it. It follows
// you around the room, turning with you so its buttons stay in front.
// Buttons: the physical keyboard's see-through window, on or off; which room
// you are in; reloading the page (see below); and leaving immersive mode, which takes a second pinch within 3 s, so a stray pinch
// at the floor cannot end the session.
const RING = { inner: 0.36, outer: 0.44, button: 0.075 }

function FloorRing({
  passthrough,
  onPassthrough,
  onExit,
  world,
  onWorld,
  onReload,
}: {
  passthrough: boolean
  onPassthrough: () => void
  onExit: () => void
  world: RoomChoice
  onWorld: () => void
  onReload: () => void
}) {
  const group = useRef<THREE.Group>(null)
  const eye = useMemo(() => new THREE.Vector3(), [])
  const look = useMemo(() => new THREE.Vector3(), [])
  const [arming, setArming] = useState(false)
  const disarm = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(disarm.current), [])

  useFrame(({ camera }) => {
    const g = group.current
    if (!g) return
    camera.getWorldPosition(eye)
    camera.getWorldDirection(look).setY(0)
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1)
    look.normalize()
    // Centred a little ahead of your eyes: about where your feet are.
    const at = eye.clone().addScaledVector(look, 0.08)
    at.y = 0.01
    g.position.lerp(at, 0.05)
    const yaw = Math.atan2(-look.x, -look.z)
    let turn = yaw - g.rotation.y
    turn = Math.atan2(Math.sin(turn), Math.cos(turn))
    g.rotation.y += turn * 0.05
  })

  // On the front of the ring, left and right of straight ahead.
  const spot = (degrees: number): [number, number, number] => {
    const a = THREE.MathUtils.degToRad(degrees)
    const r = (RING.inner + RING.outer) / 2
    return [Math.sin(a) * r, 0.002, -Math.cos(a) * r]
  }
  const buttons = [
    {
      key: 'passthrough',
      at: spot(-45),
      colour: passthrough ? '#8a7a52' : '#3a3228',
      label: passthrough ? 'physical\nkeyboard on' : 'physical\nkeyboard off',
      onPress: onPassthrough,
    },
    // Which room you are in: the loft or the house. Remembered.
    {
      key: 'world',
      at: spot(-15),
      colour: '#3a3228',
      label: `room\n${world}`,
      onPress: onWorld,
    },
    // Reload the room without leaving immersive mode: everything in it is
    // built again (panels reconnect, models reload), but the page stays, so
    // the session does. A page reload ended it, and the Quest's Resume did
    // not always bring it back. Code changes arrive live anyway (Vite).
    {
      key: 'reload',
      at: spot(15),
      colour: '#3a3228',
      label: 'reload',
      onPress: onReload,
    },
    {
      key: 'exit',
      at: spot(45),
      colour: arming ? '#b8392b' : '#5a2a22',
      label: arming ? 'pinch again\nto exit' : 'exit',
      onPress: () => {
        if (arming) {
          clearTimeout(disarm.current)
          setArming(false)
          onExit()
          return
        }
        setArming(true)
        disarm.current = setTimeout(() => setArming(false), 3000)
      },
    },
  ]

  return (
    <group ref={group}>
      {/* Drawn over whatever is on the floor (a cushion, in the loft):
          no depth test, and drawn late. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} pointerEvents="none" renderOrder={20}>
        <ringGeometry args={[RING.inner, RING.outer, 96]} />
        <meshBasicMaterial color="#f4efe6" transparent opacity={0.35} depthTest={false} />
      </mesh>
      {buttons.map((button) => (
        <group
          key={button.key}
          position={button.at}
          onClick={(event) => {
            event.stopPropagation()
            button.onPress()
          }}
        >
          {/* A disc on the ring, face up, its text upright as you look down. */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} renderOrder={21}>
            <circleGeometry args={[RING.button, 48]} />
            <meshBasicMaterial color={button.colour} depthTest={false} />
          </mesh>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.0005, 0]} pointerEvents="none" renderOrder={22}>
            <ringGeometry args={[RING.button - 0.006, RING.button, 48]} />
            <meshBasicMaterial color="#f4efe6" depthTest={false} />
          </mesh>
          <Text
            position={[0, 0.001, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
            fontSize={0.018}
            color="#f4efe6"
            anchorX="center"
            anchorY="middle"
            textAlign="center"
            maxWidth={RING.button * 1.8}
            renderOrder={23}
            material-depthTest={false}
          >
            {button.label}
          </Text>
        </group>
      ))}
    </group>
  )
}



// Default places. The first two panels sit side by side, growing outward
// from a small gap in the middle, so a wide pane never slides under its
// neighbour. The third stands to the left of the first, turned to face you.
// Once a panel has been moved, it stays where it was put.
const GAP = 0.05
type Place = (width: number) => { position: [number, number, number]; yaw: number }
const besideLeft: Place = (w) => ({ position: [-(w / 2 + GAP), PANEL.y, PANEL.z], yaw: 0 })
const besideRight: Place = (w) => ({ position: [w / 2 + GAP, PANEL.y, PANEL.z], yaw: 0 })
const TURN = 0.6
const turnedLeft: Place = (w) => {
  const edge = -(panelSize(80, 24, PANEL.h).w + 3 * GAP)
  return {
    position: [edge - (w / 2) * Math.cos(TURN), PANEL.y, PANEL.z + (w / 2) * Math.sin(TURN)],
    yaw: TURN,
  }
}
// The panels a first visit opens (sessions.ts). Anything opened later is
// placed in front of you when you open it.
const DEFAULT_PLACE: Record<string, Place> = { local: besideLeft, tmux: besideRight, herdr: turnedLeft }

// What an agent's status looks like on its panel. "blocked" is the one that
// needs you: it is waiting at an approval or a question.
const STATUS_COLOUR: Record<string, string> = {
  working: '#e0af68',
  blocked: '#f7768e',
  done: '#9ece6a',
  idle: '#cbbfa8',
  unknown: '#8a7a52',
  unavailable: '#f7768e',
}
const LAYERS_ALLOWED = new URLSearchParams(location.search).get('layers') !== 'off'
const TITLE_H = 0.06
const CHIP_H = TITLE_H - 0.012
const BADGE = 0.036 // the panel's number, in a circle at the title's start (Cmd+1…)

// A pill, centred on (cx, cy): a rounded rectangle with round ends. As wide
// as it is tall, a circle.
function pill(w: number, h: number, cx = 0, cy = 0) {
  const r = Math.min(w, h) / 2
  const shape = new THREE.Shape()
  shape.moveTo(cx - w / 2 + r, cy - h / 2)
  shape.lineTo(cx + w / 2 - r, cy - h / 2)
  shape.absarc(cx + w / 2 - r, cy, r, -Math.PI / 2, Math.PI / 2, false)
  shape.lineTo(cx - w / 2 + r, cy + h / 2)
  shape.absarc(cx - w / 2 + r, cy, r, Math.PI / 2, (3 * Math.PI) / 2, false)
  return shape
}

// Pill meshes, one per size, shared.
const pills = new Map<string, THREE.ShapeGeometry>()
function pillGeometry(w: number, h: number) {
  const key = `${w}x${h}`
  if (!pills.has(key)) pills.set(key, new THREE.ShapeGeometry(pill(w, h), 16))
  return pills.get(key)!
}

// How wide a line of title text is, in metres at the title's size.
const measure = (() => {
  const g = document.createElement('canvas').getContext('2d')
  return (text: string) => {
    if (!g) return text.length * 0.012
    g.font = '100px Roboto, -apple-system, system-ui, sans-serif'
    return (g.measureText(text).width / 100) * 0.022
  }
})()
// The resize grip: the frame's bottom-right corner, grown into a rounded
// knob that sticks out past it, so it covers none of the terminal and reads
// as part of the frame. Drawn from the frame's outer corner: it starts at
// the frame's inner edge (the frame is 2 cm wide) and bulges out by OUT.
const GRIP = { IN: 0.02, OUT: 0.028, R: 0.022 }
const gripShape = (() => {
  const { IN, OUT, R } = GRIP
  const shape = new THREE.Shape()
  shape.moveTo(-IN, IN)
  shape.lineTo(-IN, -OUT)
  shape.lineTo(OUT - R, -OUT)
  shape.quadraticCurveTo(OUT, -OUT, OUT, -OUT + R)
  shape.lineTo(OUT, IN)
  shape.closePath()
  return new THREE.ShapeGeometry(shape, 8)
})()
// Three short ridges across the corner, like a grip.
const GRIP_RIDGES = [0.008, 0.017, 0.026]
const SCALE_RANGE: [number, number] = [0.35, 3]

function Shell({
  id,
  label,
  url,
  place,
  owned,
  cursor,
  onClose,
  number,
  resizable,
}: {
  id: string
  label: string
  url: string
  place: Place
  /** The bridge owns this terminal's size (local shell, SSH), so zoom can change it. */
  owned: boolean
  /** Draw the terminal's cursor (not for Herdr: its snapshots have none). */
  cursor: boolean
  onClose: () => void
  /** Its place among the open panels: Cmd+number gives it the keys. */
  number?: number
  /** Its size can be asked for from here (an iTerm2 session): − and + change
   * its rows and columns, not the panel's scale. */
  resizable?: boolean
}) {
  const [status, setStatus] = useState('starting')
  // The terminal's rows and columns, as its source last reported them.
  const grid = useRef<{ cols: number; rows: number }>(undefined)
  const [meta, setMeta] = useState<PaneMeta>()
  // A short-lived line on the title bar, e.g. a key the page could not map.
  const [note, setNote] = useState<string>()
  const zoom = useRef(loadPrefs(id).zoom ?? 0)
  const [dragging, setDragging] = useState(false)
  // A pointer is on the title row: shows the controls that are otherwise
  // hidden to keep the room quiet. Lingers a moment after.
  const [near, setNear] = useState(false)
  // Dictation into this panel: what is said is typed here, phrase by
  // phrase, and Enter is left to you.
  const dictation = useRef<Dictation>(undefined)
  // What runs in this panel, for dictation to read when a phrase arrives.
  const agent = useRef<string | null | undefined>(undefined)
  agent.current = meta?.agent
  const [hearing, setHearing] = useState<{ state: DictationState; partial: string; detail?: string }>()
  const farTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const anisotropy = useThree((state) => state.gl.capabilities.getMaxAnisotropy())
  // A panel opened from the Sessions board is focused before it mounts, so
  // read the current focus rather than assume the first panel has it.
  const [focused, setFocused] = useState(() => (document.body.dataset.vroomFocus ?? 'local') === id)
  const [size, setSize] = useState({ w: panelSize(80, 24, PANEL.h).w, h: PANEL.h })
  const [theme, setTheme] = useState(() => themeNamed(loadPrefs(id).theme))
  // Keys only reach the page while it has the keyboard. When something else
  // takes it (the Quest system UI, another window), the border must not
  // claim the panel is listening.
  const [pageHasKeys, setPageHasKeys] = useState(() => document.hasFocus())
  const frame = useRef<THREE.Group>(null)
  // True once the panel has a place of its own: a saved layout, or a drag.
  // Until then it follows the side-by-side default as its width changes.
  const placed = useRef(false)
  const texture = useRef<THREE.CanvasTexture>(null)
  const terminal = useRef<TermHandle>(null)
  const sincePaint = useRef(0)
  // Created before the first render, so the texture is this canvas and not a
  // stand-in that never gets the glyphs.
  const [canvas] = useState(() => {
    const element = document.createElement('canvas')
    element.className = 'vroom-screen'
    element.style.left = id === 'local' ? '12px' : 'auto'
    element.style.right = id === 'local' ? 'auto' : '12px'
    document.body.appendChild(element)
    return element
  })
  // In the headset the panel is a WebXR layer: the compositor draws it
  // straight to the display, instead of the page drawing it into the 3D
  // scene first and the headset resampling that again. One resampling
  // instead of two is what makes the text crisp. Where layers are not
  // available (the desktop page), the panel stays a textured mesh.
  // ?layers=off keeps the old textured-mesh panels, to compare or to get
  // around a layer problem.
  const layers = useXRSessionFeatureEnabled('layers') && LAYERS_ALLOWED
  const layerBlit = useMemo(() => blitFor(canvas), [canvas])
  // The title, drawn the same way as the terminal: next to a layer, text
  // drawn by the room looked blurry. Only its text part; the buttons stay
  // ordinary meshes so they can be pressed.
  const [titleCanvas] = useState(() => document.createElement('canvas'))
  const titleBlit = useMemo(() => blitFor(titleCanvas), [titleCanvas])

  useLayoutEffect(() => {
    const group = frame.current
    if (!group) return
    const saved = loadPrefs(id).layout
    if (saved) {
      group.position.set(...saved.position)
      group.rotation.set(0, saved.yaw, 0)
      group.scale.setScalar(saved.scale)
      placed.current = true
    }
  }, [id])

  useLayoutEffect(() => {
    const group = frame.current
    if (!group || placed.current) return
    const at = place(size.w)
    group.position.set(...at.position)
    group.rotation.set(0, at.yaw, 0)
  }, [place, size.w])

  useEffect(() => {
    const onPageFocus = () => setPageHasKeys(document.hasFocus())
    window.addEventListener('focus', onPageFocus)
    window.addEventListener('blur', onPageFocus)
    const handle = openTerm(canvas, url, setStatus, (cols, rows) => {
      grid.current = { cols, rows }
      const next = panelSize(cols, rows, PANEL.h)
      setSize(next)
      // The GPU copy of the texture was allocated at the old canvas size.
      // Disposing it makes three.js allocate a new one on the next frame.
      texture.current?.dispose()
      layerBlit.map.dispose()
    }, setMeta, owned ? zoom.current : 0, cursor)
    terminal.current = handle
    const onInput = (event: Event) => {
      if (document.body.dataset.vroomFocus === id) handle.send((event as CustomEvent<string>).detail)
    }
    const onFocus = (event: Event) => {
      const next = (event as CustomEvent<string>).detail
      document.body.dataset.vroomFocus = next
      setFocused(next === id)
    }
    // Cmd+ / Cmd- / Cmd0 from main.tsx, for whichever panel has the keyboard.
    const onZoom = (event: Event) => {
      if (document.body.dataset.vroomFocus !== id) return
      const step = (event as CustomEvent<number>).detail
      if (owned) {
        zoom.current = step === 0 ? 0 : clampZoom(zoom.current + step)
        handle.setZoom(zoom.current)
        savePrefs(id, { zoom: zoom.current })
      } else if (resizable && step !== 0 && grid.current) {
        // An iTerm2 session: ask for more or fewer rows and columns. Its
        // window on the Mac resizes too; the panel follows the new size.
        const factor = 1.15 ** -step
        const cols = Math.max(20, Math.round(grid.current.cols * factor))
        const rows = Math.max(8, Math.round(grid.current.rows * factor))
        handle.send(`resize ${cols} ${rows} zoom`)
      } else if (frame.current) {
        // A shared pane's rows and columns belong to every client attached
        // to it (iTerm2, the Herdr TUI). Scale the panel instead.
        const group = frame.current
        const scale = step === 0 ? 1 : THREE.MathUtils.clamp(group.scale.x * 1.12 ** step, SCALE_RANGE[0], SCALE_RANGE[1])
        group.scale.setScalar(scale)
        placed.current = true
        savePrefs(id, {
          layout: {
            position: [group.position.x, group.position.y, group.position.z],
            yaw: group.rotation.y,
            scale,
          },
        })
      }
    }
    let noteTimer: ReturnType<typeof setTimeout> | undefined
    const onNote = (event: Event) => {
      if (document.body.dataset.vroomFocus !== id) return
      setNote((event as CustomEvent<string>).detail)
      clearTimeout(noteTimer)
      noteTimer = setTimeout(() => setNote(undefined), 4000)
    }
    window.addEventListener('vroom-input', onInput)
    window.addEventListener('vroom-focus', onFocus)
    window.addEventListener('vroom-zoom', onZoom)
    window.addEventListener('vroom-note', onNote)
    if (document.body.dataset.vroomFocus === undefined && id === 'local') document.body.dataset.vroomFocus = id
    return () => {
      window.removeEventListener('vroom-input', onInput)
      window.removeEventListener('vroom-focus', onFocus)
      window.removeEventListener('vroom-zoom', onZoom)
      window.removeEventListener('vroom-note', onNote)
      clearTimeout(noteTimer)
      window.removeEventListener('focus', onPageFocus)
      window.removeEventListener('blur', onPageFocus)
      terminal.current = null
      handle.dispose()
      canvas.remove()
    }
  }, [canvas, id, url, owned, cursor])

  useEffect(() => {
    terminal.current?.setTheme(theme)
  }, [theme])

  // Paint in the render loop, at most 30 times a second, and upload the
  // texture only when a cell actually changed. Uploading both panels on
  // every frame was most of the lag.
  useFrame((_, delta) => {
    sincePaint.current += delta
    if (sincePaint.current < 1 / 30) return
    sincePaint.current = 0
    if (terminal.current?.paint()) {
      if (texture.current) texture.current.needsUpdate = true
      layerBlit.map.needsUpdate = true
    }
  })

  // Grabbing a panel also gives it the keyboard. The layout is saved when the
  // grab ends, not on every frame of the drag.
  const apply = (state: HandleState<unknown>, target: THREE.Object3D) => {
    defaultApply(state, target)
    if (state.first) {
      focusPanel(id)
      setDragging(true)
    }
    if (state.last) {
      setDragging(false)
      placed.current = true
      savePrefs(id, {
        layout: {
          position: [target.position.x, target.position.y, target.position.z],
          yaw: new THREE.Euler().setFromQuaternion(target.quaternion, 'YXZ').y,
          scale: target.scale.x,
        },
      })
    }
  }

  const cycleTheme = () => {
    const next = nextTheme(theme)
    setTheme(next)
    savePrefs(id, { theme: next.name })
  }

  const stopDictation = () => {
    dictation.current?.stop()
    dictation.current = undefined
    setHearing(undefined)
  }
  const toggleDictation = () => {
    if (dictation.current) return stopDictation()
    // One microphone, one panel at a time.
    window.dispatchEvent(new CustomEvent('vroom-dictate', { detail: id }))
    let spaced = false
    let lastBreak = false
    dictation.current = startDictation({
      onState: (next, detail) => {
        setHearing((current) => ({ state: next, partial: current?.partial ?? '', detail }))
        if (next === 'error') {
          dictation.current = undefined
          setTimeout(() => setHearing(undefined), 4000)
        }
      },
      onPartial: (partial) => setHearing((current) => current && { ...current, partial }),
      onFinal: (said) => {
        setHearing((current) => current && { ...current, partial: '' })
        if (!said) return
        // "New line" arrives as a line feed (Ctrl+J). Claude Code reads that
        // as a line break in its prompt; a shell would run the line, so
        // anywhere else it is a space. Enter is never pressed.
        const text = agent.current === 'claude' ? said : said.replace(/\n/g, ' ')
        // A space between phrases, as you would type it; none after a line
        // break or before punctuation said on its own ("period").
        const joined = spaced && !lastBreak && !/^[.,!?;:\n]/.test(text) ? ` ${text}` : text
        terminal.current?.send(joined)
        spaced = true
        lastBreak = text.endsWith('\n')
      },
    })
  }
  useEffect(() => {
    const onOther = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id && dictation.current) stopDictation()
    }
    window.addEventListener('vroom-dictate', onOther)
    return () => {
      window.removeEventListener('vroom-dictate', onOther)
      dictation.current?.stop()
    }
  }, [id])

  const lit = focused && pageHasKeys
  const state = focused ? (pageHasKeys ? 'focused' : 'keys paused, pinch to resume') : status
  const titleY = size.h / 2 + 0.02 + TITLE_H / 2
  const titleText = hearing
    ? `mic ${hearing.detail ?? hearing.state}${hearing.partial ? `: …${hearing.partial.slice(-70)}` : ''}`
    : (note ?? `${meta?.title ? `${label} · ${meta.title}` : label}  ·  ${state}`)
  const titleInk = lit ? '#16130f' : '#f4efe6'
  const titleBar = lit ? '#f4efe6' : focused ? '#8a7a52' : '#3a3228'
  const frameColour = titleBar
  // Everything on the title bar besides the title: a chip is a label on a
  // pill (or a circle, `round`), its centre `at` metres in from the panel's
  // right edge. The chips float: only the title has a bar behind it. In the
  // headset all of it is drawn into a WebXR layer like the terminal, so it
  // is equally sharp; the chips that can be pinched keep an invisible patch
  // in front of it to catch the pinch.
  type Chip = { key: string; at: number; w: number; label: string; bg: string; fg: string; size?: number; round?: boolean; onPress?: () => void }
  const chips: Chip[] = [
    ...(meta?.status
      ? [{ key: 'status', at: 0.66, w: 0.18, label: meta.agent ? `${meta.agent} ${meta.status}` : meta.status, bg: STATUS_COLOUR[meta.status] ?? '#8a7a52', fg: '#16130f' }]
      : []),
    // Mic: dictate into this panel; pinch again to stop. Stays in view while
    // it is listening, so you can see it is on.
    ...(near || hearing
      ? [{ key: 'mic', at: 0.49, w: 0.07, label: hearing ? 'stop' : 'mic', bg: hearing ? '#b8392b' : '#3a3228', fg: '#f4efe6', onPress: () => toggleDictation() }]
      : []),
    // Zoom: for a local shell or SSH this changes rows and columns; a shared
    // pane (tmux, Herdr, iTerm2) keeps its size for its other clients, so the
    // panel grows instead. Shown when a ray or a fingertip comes near.
    ...(near
      ? ([
          ['−', -1, 0.43],
          ['+', 1, 0.37],
        ] as const).map(([sign, step, at]) => ({
          key: sign,
          at,
          w: 0.05,
          label: sign,
          bg: '#3a3228',
          fg: '#f4efe6',
          size: 0.03,
          round: true,
          onPress: () => {
            focusPanel(id)
            window.dispatchEvent(new CustomEvent('vroom-zoom', { detail: step }))
          },
        }))
      : []),
    // The terminal keyboard in the room (TermKeyboard). Also gives this
    // panel the keys. (The font has no keyboard symbol; a word reads better.)
    // Shown, like the others, when a pointer is near.
    ...(near
      ? [
          {
            key: 'keys',
            at: 0.29,
            w: 0.07,
            label: 'keys',
            bg: '#3a3228',
            fg: '#f4efe6',
            onPress: () => {
              focusPanel(id)
              window.dispatchEvent(new CustomEvent('vroom-keyboard'))
            },
          },
        ]
      : []),
    // Theme: cycles colour schemes. Shown only when a pointer is near.
    ...(near ? [{ key: 'theme', at: 0.15, w: 0.2, label: `theme: ${theme.name}`, bg: theme.bg, fg: theme.fg, onPress: () => cycleTheme() }] : []),
    // Close: the session keeps running (tmux, Herdr, iTerm2); a local shell
    // ends. Reopening it from the Sessions board puts it back where it was.
    { key: 'close', at: 0.015, w: 0.05, label: '×', bg: '#8a3a2a', fg: '#f4efe6', size: 0.03, round: true, onPress: () => onClose() },
  ]
  const barW = size.w + 0.04
  // The title stops before the buttons; room is kept for the ones that only
  // show on approach, so it does not reflow when they appear.
  const titleMax = size.w - (meta?.status ? 0.76 : 0.535) + 0.02 - 0.03
  // The title's own bar: as long as its text (and number), up to titleMax.
  const textAt = number ? 0.03 + BADGE : 0.03
  const titleW = Math.min(textAt + measure(titleText) + 0.03, titleMax + 0.06)
  const chipW = (chip: Chip) => (chip.round ? CHIP_H : chip.w)
  // Same pixels per metre as the terminal, so both are equally sharp.
  const density = canvas.width / size.w || 1800
  const chipDrawing = chips.map((c) => `${c.key}|${c.label}|${c.bg}|${c.fg}`).join(',')
  useLayoutEffect(() => {
    const width = Math.max(1, Math.round(barW * density))
    const height = Math.round(TITLE_H * density)
    if (titleCanvas.width !== width || titleCanvas.height !== height) {
      titleCanvas.width = width
      titleCanvas.height = height
      titleBlit.map.dispose()
    }
    const g = titleCanvas.getContext('2d')
    if (!g) return
    const font = (metres: number) => `${Math.round(metres * density)}px Roboto, -apple-system, system-ui, sans-serif`
    g.clearRect(0, 0, width, height)
    g.fillStyle = titleBar
    g.fillRect(0, 0, titleW * density, height)
    g.textBaseline = 'middle'
    g.textAlign = 'center'
    if (number) {
      g.fillStyle = titleInk
      g.beginPath()
      g.arc((0.012 + BADGE / 2) * density, height / 2, (BADGE / 2) * density, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = titleBar
      g.font = font(0.02)
      g.fillText(String(number), (0.012 + BADGE / 2) * density, height / 2)
    }
    g.textAlign = 'start'
    g.fillStyle = titleInk
    g.font = font(0.022)
    g.fillText(titleText, textAt * density, height / 2, Math.max(1, (titleW - textAt - 0.02) * density))
    const chipH = CHIP_H * density
    g.textAlign = 'center'
    for (const chip of chips) {
      const centre = (barW - 0.02 - chip.at) * density
      const w = chipW(chip) * density
      g.fillStyle = chip.bg
      g.beginPath()
      g.roundRect(centre - w / 2, (height - chipH) / 2, w, chipH, chipH / 2)
      g.fill()
      g.fillStyle = chip.fg
      g.font = font(chip.size ?? 0.022)
      g.fillText(chip.label, centre, height / 2, w - 0.01 * density)
    }
    g.textAlign = 'start'
    titleBlit.map.needsUpdate = true
    // chipDrawing stands for the chips' looks; their handlers change every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleText, titleInk, titleBar, barW, titleW, textAt, number, density, titleCanvas, titleBlit, chipDrawing])

  // Where the layer shows through the room: the title's bar and the chips,
  // nothing between them. A WebXR layer is drawn behind the room, which
  // cuts a hole for it with a mesh; @react-three/xr makes that mesh a full
  // rectangle, and there the gaps between chips would show passthrough (the
  // layer is clear there). So its geometry is swapped for these shapes, in
  // the layer mesh's unit square.
  const titleLayer = useRef<THREE.Mesh>(null)
  const screenLayer = useRef<THREE.Mesh>(null)
  useInsetHole(screenLayer, size.w, size.h, layers)
  const holeShape = `${barW}|${titleW}|${chips.map((c) => `${c.key}@${c.at}`).join(',')}`
  const hole = useMemo(() => {
    // The title's bar, square-cornered, then a pill for each chip.
    // Each a little inside what is drawn (HOLE_INSET, hole.ts), so no seam
    // of passthrough shows at the edges.
    const i = HOLE_INSET
    const shapes = [
      new THREE.Shape()
        .moveTo(-barW / 2 + i, -TITLE_H / 2 + i)
        .lineTo(-barW / 2 + titleW - i, -TITLE_H / 2 + i)
        .lineTo(-barW / 2 + titleW - i, TITLE_H / 2 - i)
        .lineTo(-barW / 2 + i, TITLE_H / 2 - i)
        .closePath() as THREE.Shape,
    ]
    for (const chip of chips) shapes.push(pill(chipW(chip) - 2 * i, CHIP_H - 2 * i, size.w / 2 - chip.at, 0))
    const geometry = new THREE.ShapeGeometry(shapes, 16)
    geometry.scale(1 / barW, 1 / TITLE_H, 1)
    return geometry
    // holeShape stands for the chips' places.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holeShape])
  useLayoutEffect(() => {
    const mesh = titleLayer.current
    if (!mesh) return
    const before = mesh.geometry
    mesh.geometry = hole
    return () => {
      if (mesh.geometry === hole) mesh.geometry = before
    }
  }, [hole, layers])
  useEffect(() => () => hole.dispose(), [hole])

  return (
    <group ref={frame}>
      {/* The title row: pointing at it (not at the terminal) shows the
          buttons that are otherwise hidden. An invisible strip across the
          whole bar, a little taller, catches a pointer in the gaps. */}
      <group
        onPointerEnter={() => {
          clearTimeout(farTimer.current)
          setNear(true)
        }}
        onPointerLeave={() => {
          clearTimeout(farTimer.current)
          farTimer.current = setTimeout(() => setNear(false), 1500)
        }}
      >
      <mesh position={[0, titleY + 0.01, -0.008]}>
        <planeGeometry args={[barW, TITLE_H + 0.03]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      {/* Title bar: grab to move. Turns with the controller around the
          vertical axis only, so panels stay upright. */}
      <Handle targetRef={frame} apply={apply} scale={false} rotate={{ x: false, y: true, z: false }}>
        <mesh position={[-barW / 2 + titleW / 2, titleY, -0.006]}>
          <planeGeometry args={[titleW, TITLE_H]} />
          <meshBasicMaterial color={titleBar} />
        </mesh>
        {dragging && <DragCatcher position={[0, titleY, -0.02]} />}
      </Handle>
      {layers && (
        <XRLayer
          ref={titleLayer}
          position={[0, titleY, 0.001]}
          scale={[barW, TITLE_H, 1]}
          pixelWidth={titleCanvas.width}
          pixelHeight={titleCanvas.height}
          dpr={1}
          quality="text-optimized"
          // Grabs go through to the title bar behind it.
          pointerEvents="none"
          customRender={(target, state) => state.gl.render(titleBlit.scene, titleBlit.camera)}
        />
      )}
      {!layers && (
        <>
          {number !== undefined && (
            <group position={[-barW / 2 + 0.012 + BADGE / 2, titleY, 0.001]}>
              <mesh>
                <circleGeometry args={[BADGE / 2, 32]} />
                <meshBasicMaterial color={titleInk} />
              </mesh>
              <Text position={[0, 0, 0.001]} fontSize={0.02} color={titleBar} anchorX="center" anchorY="middle">
                {String(number)}
              </Text>
            </group>
          )}
          <Text position={[-barW / 2 + textAt, titleY, 0.001]} fontSize={0.022} color={titleInk} anchorX="left" anchorY="middle">
            {titleText}
          </Text>
        </>
      )}
      {chips.map((chip) => (
        <group
          key={chip.key}
          position={[size.w / 2 - chip.at, titleY, 0.002]}
          onClick={
            chip.onPress &&
            ((event) => {
              event.stopPropagation()
              chip.onPress?.()
            })
          }
        >
          <mesh geometry={pillGeometry(chipW(chip), CHIP_H)}>
            {/* In the headset the layer shows it; this only catches pinches. */}
            <meshBasicMaterial color={chip.bg} visible={!layers} />
          </mesh>
          {!layers && (
            <Text position={[0, 0, 0.001]} fontSize={chip.size ?? 0.022} color={chip.fg} anchorX="center" anchorY="middle">
              {chip.label}
            </Text>
          )}
        </group>
      ))}
      </group>

      <mesh position={[0, 0, -0.012]}>
        <planeGeometry args={[size.w + 0.04, size.h + 0.04]} />
        <meshBasicMaterial color={frameColour} />
      </mesh>
      {/* Pinches on the screen are caught by this invisible sheet, not by
          the layer: on the headset, the layer reported none of them. */}
      {layers && (
        <mesh
          position={[0, 0, 0.002]}
          onClick={(event) => {
            event.stopPropagation()
            focusPanel(id)
            terminal.current?.restart()
          }}
        >
          <planeGeometry args={[size.w, size.h]} />
          <meshBasicMaterial visible={false} />
        </mesh>
      )}
      {layers ? (
        <XRLayer
          ref={screenLayer}
          scale={[size.w, size.h, 1]}
          // One layer pixel per canvas pixel.
          pixelWidth={canvas.width}
          pixelHeight={canvas.height}
          dpr={1}
          quality="text-optimized"
          customRender={(target, state) => state.gl.render(layerBlit.scene, layerBlit.camera)}
          pointerEvents="none"
        />
      ) : (
        <mesh
          onClick={(event) => {
            event.stopPropagation()
            focusPanel(id)
            terminal.current?.restart()
          }}
        >
          <planeGeometry args={[size.w, size.h]} />
          <meshBasicMaterial color="#ffffff">
            {/* Anisotropic filtering keeps text crisp on a panel seen at an angle. */}
            <canvasTexture ref={texture} attach="map" args={[canvas]} colorSpace={THREE.SRGBColorSpace} anisotropy={anisotropy} />
          </meshBasicMaterial>
        </mesh>
      )}

      {/* Corner grip: drag outward to make the panel bigger, inward to
          shrink it. Keeps its shape; the terminal stays the same size in
          rows and columns, the text just gets larger. */}
      <Handle
        targetRef={frame}
        apply={apply}
        translate="as-scale"
        rotate={false}
        scale={{ uniform: true, x: SCALE_RANGE, y: SCALE_RANGE, z: SCALE_RANGE }}
      >
        <group position={[size.w / 2 + 0.02, -size.h / 2 - 0.02, -0.011]}>
          <mesh geometry={gripShape}>
            <meshBasicMaterial color={frameColour} />
          </mesh>
          {GRIP_RIDGES.map((d) => (
            <mesh key={d} position={[d / 2, -d / 2, 0.0005]} rotation={[0, 0, -Math.PI / 4]}>
              <planeGeometry args={[0.0022, d * 1.3]} />
              <meshBasicMaterial color={lit ? '#8a7a52' : '#f4efe6'} transparent opacity={0.55} />
            </mesh>
          ))}
        </group>
        {dragging && <DragCatcher position={[size.w / 2, -size.h / 2, -0.02]} />}
      </Handle>

    </group>
  )
}
