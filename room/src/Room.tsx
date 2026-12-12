import { useFrame } from '@react-three/fiber'
import { useGLTF, useTexture } from '@react-three/drei'
import { useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { loadPrefs, savePrefs, type World } from './layout'

// A Japanese living room, built from boxes and planes with drawn textures
// rather than a downloaded model, so it stays light on a Quest.
//
// You sit at the origin facing -z, where the panels are. Right (+x) is the
// garden wall: four shoji that slide open onto a veranda and the garden.
// Left (-x) holds the tokonoma, the alcove where key cards and notes will
// live. Everything is in metres.
export const ROOM = { left: -2.7, right: 2.7, front: -2.7, back: 1.8, ceiling: 2.5, kamoi: 1.8 }
const WIDTH = ROOM.right - ROOM.left
const DEPTH = ROOM.back - ROOM.front

const HINOKI = '#c9a877' // pale cypress: frames, ceiling
const POST = '#8b6a43' // darker, aged posts and beams
const PLASTER = '#c9b797'

// A texture drawn on a canvas once. `size` is in pixels; `repeat` tiles it.
function drawn(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, repeat?: [number, number]) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  draw(canvas.getContext('2d')!)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  if (repeat) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.repeat.set(...repeat)
  }
  return texture
}

function noise(ctx: CanvasRenderingContext2D, width: number, height: number, amount: number, count: number) {
  for (let i = 0; i < count; i++) {
    const shade = Math.random() < 0.5 ? 0 : 255
    ctx.fillStyle = `rgba(${shade},${shade},${shade},${Math.random() * amount})`
    ctx.fillRect(Math.random() * width, Math.random() * height, 1 + Math.random() * 2, 1 + Math.random() * 2)
  }
}

