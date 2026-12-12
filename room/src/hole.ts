import { useEffect, useLayoutEffect, useMemo, type RefObject } from 'react'
import * as THREE from 'three'

// A WebXR layer is drawn behind the room, which cuts a hole for it with the
// layer's mesh (@react-three/xr makes it the layer's own rectangle). The room
// and the compositor draw that edge a little differently, so an exact hole
// showed a hairline of passthrough around every layer. Holes are cut this
// much smaller on every side instead: the frame covers the layer's edge.
// The compositor also redraws a layer for where your head is a moment later
// than the room was drawn, so while you move its edge shifts a little: the
// screens get a wider margin (the terminal has 4 mm of empty margin at its
// top and bottom, so no text is covered), the title bar a narrow one.
export const HOLE_INSET = 0.0015 // metres, the title bar's pills and tab
export const SCREEN_INSET = 0.0035 // metres, a terminal or a browser

/** Cuts the layer's hole `inset` inside its width × height (metres). */
export function useInsetHole(ref: RefObject<THREE.Mesh | null>, width: number, height: number, on: boolean, inset = SCREEN_INSET) {
  const geometry = useMemo(
    () => new THREE.PlaneGeometry(Math.max(0.01, 1 - (2 * inset) / width), Math.max(0.01, 1 - (2 * inset) / height)),
    [width, height, inset],
  )
  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh || !on) return
    const before = mesh.geometry
    mesh.geometry = geometry
    return () => {
      if (mesh.geometry === geometry) mesh.geometry = before
    }
  }, [ref, geometry, on])
  useEffect(() => () => geometry.dispose(), [geometry])
}
