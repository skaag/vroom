import * as THREE from 'three'
import type { Layout } from './layout'

// The one place a panel's place is written down and read back: position,
// yaw (or the full quaternion, for things that turn any way), and scale.
// Every movable thing in the room saves through layoutOf and restores
// through placeAt, so the format cannot drift between them.

export function placeAt(group: THREE.Group, at: Layout) {
  group.position.set(...at.position)
  if (at.quaternion) group.quaternion.set(...at.quaternion)
  else group.rotation.set(0, at.yaw, 0)
  group.scale.setScalar(at.scale)
}

/** A layout from an object's current transform. `quaternion` keeps the full
 * orientation (the keyboard), instead of just the yaw. */
export function layoutOf(target: THREE.Object3D, quaternion = false): Layout {
  const q = target.quaternion
  return {
    position: [target.position.x, target.position.y, target.position.z],
    yaw: new THREE.Euler().setFromQuaternion(q, 'YXZ').y,
    scale: target.scale.x,
    ...(quaternion ? { quaternion: [q.x, q.y, q.z, q.w] as [number, number, number, number] } : {}),
  }
}