function useTextures() {
  return useMemo(() => {
    // Tatami: rows of woven rush running across the mat.
    const tatami = drawn(256, 512, (ctx) => {
      ctx.fillStyle = '#b9ab6a'
      ctx.fillRect(0, 0, 256, 512)
      for (let y = 0; y < 512; y += 4) {
        ctx.fillStyle = y % 8 ? 'rgba(90,80,30,0.18)' : 'rgba(255,245,190,0.12)'
        ctx.fillRect(0, y, 256, 2)
      }
      for (let x = 0; x < 256; x += 32) {
        ctx.fillStyle = 'rgba(70,60,20,0.08)'
        ctx.fillRect(x, 0, 1, 512)
      }
      noise(ctx, 256, 512, 0.08, 2500)
    })
    // The weave as height: each row of rush is a raised ridge with a groove
    // between, so the floor catches the light instead of looking printed.
    const tatamiBump = drawn(256, 512, (ctx) => {
      ctx.fillStyle = '#808080'
      ctx.fillRect(0, 0, 256, 512)
      for (let y = 0; y < 512; y += 4) {
        const ridge = ctx.createLinearGradient(0, y, 0, y + 4)
        ridge.addColorStop(0, '#3c3c3c')
        ridge.addColorStop(0.5, '#d8d8d8')
        ridge.addColorStop(1, '#3c3c3c')
        ctx.fillStyle = ridge
        ctx.fillRect(0, y, 256, 4)
      }
      // The warp threads that bind the rush, every 32 px across.
      for (let x = 0; x < 256; x += 32) {
        ctx.fillStyle = 'rgba(0,0,0,0.35)'
        ctx.fillRect(x, 0, 2, 512)
      }
      noise(ctx, 256, 512, 0.15, 3000)
    })
    tatamiBump.colorSpace = THREE.NoColorSpace
    const plaster = drawn(256, 256, (ctx) => {
      ctx.fillStyle = PLASTER
      ctx.fillRect(0, 0, 256, 256)
      noise(ctx, 256, 256, 0.1, 6000)
    }, [4, 2])
    const wood = drawn(128, 512, (ctx) => {
      ctx.fillStyle = HINOKI
      ctx.fillRect(0, 0, 128, 512)
      for (let x = 0; x < 128; x += 3) {
        ctx.fillStyle = `rgba(120,80,40,${0.05 + Math.random() * 0.08})`
        ctx.fillRect(x + Math.random() * 2, 0, 1, 512)
      }
    })
    const ceiling = drawn(512, 512, (ctx) => {
      ctx.fillStyle = '#b8966a'
      ctx.fillRect(0, 0, 512, 512)
      for (let x = 0; x < 512; x += 64) {
        ctx.fillStyle = 'rgba(60,40,20,0.35)'
        ctx.fillRect(x, 0, 2, 512)
        for (let i = 0; i < 20; i++) {
          ctx.fillStyle = `rgba(110,70,35,${0.05 + Math.random() * 0.08})`
          ctx.fillRect(x + 4 + Math.random() * 56, 0, 1, 512)
        }
      }
    }, [2, 2])
    // Shoji: paper behind a kumiko lattice, 3 bars across, 8 down.
    const shoji = drawn(256, 512, (ctx) => {
      ctx.fillStyle = '#f2ead8'
      ctx.fillRect(0, 0, 256, 512)
      noise(ctx, 256, 512, 0.04, 1500)
      ctx.fillStyle = HINOKI
      const bar = 6
      for (let i = 0; i <= 4; i++) ctx.fillRect((i * 256) / 4 - bar / 2, 0, bar, 512)
      for (let j = 0; j <= 9; j++) ctx.fillRect(0, (j * 512) / 9 - bar / 2, 256, bar)
      ctx.fillStyle = POST
      ctx.lineWidth = 16
      ctx.strokeStyle = POST
      ctx.strokeRect(0, 0, 256, 512)
    })
    // Kakejiku: a hanging scroll with a single brushed circle (enso).
    const scroll = drawn(256, 768, (ctx) => {
      ctx.fillStyle = '#5b4a36'
      ctx.fillRect(0, 0, 256, 768)
      ctx.fillStyle = '#efe6cf'
      ctx.fillRect(24, 90, 208, 560)
      ctx.strokeStyle = 'rgba(25,20,15,0.85)'
      ctx.lineCap = 'round'
      for (let pass = 0; pass < 3; pass++) {
        ctx.lineWidth = 16 - pass * 4
        ctx.beginPath()
        ctx.arc(128, 330, 70 + pass, -1.2 + pass * 0.03, 4.6)
        ctx.stroke()
      }
    })
    return { tatami, tatamiBump, plaster, wood, ceiling, shoji, scroll }
  }, [])
}

// 15 mats over 5.4 x 4.5 m. Front band: six mats lengthwise. The two bands
// behind it: three mats crosswise each.
function mats(): { x: number; z: number; along: 'x' | 'z' }[] {
  const list: { x: number; z: number; along: 'x' | 'z' }[] = []
  for (let i = 0; i < 6; i++) list.push({ x: ROOM.left + 0.45 + i * 0.9, z: ROOM.front + 0.9, along: 'z' })
  for (const z of [ROOM.front + 2.25, ROOM.front + 3.15, ROOM.back - 0.45]) {
    for (let i = 0; i < 3; i++) list.push({ x: ROOM.left + 0.9 + i * 1.8, z, along: 'x' })
  }
  return list
}

