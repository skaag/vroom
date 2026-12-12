import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { layoutOf, placeAt } from '../placement'

describe('placement', () => {
  it('round-trips a yaw layout', () => {
    const group = new THREE.Group()
    group.position.set(1, 2, 3)
    group.rotation.set(0, 0.7, 0)
    group.scale.setScalar(2)
    const at = layoutOf(group)
    expect(at).toEqual({ position: [1, 2, 3], yaw: 0.7, scale: 2 })

    const other = new THREE.Group()
    placeAt(other, at)
    expect(other.position.toArray()).toEqual([1, 2, 3])
    expect(other.rotation.y).toBeCloseTo(0.7)
    expect(other.scale.x).toBe(2)
  })

  it('keeps the full orientation when asked', () => {
    const group = new THREE.Group()
    group.quaternion.setFromEuler(new THREE.Euler(0.3, 0.5, 0.2))
    const at = layoutOf(group, true)
    expect(at.quaternion).toHaveLength(4)
    const other = new THREE.Group()
    placeAt(other, at)
    expect(other.quaternion.angleTo(group.quaternion)).toBeCloseTo(0)
  })

  it('turns a yaw-only layout upright', () => {
    const group = new THREE.Group()
    group.rotation.set(1, 0.5, 1)
    placeAt(group, { position: [0, 0, 0], yaw: 0.5, scale: 1 })
    expect(group.rotation.x).toBe(0)
    expect(group.rotation.z).toBe(0)
    expect(group.rotation.y).toBeCloseTo(0.5)
  })
})
