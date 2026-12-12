import { Text } from '@react-three/drei'
import { Handle, defaultApply, type HandleState } from '@react-three/handle'
import { useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { DragCatcher } from './DragCatcher'
import { loadPrefs, savePrefs, type Layout } from './layout'

// A keyboard for terminal work, drawn in the room. The Quest's own keyboard
// has no Esc, no Ctrl, no arrows, and covers the view; this one sits below
// the panels like a laptop keyboard. Poke keys with a fingertip, or point
// and pinch with a controller. What it types goes to the focused panel,
// exactly like a physical keyboard (main.tsx sends `vroom-input`).

const U = 0.042 // one key, in metres
const GAP = 0.005
const DEFAULT: Layout = { position: [0, 0.9, -0.5], yaw: 0, scale: 1 }
const TILT = -0.9 // tipped back toward you, like a keyboard on a desk

type Mod = 'shift' | 'ctrl' | 'alt'
type Key =
  | { kind: 'char'; label: string; char: string; w?: number }
  | { kind: 'send'; label: string; bytes: string; w?: number; shifted?: string }
  | { kind: 'mod'; label: string; mod: Mod; w?: number }

const char = (c: string, w?: number): Key => ({ kind: 'char', label: c, char: c, w })
const send = (label: string, bytes: string, w?: number, shifted?: string): Key => ({ kind: 'send', label, bytes, w, shifted })
const mod = (label: string, m: Mod, w?: number): Key => ({ kind: 'mod', label, mod: m, w })

// Every row is 14.6 keys wide and they share a left edge, so keys line up
// in columns (↓ under ↑, → under Del).
const ROWS: Key[][] = [
  // What a terminal wants often and a normal keyboard hides behind chords.
  [
    send('Esc', '\x1b'), send('^C', '\x03'), send('^D', '\x04'), send('^Z', '\x1a'),
    send('^L', '\x0c'), send('^R', '\x12'), send('^A', '\x01'), send('^E', '\x05'),
    send('^U', '\x15'), send('^W', '\x17'), send('PgUp', '\x1b[5~', 1.15), send('PgDn', '\x1b[6~', 1.15),
    send('Home', '\x1b[H', 1.15), send('End', '\x1b[F', 1.15),
  ],
  [...'`1234567890-='.split('').map((c) => char(c)), send('⌫', '\x7f', 1.6)],
  [send('Tab', '\t', 1.6, '\x1b[Z'), ...'qwertyuiop[]\\'.split('').map((c) => char(c))],
  [mod('Ctrl', 'ctrl', 1.75), ...'asdfghjkl;\''.split('').map((c) => char(c)), send('⏎', '\r', 1.85, '\x1b\r')],
  [mod('Shift', 'shift', 2.3), ...'zxcvbnm,./'.split('').map((c) => char(c)), send('↑', '\x1b[A', 1), send('Del', '\x1b[3~', 1.3)],
  // ↓ sits under ↑, and → ends under Del.
  [mod('Alt', 'alt', 1.5), char(' ', 9.8), send('←', '\x1b[D'), send('↓', '\x1b[B'), send('→', '\x1b[C', 1.3)],
]

const SHIFTED: Record<string, string> = {
  '`': '~', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(',
  '0': ')', '-': '_', '=': '+', '[': '{', ']': '}', '\\': '|', ';': ':', "'": '"', ',': '<', '.': '>', '/': '?',
}

function type(bytes: string) {
  window.dispatchEvent(new CustomEvent('vroom-input', { detail: bytes }))
}

/** Bytes for a character key under the current modifiers, as a terminal expects. */
function bytesFor(c: string, mods: Set<Mod>): string {
  let out = mods.has('shift') ? (SHIFTED[c] ?? c.toUpperCase()) : c
  if (mods.has('ctrl')) {
    if (out === ' ') out = '\x00'
    else {
      const code = out.toUpperCase().charCodeAt(0)
      if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64)
    }
  }
  return mods.has('alt') ? `\x1b${out}` : out
}

function KeyCap({
  k,
  x,
  y,
  lit,
  label,
  onPress,
}: {
  k: Key
  x: number
  y: number
  lit: boolean
  label: string
  onPress: () => void
}) {
  const [down, setDown] = useState(false)
  const last = useRef(0)
  const w = (k.w ?? 1) * U + ((k.w ?? 1) - 1) * GAP
  const hit = () => {
    const now = performance.now()
    if (now - last.current < 120) return // one press, even if two pointers report it
    last.current = now
    setDown(true)
    setTimeout(() => setDown(false), 110)
    onPress()
  }
  return (
    <group
      position={[x + w / 2, y, 0]}
      // A fingertip presses on contact, like a real key. Waiting for a
      // click missed most pokes: a click needs down and up within a short
      // time, and a finger resting on a key takes longer than that.
      onPointerDown={(event) => {
        if (event.pointerType !== 'touch') return
        event.stopPropagation()
        hit()
      }}
      // A controller ray, a pinch, or the mouse: on click, as usual.
      onClick={(event) => {
        event.stopPropagation()
        if ((event as unknown as { pointerType?: string }).pointerType === 'touch') return
        hit()
      }}
    >
      <mesh position={[0, 0, down ? -0.003 : 0]}>
        <boxGeometry args={[w, U, 0.008]} />
        <meshStandardMaterial color={down ? '#f4efe6' : lit ? '#8a7a52' : k.kind === 'char' ? '#2a241c' : '#3a3228'} />
      </mesh>
      <Text
        position={[0, 0, down ? 0.002 : 0.0045]}
        // The label font has ← and → but no ↑ or ↓: draw those as a turned →.
        rotation={[0, 0, label === '↑' ? Math.PI / 2 : label === '↓' ? -Math.PI / 2 : 0]}
        fontSize={label.length > 2 ? 0.013 : 0.018}
        color={down ? '#16130f' : '#f4efe6'}
        anchorX="center"
        anchorY="middle"
      >
        {label === '↑' || label === '↓' ? '→' : label}
      </Text>
    </group>
  )
}

export function TermKeyboard({ visible, onHide }: { visible: boolean; onHide: () => void }) {
  const [mods, setMods] = useState<Set<Mod>>(new Set())
  const [locked, setLocked] = useState<Set<Mod>>(new Set())
  const lastTap = useRef<{ mod: Mod; at: number }>(undefined)
  const [dragging, setDragging] = useState(false)
  const frame = useRef<THREE.Group>(null)

  useLayoutEffect(() => {
    const group = frame.current
    if (!group) return
    const at = loadPrefs('keyboard').layout ?? DEFAULT
    group.position.set(...at.position)
    if (at.quaternion) group.quaternion.set(...at.quaternion)
    else group.rotation.set(0, at.yaw, 0)
    group.scale.setScalar(at.scale)
  }, [visible])

  const apply = (state: HandleState<unknown>, target: THREE.Object3D) => {
    defaultApply(state, target)
    if (state.first) setDragging(true)
    if (state.last) {
      setDragging(false)
      const q = target.quaternion
      savePrefs('keyboard', {
        layout: {
          position: [target.position.x, target.position.y, target.position.z],
          yaw: new THREE.Euler().setFromQuaternion(q, 'YXZ').y,
          quaternion: [q.x, q.y, q.z, q.w],
          scale: target.scale.x,
        },
      })
    }
  }

  const press = (k: Key) => {
    if (k.kind === 'mod') {
      // Tap: for the next key. Double-tap: stays on until tapped again.
      const now = performance.now()
      const double = lastTap.current?.mod === k.mod && now - lastTap.current.at < 400
      lastTap.current = { mod: k.mod, at: now }
      if (locked.has(k.mod)) {
        setLocked((s) => new Set([...s].filter((m) => m !== k.mod)))
        setMods((s) => new Set([...s].filter((m) => m !== k.mod)))
      } else if (double) {
        setLocked((s) => new Set(s).add(k.mod))
        setMods((s) => new Set(s).add(k.mod))
      } else {
        setMods((s) => {
          const next = new Set(s)
          if (next.has(k.mod)) next.delete(k.mod)
          else next.add(k.mod)
          return next
        })
      }
      return
    }
    if (k.kind === 'char') type(bytesFor(k.char, mods))
    else type(mods.has('shift') && k.shifted ? k.shifted : k.bytes)
    // One-shot modifiers are used up by a key; locked ones stay.
    setMods(new Set(locked))
  }

  if (!visible) return null

  const rowWidth = (row: Key[]) => row.reduce((sum, k) => sum + (k.w ?? 1) * U + (k.w ?? 1) * GAP, -GAP)
  const HANDLE = 0.05 // tall enough to grab without aiming
  const width = Math.max(...ROWS.map(rowWidth))
  const height = ROWS.length * (U + GAP) - GAP
  const shift = mods.has('shift')

  return (
    <group ref={frame}>
      <group rotation={[TILT, 0, 0]}>
        {/* Handle: grab to move and turn it any way (it is a keyboard you
            might hold at any angle, lying down too). × hides it. */}
        <Handle targetRef={frame} apply={apply} scale={false} rotate>
          <mesh position={[0, height / 2 + 0.015 + HANDLE / 2, -0.002]}>
            <planeGeometry args={[width + 0.03, HANDLE]} />
            <meshBasicMaterial color="#8a7a52" />
          </mesh>
          {dragging && <DragCatcher position={[0, height / 2 + 0.015 + HANDLE / 2, -0.02]} />}
        </Handle>
        <Text position={[-width / 2, height / 2 + 0.015 + HANDLE / 2, 0.001]} fontSize={0.018} color="#16130f" anchorX="left" anchorY="middle">
          {`keyboard${mods.size ? `  ·  ${[...mods].join(' + ')}${locked.size ? ' (locked)' : ''}` : ''}`}
        </Text>
        <group
          position={[width / 2 - 0.02, height / 2 + 0.015 + HANDLE / 2, 0.002]}
          onClick={(event) => {
            event.stopPropagation()
            onHide()
          }}
        >
          <mesh>
            <planeGeometry args={[0.04, HANDLE - 0.012]} />
            <meshBasicMaterial color="#8a3a2a" />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.02} color="#f4efe6" anchorX="center" anchorY="middle">
            ×
          </Text>
        </group>

        {/* Tray under the keys. */}
        <mesh position={[0, 0, -0.008]}>
          <boxGeometry args={[width + 0.03, height + 0.03, 0.006]} />
          <meshStandardMaterial color="#1a1612" />
        </mesh>

        {ROWS.map((row, r) => {
          const y = height / 2 - U / 2 - r * (U + GAP)
          let x = -width / 2
          return row.map((k, i) => {
            const at = x
            x += (k.w ?? 1) * U + (k.w ?? 1) * GAP
            const label =
              k.kind === 'char'
                ? k.char === ' '
                  ? 'space'
                  : shift
                    ? (SHIFTED[k.char] ?? k.char.toUpperCase())
                    : k.char
                : k.label
            return (
              <KeyCap
                key={`${r}:${i}`}
                k={k}
                x={at}
                y={y}
                lit={k.kind === 'mod' && mods.has(k.mod)}
                label={label}
                onPress={() => press(k)}
              />
            )
          })
        })}
      </group>
    </group>
  )
}