function Tatami({ texture, bump }: { texture: THREE.Texture; bump: THREE.Texture }) {
  return (
    <group>
      {mats().map((mat, index) => {
        const long = 1.8
        const short = 0.9
        const [w, d] = mat.along === 'z' ? [short, long] : [long, short]
        return (
          <group key={index} position={[mat.x, 0, mat.z]}>
            <mesh rotation={[-Math.PI / 2, 0, mat.along === 'z' ? 0 : Math.PI / 2]} position={[0, 0.001, 0]}>
              <planeGeometry args={[short - 0.004, long - 0.004]} />
              <meshStandardMaterial map={texture} bumpMap={bump} bumpScale={1.5} roughness={0.85} />
            </mesh>
            {/* Heri: the cloth binding along both long edges. */}
            {[-1, 1].map((side) => (
              <mesh
                key={side}
                position={mat.along === 'z' ? [(side * (w - 0.03)) / 2, 0.004, 0] : [0, 0.004, (side * (d - 0.03)) / 2]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={mat.along === 'z' ? [0.03, long] : [long, 0.03]} />
                <meshStandardMaterial color="#1d2230" roughness={0.8} />
              </mesh>
            ))}
          </group>
        )
      })}
    </group>
  )
}

function Post({ x, z, height = ROOM.ceiling, size = 0.11 }: { x: number; z: number; height?: number; size?: number }) {
  return (
    <mesh position={[x, height / 2, z]}>
      <boxGeometry args={[size, height, size]} />
      <meshStandardMaterial color={POST} roughness={0.7} />
    </mesh>
  )
}

// A plaster wall facing into the room, from `a` to `b` along one axis, with
// the kamoi beam at door height.
function Wall({
  axis,
  at,
  from,
  to,
  bottom = 0,
  top = ROOM.ceiling,
  texture,
  facing,
}: {
  axis: 'x' | 'z'
  at: number
  from: number
  to: number
  bottom?: number
  top?: number
  texture: THREE.Texture
  facing: 1 | -1
}) {
  const length = to - from
  const middle = (from + to) / 2
  const height = top - bottom
  const position: [number, number, number] =
    axis === 'z' ? [middle, bottom + height / 2, at] : [at, bottom + height / 2, middle]
  const rotation: [number, number, number] =
    axis === 'z' ? [0, facing === 1 ? 0 : Math.PI, 0] : [0, facing === 1 ? Math.PI / 2 : -Math.PI / 2, 0]
  return (
    <mesh position={position} rotation={rotation}>
      <planeGeometry args={[length, height]} />
      <meshStandardMaterial map={texture} roughness={1} />
    </mesh>
  )
}

function Beam({ axis, at, from, to, y, depth = 0.1 }: { axis: 'x' | 'z'; at: number; from: number; to: number; y: number; depth?: number }) {
  const length = to - from
  const middle = (from + to) / 2
  return (
    <mesh position={axis === 'z' ? [middle, y, at] : [at, y, middle]}>
      <boxGeometry args={axis === 'z' ? [length, 0.1, depth] : [depth, 0.1, length]} />
      <meshStandardMaterial color={POST} roughness={0.7} />
    </mesh>
  )
}

// Four shoji on two tracks along the garden wall. Pinch any of them: the
// middle two slide over the outer two and the garden opens up between.
// Remembered: a reload finds them as you left them, already in place.
function GardenWall({ texture, wood }: { texture: THREE.Texture; wood: THREE.Texture }) {
  const [open, setOpen] = useState(() => loadPrefs('shoji').open ?? false)
  const amount = useRef(open ? 1 : 0)
  const panels = useRef<(THREE.Mesh | null)[]>([])
  const width = DEPTH / 4
  const height = ROOM.kamoi
  const x = ROOM.right
  // Closed positions along z, and which way each slides when opening.
  const slots = [0, 1, 2, 3].map((i) => ({
    z: ROOM.front + width / 2 + i * width,
    track: i === 1 || i === 2 ? -0.03 : 0.03,
    slide: i === 1 ? -width : i === 2 ? width : 0,
  }))

  useFrame((_, delta) => {
    const target = open ? 1 : 0
    amount.current += (target - amount.current) * (1 - Math.exp(-delta * 4))
    panels.current.forEach((panel, i) => {
      if (panel) panel.position.z = slots[i].z + slots[i].slide * amount.current
    })
  })

  return (
    <group>
      {slots.map((slot, i) => (
        <mesh
          key={i}
          ref={(mesh) => {
            panels.current[i] = mesh
          }}
          position={[x + slot.track, height / 2, slot.z]}
          rotation={[0, -Math.PI / 2, 0]}
          onClick={(event) => {
            event.stopPropagation()
            setOpen(!open)
            savePrefs('shoji', { open: !open })
          }}
        >
          <planeGeometry args={[width, height]} />
          {/* Lit from outside: the paper glows a little even in shade. */}
          <meshStandardMaterial map={texture} emissive="#f2ead8" emissiveIntensity={0.18} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {/* Ranma: the lattice transom between the kamoi and the ceiling. */}
      <mesh position={[x, (ROOM.kamoi + ROOM.ceiling) / 2, (ROOM.front + ROOM.back) / 2]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[DEPTH, ROOM.ceiling - ROOM.kamoi]} />
        <meshStandardMaterial map={texture} emissive="#f2ead8" emissiveIntensity={0.12} side={THREE.DoubleSide} />
      </mesh>
      {/* Engawa: the veranda outside, and the eave overhead. */}
      <mesh position={[x + 0.6, 0, (ROOM.front + ROOM.back) / 2]} rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
        <planeGeometry args={[DEPTH, 1.2]} />
        <meshStandardMaterial map={wood} roughness={0.6} />
      </mesh>
      {/* Sloping down and away from the room; its inner edge sits above the
          ceiling, so none of it shows indoors. */}
      <mesh position={[x + 0.75, ROOM.ceiling + 0.02, (ROOM.front + ROOM.back) / 2]} rotation={[0, 0, -0.15]}>
        <boxGeometry args={[1.7, 0.04, DEPTH + 0.8]} />
        <meshStandardMaterial color="#3b2f25" />
      </mesh>
      <Post x={x} z={ROOM.front} />
      <Post x={x} z={ROOM.back} />
      <Beam axis="x" at={x} from={ROOM.front} to={ROOM.back} y={ROOM.kamoi + 0.05} />
    </group>
  )
}

// Tokonoma: an alcove in the left wall, floor raised a little, a hanging
// scroll on its back wall. Key cards and pinned notes will go here.
export const ALCOVE = { from: -0.2, to: 1.6, depth: 0.7 }

function Tokonoma({ plaster, wood, scroll }: { plaster: THREE.Texture; wood: THREE.Texture; scroll: THREE.Texture }) {
  const back = ROOM.left - ALCOVE.depth
  const middle = (ALCOVE.from + ALCOVE.to) / 2
  const width = ALCOVE.to - ALCOVE.from
  return (
    <group>
      <Wall axis="x" at={back} from={ALCOVE.from} to={ALCOVE.to} texture={plaster} facing={1} />
      <Wall axis="z" at={ALCOVE.from} from={back} to={ROOM.left} texture={plaster} facing={1} />
      <Wall axis="z" at={ALCOVE.to} from={back} to={ROOM.left} texture={plaster} facing={-1} />
      {/* Toko: the raised floor, a single board. */}
      <mesh position={[(back + ROOM.left) / 2, 0.08, middle]}>
        <boxGeometry args={[ALCOVE.depth, 0.16, width]} />
        <meshStandardMaterial map={wood} color="#a8835a" roughness={0.5} />
      </mesh>
      <mesh position={[back + 0.01, 1.25, middle]} rotation={[0, Math.PI / 2, 0]}>
        <planeGeometry args={[0.45, 1.35]} />
        <meshStandardMaterial map={scroll} roughness={0.9} />
      </mesh>
      {/* Otoshigake: the beam across the top of the opening. */}
      <mesh position={[ROOM.left, (ROOM.kamoi + ROOM.ceiling) / 2, middle]}>
        <boxGeometry args={[0.08, ROOM.ceiling - ROOM.kamoi, width]} />
        <meshStandardMaterial map={plaster} />
      </mesh>
      <Post x={ROOM.left} z={ALCOVE.from} size={0.12} />
      {/* Tokobashira: the alcove's feature post, left in its natural shape. */}
      <mesh position={[ROOM.left, ROOM.ceiling / 2, ALCOVE.to]}>
        <cylinderGeometry args={[0.07, 0.08, ROOM.ceiling, 10]} />
        <meshStandardMaterial color="#6f5236" roughness={0.6} />
      </mesh>
      <mesh position={[(back + ROOM.left) / 2, ROOM.ceiling, middle]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[ALCOVE.depth, width]} />
        <meshStandardMaterial color="#9d7c55" side={THREE.DoubleSide} />
      </mesh>
    </group>
  )
}

// The Great Wave, as a carved relief, on the back wall: the first thing you
// see when you turn around. The model is 1.9 x 1.45 m and 5 cm deep, facing
// +z; here it is scaled to 1.14 m wide and turned to face into the room.
const WAVE = { scale: 0.6, centreY: 1.25 } // top at 1.69 m, clear of the kamoi

function GreatWave() {
  const { scene } = useGLTF('/assets/great-wave.glb')
  const wall = ROOM.back - 0.02
  return (
    <group position={[0, WAVE.centreY, wall]} rotation={[0, Math.PI, 0]}>
      <primitive object={scene} scale={WAVE.scale} position={[0, 0, 0.02]} />
    </group>
  )
}

// Andon: a paper floor lamp in the corner behind you, for warm light.
function Andon() {
  const at: [number, number, number] = [ROOM.left + 0.45, 0, ROOM.back - 0.45]
  return (
    <group position={at}>
      <mesh position={[0, 0.35, 0]}>
        <boxGeometry args={[0.26, 0.5, 0.26]} />
        <meshStandardMaterial color="#f5e3b8" emissive="#ffcf7a" emissiveIntensity={1.2} />
      </mesh>
      <pointLight position={[0, 0.45, 0]} color="#ffc46b" intensity={2.2} distance={5} decay={1.6} />
    </group>
  )
}

// The world outside: "landscape forest & mountains" by dasy444 (CC-BY-4.0,
// see public/assets/CREDITS.md), with the house set down in the middle of it.
// The ground under the house is found by casting a ray straight down onto the
// terrain's solid surfaces (not the grass and tree cards), and the landscape
// is dropped so that ground sits at floor level.
// Where the house stands in the landscape. Found by surveying the terrain on
// a grid for the spot, near the middle of the scene, where the ground under
// the whole footprint (veranda included) is flattest: it varies by 19 cm
// there. `ground` is the highest point under the footprint, which the floor
// sits on; `yaw` turns the landscape so the best view is out the shoji.
const LANDSCAPE = {
  x: 2,
  z: 6,
  ground: 0.334,
  yaw: 0, // the snowy peak at sunset, framed by the open shoji
}
// Metres of open ground kept around the house and veranda.
const CLEARING = 1.5
// The ground is set this far below the floor and veranda everywhere under
// the house. Level with them, the two surfaces fought over which one shows.
const SINK = 0.06

function Landscape() {
  const { scene } = useGLTF('/assets/landscape.glb')
  useMemo(() => {
    scene.updateMatrixWorld(true)
    // The house was set down in a forest: clear the trees and grass inside
    // its footprint, the veranda, and a margin around them. They are
    // instanced, so each one is hidden by giving it zero scale. Positions are
    // checked in the house's frame: moved to its spot, turned by `yaw`.
    const clearing = new THREE.Box3(
      new THREE.Vector3(ROOM.left - ALCOVE.depth - CLEARING, -Infinity, ROOM.front - CLEARING),
      new THREE.Vector3(ROOM.right + 1.2 + CLEARING, Infinity, ROOM.back + CLEARING),
    )
    const toHouse = new THREE.Matrix4()
      .makeRotationY(LANDSCAPE.yaw)
      .multiply(new THREE.Matrix4().makeTranslation(-LANDSCAPE.x, -LANDSCAPE.ground, -LANDSCAPE.z))
    const matrix = new THREE.Matrix4()
    const at = new THREE.Vector3()
    const gone = new THREE.Matrix4().makeScale(0, 0, 0)
    scene.traverse((node) => {
      const trees = node as THREE.InstancedMesh
      if (!trees.isInstancedMesh) return
      let cleared = 0
      for (let i = 0; i < trees.count; i++) {
        trees.getMatrixAt(i, matrix)
        at.setFromMatrixPosition(matrix).applyMatrix4(trees.matrixWorld).applyMatrix4(toHouse)
        if (clearing.containsPoint(at)) {
          trees.setMatrixAt(i, gone)
          cleared++
        }
      }
      if (cleared) {
        trees.instanceMatrix.needsUpdate = true
        trees.computeBoundingSphere()
      }
    })
  }, [scene])
  return (
    <group rotation={[0, LANDSCAPE.yaw, 0]}>
      <primitive object={scene} position={[-LANDSCAPE.x, -LANDSCAPE.ground - SINK, -LANDSCAPE.z]} />
    </group>
  )
}

// Stone footing under the house. The ground under the footprint varies by
// about 19 cm; the floor sits on its highest point, and this fills the gap.
function Foundation() {
  const left = ROOM.left - ALCOVE.depth
  const right = ROOM.right + 1.2
  return (
    // Its top is 2 cm under the floor and veranda: flush with them, the
    // surfaces would flicker against each other.
    <mesh position={[(left + right) / 2, -0.32, (ROOM.front + ROOM.back) / 2]}>
      <boxGeometry args={[right - left, 0.6, ROOM.back - ROOM.front]} />
      <meshStandardMaterial color="#6e6a62" roughness={0.95} />
    </mesh>
  )
}

// Sky: a soft gradient from pale horizon to blue overhead, behind everything.
function Sky() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {},
        vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec3 vDir; void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 horizon = vec3(0.93, 0.88, 0.80);
          vec3 zenith = vec3(0.42, 0.62, 0.86);
          gl_FragColor = vec4(mix(horizon, zenith, pow(h, 0.6)), 1.0);
        }`,
      }),
    [],
  )
  return (
    <mesh material={material}>
      <sphereGeometry args={[400, 32, 16]} />
    </mesh>
  )
}

// ---- The loft, built here ----------------------------------------------

// An open studio under a high board ceiling: a wooden floor instead of
// tatami, a wall of glass onto the same forest, and a low table with
// cushions. Same footprint as the house, so it stands in the same clearing.
const LOFT_ROOM = { ceiling: 3.1, tableZ: -0.9 }

function useLoftTextures() {
  return useMemo(() => {
    // Floor boards: long planks, grain and dark seams.
    const floor = drawn(512, 512, (ctx) => {
      for (let x = 0; x < 512; x += 64) {
        ctx.fillStyle = `hsl(28 35% ${28 + Math.random() * 8}%)`
        ctx.fillRect(x, 0, 64, 512)
        ctx.fillStyle = 'rgba(20,12,5,0.55)'
        ctx.fillRect(x, 0, 2, 512)
        for (let i = 0; i < 30; i++) {
          ctx.fillStyle = `rgba(25,15,6,${0.05 + Math.random() * 0.1})`
          ctx.fillRect(x + 4 + Math.random() * 56, Math.random() * 512, 1 + Math.random() * 2, 10 + Math.random() * 80)
        }
      }
      noise(ctx, 512, 512, 0.08, 4000)
    }, [3, 3])
    // Indigo cloth for the cushions.
    const cloth = drawn(128, 128, (ctx) => {
      ctx.fillStyle = '#4a4458'
      ctx.fillRect(0, 0, 128, 128)
      noise(ctx, 128, 128, 0.14, 2500)
    })
    return { floor, cloth }
  }, [])
}

// A low table with a cup, and cushions beside it.
function LowTable({ cloth }: { cloth: THREE.Texture }) {
  const legs: [number, number][] = [
    [-0.5, -0.3],
    [0.5, -0.3],
    [-0.5, 0.3],
    [0.5, 0.3],
  ]
  return (
    <group position={[0, 0, LOFT_ROOM.tableZ]}>
      <mesh position={[0, 0.34, 0]}>
        <boxGeometry args={[1.1, 0.05, 0.7]} />
        <meshStandardMaterial color="#3b2a1c" roughness={0.45} />
      </mesh>
      {legs.map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 0.16, z]}>
          <boxGeometry args={[0.05, 0.32, 0.05]} />
          <meshStandardMaterial color="#2e2117" />
        </mesh>
      ))}
      {/* A cup, for scale. */}
      <mesh position={[0.25, 0.39, 0.1]}>
        <cylinderGeometry args={[0.035, 0.03, 0.07, 16]} />
        <meshStandardMaterial color="#e8e2d4" roughness={0.4} />
      </mesh>
      {/* Cushions: one this side of the table, one across. */}
      {([[0, 0.55], [1.0, 0]] as [number, number][]).map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 0.035, z]}>
          <boxGeometry args={[0.55, 0.07, 0.55]} />
          <meshStandardMaterial map={cloth} roughness={0.95} />
        </mesh>
      ))}
    </group>
  )
}

function LoftRoom() {
  const t = useTextures()
  const l = useLoftTextures()
  const inside: [number, number] = [ROOM.left, ROOM.right]
  const mid = (ROOM.front + ROOM.back) / 2
  return (
    <group>
      <Sky />
      <Landscape />
      <Foundation />
      <ambientLight color="#fff1dc" intensity={0.5} />
      <directionalLight position={[6, 4, -1]} color="#ffd9a8" intensity={1.3} />
      <hemisphereLight args={['#fff6e6', '#6b5a3a', 0.35]} />
      <Andon />

      {/* Floor: boards, not tatami. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, mid]}>
        <planeGeometry args={[WIDTH, DEPTH]} />
        <meshStandardMaterial map={l.floor} roughness={0.7} />
      </mesh>

      {/* Back wall, behind you. */}
      <Wall axis="z" at={ROOM.back} from={inside[0]} to={inside[1]} top={LOFT_ROOM.ceiling} texture={t.plaster} facing={-1} />
      <Beam axis="z" at={ROOM.back - 0.05} from={inside[0]} to={inside[1]} y={ROOM.kamoi + 0.05} />

      {/* Left wall: plaster, with two shoji mounted on it. */}
      <Wall axis="x" at={ROOM.left} from={ROOM.front} to={ROOM.back} top={LOFT_ROOM.ceiling} texture={t.plaster} facing={1} />
      {[ROOM.front + 1.3, ROOM.front + 2.2].map((z) => (
        <mesh key={z} position={[ROOM.left + 0.012, ROOM.kamoi / 2, z]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[0.9, ROOM.kamoi]} />
          <meshStandardMaterial map={t.shoji} emissive="#f2ead8" emissiveIntensity={0.15} side={THREE.DoubleSide} />
        </mesh>
      ))}

      {/* Front wall, behind the panels: plaster, a band of shoji between. */}
      <Wall axis="z" at={ROOM.front} from={inside[0]} to={inside[1]} top={LOFT_ROOM.ceiling} texture={t.plaster} facing={1} />
      <mesh position={[0, (0.9 + ROOM.kamoi) / 2, ROOM.front + 0.012]}>
        <planeGeometry args={[WIDTH - 0.2, ROOM.kamoi - 0.9]} />
        <meshStandardMaterial map={t.shoji} emissive="#f2ead8" emissiveIntensity={0.12} side={THREE.DoubleSide} />
      </mesh>

      {/* Right wall: glass onto the forest, with dark mullions. */}
      <mesh position={[ROOM.right, LOFT_ROOM.ceiling / 2, mid]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[DEPTH, LOFT_ROOM.ceiling]} />
        <meshStandardMaterial color="#cfe3e8" transparent opacity={0.14} roughness={0.05} side={THREE.DoubleSide} />
      </mesh>
      {[ROOM.front + 0.9, mid, ROOM.back - 0.9].map((z) => (
        <Post key={z} x={ROOM.right} z={z} height={LOFT_ROOM.ceiling} />
      ))}
      {[1.0, 2.2].map((y) => (
        <Beam key={y} axis="z" at={ROOM.right} from={ROOM.front} to={ROOM.back} y={y} depth={0.06} />
      ))}

      {/* Corner posts, tall. */}
      <Post x={ROOM.left} z={ROOM.front} height={LOFT_ROOM.ceiling} />
      <Post x={ROOM.left} z={ROOM.back} height={LOFT_ROOM.ceiling} />
      <Post x={ROOM.right} z={ROOM.front} height={LOFT_ROOM.ceiling} />
      <Post x={ROOM.right} z={ROOM.back} height={LOFT_ROOM.ceiling} />

      {/* Ceiling: boards, higher than the house's, with heavy beams. */}
      <mesh position={[0, LOFT_ROOM.ceiling, mid]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[WIDTH, DEPTH]} />
        <meshStandardMaterial map={t.ceiling} side={THREE.DoubleSide} />
      </mesh>
      {[ROOM.front + 0.9, mid, ROOM.back - 0.9].map((z) => (
        <mesh key={z} position={[0, LOFT_ROOM.ceiling - 0.09, z]}>
          <boxGeometry args={[WIDTH, 0.18, 0.12]} />
          <meshStandardMaterial color="#4a3726" roughness={0.8} />
        </mesh>
      ))}

      <LowTable cloth={l.cloth} />

      {/* A paper lamp hanging over the table. */}
      <group position={[0, LOFT_ROOM.ceiling, LOFT_ROOM.tableZ]}>
        <mesh position={[0, -0.5, 0]}>
          <cylinderGeometry args={[0.015, 0.015, 1.0, 6]} />
          <meshBasicMaterial color="#26201a" />
        </mesh>
        <mesh position={[0, -1.1, 0]}>
          <cylinderGeometry args={[0.16, 0.22, 0.24, 24, 1, true]} />
          <meshStandardMaterial color="#f5e3b8" emissive="#ffcf7a" emissiveIntensity={1.1} side={THREE.DoubleSide} />
        </mesh>
        <pointLight position={[0, -1.15, 0]} color="#ffc46b" intensity={2} distance={5} decay={1.6} />
      </group>
    </group>
  )
}

// Two rooms to choose from (the floor ring's room button), both built here:
// the loft, an open studio, or the house in the mountain landscape.
export function Room({ world }: { world: World }) {
  return world === 'loft' ? <LoftRoom /> : <HouseRoom />
}

// The house: tatami, a tokonoma, shoji onto the garden.
function HouseRoom() {
  const t = useTextures()
  const inside: [number, number] = [ROOM.left, ROOM.right]
  return (
    <group>
      <Sky />
      <Landscape />
      <Foundation />
      <ambientLight color="#fff1dc" intensity={0.55} />
      {/* Late sun from the garden side. */}
      <directionalLight position={[6, 4, -1]} color="#ffd9a8" intensity={1.4} />
      <hemisphereLight args={['#fff6e6', '#6b5a3a', 0.35]} />
      <Andon />
      <GreatWave />

      <Tatami texture={t.tatami} bump={t.tatamiBump} />

      {/* Front wall, behind the panels. */}
      <Wall axis="z" at={ROOM.front} from={inside[0]} to={inside[1]} texture={t.plaster} facing={1} />
      <Beam axis="z" at={ROOM.front + 0.05} from={inside[0]} to={inside[1]} y={ROOM.kamoi + 0.05} />
      {/* Back wall, behind you. */}
      <Wall axis="z" at={ROOM.back} from={inside[0]} to={inside[1]} texture={t.plaster} facing={-1} />
      <Beam axis="z" at={ROOM.back - 0.05} from={inside[0]} to={inside[1]} y={ROOM.kamoi + 0.05} />
      {/* Left wall, around the tokonoma. */}
      <Wall axis="x" at={ROOM.left} from={ROOM.front} to={ALCOVE.from} texture={t.plaster} facing={1} />
      <Wall axis="x" at={ROOM.left} from={ALCOVE.to} to={ROOM.back} texture={t.plaster} facing={1} />
      <Beam axis="x" at={ROOM.left + 0.05} from={ROOM.front} to={ALCOVE.from} y={ROOM.kamoi + 0.05} />
      <Beam axis="x" at={ROOM.left + 0.05} from={ALCOVE.to} to={ROOM.back} y={ROOM.kamoi + 0.05} />
      <Tokonoma plaster={t.plaster} wood={t.wood} scroll={t.scroll} />
      <GardenWall texture={t.shoji} wood={t.wood} />

      <Post x={ROOM.left} z={ROOM.front} />
      <Post x={ROOM.left} z={ROOM.back} />
      <Post x={0} z={ROOM.front} />

      {/* Ceiling: boards with battens. */}
      <mesh position={[0, ROOM.ceiling, (ROOM.front + ROOM.back) / 2]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[WIDTH, DEPTH]} />
        <meshStandardMaterial map={t.ceiling} side={THREE.DoubleSide} />
      </mesh>
    </group>
  )
}
