import { useFrame } from '@react-three/fiber'
import { useRef, useState } from 'react'
import * as THREE from 'three'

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
export function KeyboardWindow({ enabled }: { enabled: boolean }) {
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


