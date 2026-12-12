import { useFrame, useThree } from '@react-three/fiber'
import { Text } from '@react-three/drei'
import { Handle, defaultApply, type HandleState } from '@react-three/handle'
import { useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { ALCOVE, ROOM } from './Room'
import { DragCatcher } from './DragCatcher'
import { loadPrefs, savePrefs, type Layout, type World } from './layout'
import { withCode } from './auth'
import type { Catalog } from './sessions'

type Key = Catalog['keys'][number]

const CARD = { w: 0.32, h: 0.2 }
// Pinched, a card comes this far in front of your eyes, this much bigger.
// Far enough that it is not within reach of your hands.
const INSPECT = { distance: 0.75, scale: 1.9 }

// The cards hang as one set, which you can move by its handle bar (the
// place is remembered for each room). In the house the set starts on the
// tokonoma's back wall, in columns either side of the scroll. The loft has
// no free wall (it is open to the forest on three sides, and its one wall is
// hung with its own art), so there it starts on a rack beside your seat, on
// your right, turned toward you.
const HOME: Record<World, Layout> = {
  house: {
    position: [ROOM.left - ALCOVE.depth + 0.015, 1.5, (ALCOVE.from + ALCOVE.to) / 2],
    yaw: Math.PI / 2, // facing into the room
    scale: 1,
  },
  loft: { position: [1.15, 1.25, 0.1], yaw: -Math.PI / 2, scale: 1 },
}
// Half the distance between the two columns: in the house they clear the scroll.
const SPREAD: Record<World, number> = { house: 0.5, loft: 0.18 }
const ROW = CARD.h + 0.05

// A card's place in the set, from the top row's centre.
function slotFor(world: World, index: number): { position: THREE.Vector3; yaw: number } {
  const side = index % 2 === 0 ? -1 : 1
  const row = Math.floor(index / 2)
  return { position: new THREE.Vector3(side * SPREAD[world], -row * ROW, 0), yaw: 0 }
}

// A pill for the copy button.
const COPY_PILL = (() => {
  const w = 0.07
  const h = 0.026
  const r = h / 2
  const shape = new THREE.Shape()
  shape.moveTo(-w / 2 + r, -h / 2)
  shape.lineTo(w / 2 - r, -h / 2)
  shape.absarc(w / 2 - r, 0, r, -Math.PI / 2, Math.PI / 2, false)
  shape.lineTo(-w / 2 + r, h / 2)
  shape.absarc(-w / 2 + r, 0, r, Math.PI / 2, (3 * Math.PI) / 2, false)
  return new THREE.ShapeGeometry(shape, 12)
})()

// Puts a key's public half on the Mac's clipboard (bridge.py, serve_keys).
function copyPublicKey(fingerprint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(withCode(`wss://${location.host}/keys`))
    socket.addEventListener('open', () => socket.send(JSON.stringify({ copy: fingerprint })))
    socket.addEventListener('message', (event) => {
      const reply = JSON.parse(String(event.data)) as { copied?: string; error?: string }
      socket.close()
      if (reply.copied) resolve()
      else reject(new Error(reply.error ?? 'not copied'))
    })
    socket.addEventListener('error', () => reject(new Error('bridge unavailable')))
  })
}

const DAY = 86400
const YEAR = 365 * DAY

function ago(seconds: number) {
  const days = Math.floor(seconds / DAY)
  if (days < 1) return 'today'
  if (days < 60) return `${days} day${days === 1 ? '' : 's'} ago`
  if (days < 730) return `${Math.round(days / 30)} months ago`
  return `${Math.floor(days / 365)} years ago`
}

// How stale a key looks. Nothing records when a key is used, so this is
// what can be known: when it was made, the last ssh to a host that uses it
// (shell history), and whether its kind is weak. Flagged stale when it is
// old and has not been used for six months, or is weak.
function staleness(key: Key): { line: string; stale: boolean } {
  const now = Date.now() / 1000
  const parts: string[] = []
  const reasons: string[] = []
  if (key.created) parts.push(`made ${new Date(key.created * 1000).getFullYear()}`)
  parts.push(key.lastSsh ? `last ssh ${ago(now - key.lastSsh)}` : key.hosts.length ? 'no ssh in history' : 'no host uses it')
  const weak = key.type === 'DSA' || (key.type === 'RSA' && (key.bits ?? 0) < 3072)
  if (weak) reasons.push(`weak ${key.type}${key.bits ? ` ${key.bits}` : ''}`)
  const old = key.created ? now - key.created > 2 * YEAR : false
  const idle = !key.lastSsh || now - key.lastSsh > YEAR / 2
  if (old && idle) reasons.push('old and unused')
  return { line: `${parts.join(' · ')}${reasons.length ? `  ·  stale? ${reasons.join(', ')}` : ''}`, stale: reasons.length > 0 }
}

