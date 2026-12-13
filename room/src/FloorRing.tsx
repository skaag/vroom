import { Text } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import type { World } from './layout'

// A ring on the floor around your feet: look down to find it. It follows
// you around the room, turning with you so its buttons stay in front.
// Buttons: the physical keyboard's see-through window, on or off; which room
// you are in; reloading the page (see below); and leaving immersive mode, which takes a second pinch within 3 s, so a stray pinch
// at the floor cannot end the session.
const RING = { inner: 0.36, outer: 0.44, button: 0.075 }

export function FloorRing({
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
  world: World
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



