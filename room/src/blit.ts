import * as THREE from 'three'

// Copies a canvas into a WebXR layer. The canvas is sRGB already; copied
// byte for byte (no colour conversion either way), which is what the
// compositor expects.
export function blitFor(canvas: HTMLCanvasElement) {
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.NoColorSpace
  map.generateMipmaps = false
  map.minFilter = THREE.LinearFilter
  const scene = new THREE.Scene()
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map, toneMapped: false })))
  const camera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0, 1)
  camera.position.z = 0.5
  return { map, scene, camera }
}