function name(key: Key) {
  if (key.file) return key.file.split('/').pop()!.replace(/\.pub$/, '')
  return key.comment || key.type
}

function Card({ keyInfo, index, hostCount, world }: { keyInfo: Key; index: number; hostCount: number; world: World }) {
  const camera = useThree((state) => state.camera)
  const group = useRef<THREE.Group>(null)
  const [inspected, setInspected] = useState(false)
  const target = useRef(slotFor(world, index))
  const lastToggle = useRef(0)

  const toggle = () => {
    // One pinch, one toggle: ignore repeats while the card is still moving.
    const now = performance.now()
    if (now - lastToggle.current < 800) return
    lastToggle.current = now
    if (inspected) {
      target.current = slotFor(world, index)
    } else {
      // In the room's coordinates, which may be tilted for lying down.
      const toRoom = new THREE.Matrix4().copy(group.current?.parent?.matrixWorld ?? new THREE.Matrix4()).invert()
      const eye = camera.getWorldPosition(new THREE.Vector3()).applyMatrix4(toRoom)
      const look = camera.getWorldDirection(new THREE.Vector3()).transformDirection(toRoom)
      target.current = {
        position: eye.clone().addScaledVector(look, INSPECT.distance),
        yaw: Math.atan2(-look.x, -look.z),
      }
    }
    setInspected(!inspected)
  }

  // Put on the wall once. As props, the position was set again on every
  // render, and the Sessions list re-renders every 5 s: an open card snapped
  // back to the wall and flew out to you again, over and over.
  useLayoutEffect(() => {
    const node = group.current
    if (!node) return
    const start = slotFor(world, index)
    target.current = start
    node.position.copy(start.position)
    node.rotation.set(0, start.yaw, 0)
  }, [index, world])

  useFrame((_, delta) => {
    const node = group.current
    if (!node) return
    const k = 1 - Math.exp(-delta * 8)
    node.position.lerp(target.current.position, k)
    let turn = target.current.yaw - node.rotation.y
    turn = Math.atan2(Math.sin(turn), Math.cos(turn)) // the short way round
    node.rotation.y += turn * k
    const scale = inspected ? INSPECT.scale : 1
    node.scale.setScalar(node.scale.x + (scale - node.scale.x) * k)
  })

  const [copied, setCopied] = useState<string>()
  const age = staleness(keyInfo)
  const everywhere = hostCount > 1 && keyInfo.hosts.length === hostCount
  const hosts = everywhere
    ? 'offered to every host'
    : keyInfo.hosts.length
      ? `used by ${keyInfo.hosts.join(', ')}`
      : 'not offered to any host in ~/.ssh/config'
  return (
    <group
      ref={group}
      // Pointing and pinching only. A card up close is within reach of your
      // fingers, and a fingertip brushing it counted as a click, flipping it
      // back and forth.
      pointerEventsType={{ deny: ['touch', 'grab'] }}
      onClick={(event) => {
        event.stopPropagation()
        toggle()
      }}
    >
      <mesh position={[0, 0, -0.004]}>
        <planeGeometry args={[CARD.w + 0.016, CARD.h + 0.016]} />
        <meshStandardMaterial color="#6f5236" />
      </mesh>
      <mesh>
        <planeGeometry args={[CARD.w, CARD.h]} />
        <meshStandardMaterial color="#efe6cf" roughness={0.9} />
      </mesh>
      <Text position={[-CARD.w / 2 + 0.014, CARD.h / 2 - 0.022, 0.001]} fontSize={0.024} color="#1d1812" anchorX="left" anchorY="middle">
        {name(keyInfo)}
      </Text>
      <Text position={[-CARD.w / 2 + 0.014, CARD.h / 2 - 0.052, 0.001]} fontSize={0.013} color="#4a3c2c" anchorX="left" anchorY="middle" maxWidth={CARD.w - 0.028}>
        {`${keyInfo.type}${keyInfo.bits ? ` · ${keyInfo.bits} bits` : ''}${keyInfo.comment ? ` · ${keyInfo.comment}` : ''}`}
      </Text>
      {/* A fingerprint has no spaces to wrap at; break it anywhere. */}
      <Text position={[-CARD.w / 2 + 0.014, -0.004, 0.001]} fontSize={0.0105} color="#1d1812" anchorX="left" anchorY="middle" maxWidth={CARD.w - 0.028} overflowWrap="break-word">
        {keyInfo.fingerprint}
      </Text>
      {/* How stale it looks: made when, last ssh when, and why it is flagged. */}
      <Text position={[-CARD.w / 2 + 0.014, -0.036, 0.001]} fontSize={0.0115} color={age.stale ? '#9a3a22' : '#4a3c2c'} anchorX="left" anchorY="middle" maxWidth={CARD.w - 0.028}>
        {age.line}
      </Text>
      <Text position={[-CARD.w / 2 + 0.014, -CARD.h / 2 + 0.05, 0.001]} fontSize={0.012} color={keyInfo.agent ? '#3d6b2a' : '#8a7a52'} anchorX="left" anchorY="middle">
        {keyInfo.agent ? 'loaded in ssh-agent' : 'not in ssh-agent'}
      </Text>
      <Text position={[-CARD.w / 2 + 0.014, -CARD.h / 2 + 0.024, 0.001]} fontSize={0.011} color="#4a3c2c" anchorX="left" anchorY="middle" maxWidth={CARD.w - 0.11}>
        {hosts}
      </Text>
      {/* Copy: the public key onto the Mac's clipboard, for GitHub or a
          server's authorized_keys. Its own pinch; the card's is to look. */}
      <group
        position={[CARD.w / 2 - 0.045, -CARD.h / 2 + 0.026, 0.002]}
        onClick={(event) => {
          event.stopPropagation()
          setCopied('copying')
          copyPublicKey(keyInfo.fingerprint)
            .then(() => setCopied('copied'))
            .catch(() => setCopied('failed'))
            .finally(() => setTimeout(() => setCopied(undefined), 2000))
        }}
      >
        <mesh geometry={COPY_PILL}>
          <meshBasicMaterial color={copied === 'copied' ? '#3d6b2a' : copied === 'failed' ? '#9a3a22' : '#4a3726'} />
        </mesh>
        <Text position={[0, 0, 0.001]} fontSize={0.012} color="#efe6cf" anchorX="center" anchorY="middle">
          {copied ?? 'copy'}
        </Text>
      </group>
    </group>
  )
}

// SSH key cards in the tokonoma: what each key is and where it is used,
// never the key itself (bridge.py, ssh_keys). Pinch one to read it up close.
export function KeyCards({ keys, hostCount, world }: { keys: Key[]; hostCount: number; world: World }) {
  const rack = useRef<THREE.Group>(null)
  const [dragging, setDragging] = useState(false)
  const shown = Math.min(keys.length, 8)
  const rows = Math.ceil(shown / 2)
  const prefs = `keys-${world}`

  useLayoutEffect(() => {
    const group = rack.current
    if (!group) return
    const at = loadPrefs(prefs).layout ?? HOME[world]
    group.position.set(...at.position)
    group.rotation.set(0, at.yaw, 0)
  }, [prefs, world])

  const apply = (state: HandleState<unknown>, target: THREE.Object3D) => {
    defaultApply(state, target)
    if (state.first) setDragging(true)
    if (state.last) {
      setDragging(false)
      savePrefs(prefs, {
        layout: {
          position: [target.position.x, target.position.y, target.position.z],
          yaw: new THREE.Euler().setFromQuaternion(target.quaternion, 'YXZ').y,
          scale: 1,
        },
      })
    }
  }

  const width = 2 * SPREAD[world] + CARD.w
  const barY = CARD.h / 2 + 0.045
  return (
    <group ref={rack}>
      {shown > 0 && (
        <>
          {/* Grab the bar to move the whole set. */}
          <Handle targetRef={rack} apply={apply} scale={false} rotate={{ x: false, y: true, z: false }}>
            <mesh position={[0, barY, -0.004]}>
              <planeGeometry args={[width, 0.045]} />
              <meshBasicMaterial color="#8a7a52" />
            </mesh>
            {dragging && <DragCatcher position={[0, barY, -0.02]} />}
          </Handle>
          <Text position={[-width / 2 + 0.012, barY, 0.001]} fontSize={0.02} color="#16130f" anchorX="left" anchorY="middle">
            SSH keys
          </Text>
        </>
      )}
      {/* In the loft, a board behind the cards and a post to the floor. */}
      {world === 'loft' && shown > 0 && (
        <>
          <mesh position={[0, CARD.h / 2 + 0.02 - (rows * ROW + 0.02) / 2, -0.012]}>
            <boxGeometry args={[width + 0.06, rows * ROW + 0.04, 0.012]} />
            <meshStandardMaterial color="#4a3726" roughness={0.8} />
          </mesh>
          <PostToFloor />
        </>
      )}
      {keys.slice(0, 8).map((key, index) => (
        <Card key={key.fingerprint} keyInfo={key} index={index} hostCount={hostCount} world={world} />
      ))}
    </group>
  )
}

// From under the rack down to the floor, wherever the rack has been moved.
function PostToFloor() {
  const post = useRef<THREE.Mesh>(null)
  const at = new THREE.Vector3()
  useFrame(() => {
    const mesh = post.current
    const parent = mesh?.parent
    if (!mesh || !parent) return
    parent.getWorldPosition(at)
    const height = Math.max(0.05, at.y - 0.25)
    mesh.scale.y = height
    mesh.position.set(0, -0.25 - height / 2, -0.03)
  })
  return (
    <mesh ref={post}>
      <boxGeometry args={[0.05, 1, 0.05]} />
      <meshStandardMaterial color="#3a2a1c" roughness={0.8} />
    </mesh>
  )
}
