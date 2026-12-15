// Grow two sub-branch levels from tree branch tips (extracted from the GLB)
// and sprinkle leaf clumps along them for uniform foliage.
// Usage: node gen-trees.mjs [replace]   (replace=1 adds del() for twigs from a previous run)
import { readFileSync, writeFileSync } from 'node:fs'

const REPLACE = process.argv[2] === 'replace'
const GLB = '/var/folders/x8/qvmkv71x1mzcsn04ydl82lsc0000gn/T/opencode/desk-viewer/quiet-desk.glb'
const OUT = '/var/folders/x8/qvmkv71x1mzcsn04ydl82lsc0000gn/T/opencode/desk-viewer/leaf-rebuild.txt'

const b = readFileSync(GLB)
const jsonLen = b.readUInt32LE(12)
const json = JSON.parse(b.slice(20, 20 + jsonLen).toString())
const bin = b.slice(20 + jsonLen + 8)

const ident = () => [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
function mul(a, c) {
  const r = new Array(16).fill(0)
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
    let s = 0
    for (let k = 0; k < 4; k++) s += a[k*4+row] * c[col*4+k]
    r[col*4+row] = s
  }
  return r
}
function nodeMatrix(n) {
  if (n.matrix) return n.matrix
  const t = n.translation ?? [0,0,0], r = n.rotation ?? [0,0,0,1], s = n.scale ?? [1,1,1]
  const [x,y,z,w] = r
  const rot = [
    1-2*(y*y+z*z), 2*(x*y+z*w), 2*(x*z-y*w), 0,
    2*(x*y-z*w), 1-2*(x*x+z*z), 2*(y*z+x*w), 0,
    2*(x*z+y*w), 2*(y*z-x*w), 1-2*(x*x+y*y), 0,
    0,0,0,1]
  const sc = [s[0],0,0,0, 0,s[1],0,0, 0,0,s[2],0, 0,0,0,1]
  const tr = [1,0,0,0, 0,1,0,0, 0,0,1,0, t[0],t[1],t[2],1]
  return mul(tr, mul(rot, sc))
}
const xform = (m, p) => [
  m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12],
  m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13],
  m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14],
]
function accessor(i) {
  const a = json.accessors[i]
  const bv = json.bufferViews[a.bufferView]
  const off = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0)
  const out = []
  if (a.type === 'VEC3') for (let k = 0; k < a.count; k++) out.push([bin.readFloatLE(off+k*12), bin.readFloatLE(off+k*12+4), bin.readFloatLE(off+k*12+8)])
  return out
}

const verts = new Map()
function walk(idx, parentM) {
  const n = json.nodes[idx]
  const m = mul(parentM, nodeMatrix(n))
  if (n.mesh !== undefined && /^tree\d_branches$/.test(n.name ?? '')) {
    const mesh = json.meshes[n.mesh]
    for (const p of mesh.primitives) {
      const pos = accessor(p.attributes.POSITION).map((v) => xform(m, v))
      verts.set(n.name, [...(verts.get(n.name) ?? []), ...pos])
    }
  }
  for (const c of n.children ?? []) walk(c, m)
}
for (const r of json.scenes[json.scene ?? 0].nodes) walk(r, ident())

// glTF Y-up -> sculta Z-up
const toS = (p) => [p[0], -p[2], p[1]]
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l) }
const jit = (h, a) => (h - 0.5) * 2 * a
const hash = (i, s) => { const v = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453; return v - Math.floor(v) }
const fmt = (v) => v.map((x) => +x.toFixed(4)).join(', ')

const code = []
const summary = []
const LEAVES_PER_PROTO = 12
const MIN_D = 0.055
const MAX_CLUSTERS = 110

// --- three leaf-clump prototypes (mixed tiers), 12 merged leaves each ---
const tiers = [
  { L: 0.062, W: 0.024, T: 0.0016, color: '(0.16, 0.36, 0.10)' },
  { L: 0.074, W: 0.028, T: 0.0018, color: '(0.22, 0.46, 0.14)' },
  { L: 0.052, W: 0.020, T: 0.0014, color: '(0.13, 0.29, 0.08)' },
]
tiers.forEach((t, pi) => {
  const pts = [
    [0, 0], [0.34*t.W, 0.22*t.L], [0.5*t.W, 0.5*t.L], [0.34*t.W, 0.76*t.L],
    [0, t.L], [-0.34*t.W, 0.76*t.L], [-0.5*t.W, 0.5*t.L], [-0.34*t.W, 0.22*t.L],
  ].map(([x, y]) => `(${x.toFixed(4)}, ${y.toFixed(4)})`).join(', ')
  code.push(`_lf${pi} = extrude2d([${pts}], 0, ${t.T}) | smooth()`)
})
for (let pi = 0; pi < 3; pi++) {
  code.push(`_p${pi} = _lf0`)
  for (let i = 0; i < LEAVES_PER_PROTO; i++) {
    const tier = (i + pi) % 3
    const h1 = hash(i + 1, pi), h2 = hash(i + 7, pi * 3 + 1), h3 = hash(i + 13, pi * 5 + 2), h4 = hash(i + 19, pi + 7)
    const dx = jit(h1, 0.03), dy = jit(h2, 0.03), dz = jit(h3, 0.022)
    const rx = -90 + jit(h4, 55), ry = jit(h1, 40), rz = h2 * 360
    code.push(`_p${pi} = _p${pi} | add(_lf${tier}|rot(${rx.toFixed(0)},${ry.toFixed(0)},${rz.toFixed(0)}), at=(${dx.toFixed(4)},${dy.toFixed(4)},${dz.toFixed(4)}))`)
  }
  code.push(`_p${pi} = _p${pi} | mat("tree_leaf_${'abc'[pi]}", color=${tiers[pi].color}, roughness=0.8)`)
}

let totalLeaves = 0
let totalTwigs = 0
for (const tree of [1, 2, 3]) {
  const pts = (verts.get(`tree${tree}_branches`) ?? []).map(toS)
  const c = pts.reduce((a, p) => [a[0]+p[0]/pts.length, a[1]+p[1]/pts.length, a[2]+p[2]/pts.length], [0,0,0])
  const withR = pts.map((p) => ({ p, r: Math.hypot(p[0]-c[0], p[1]-c[1], p[2]-c[2]) }))
  const maxR = Math.max(...withR.map((w) => w.r))
  const cand = withR.filter((w) => w.r > maxR * 0.5).sort((a, b2) => b2.r - a.r)
  const centers = []
  for (const w of cand) {
    if (centers.every((q) => Math.hypot(q.p[0]-w.p[0], q.p[1]-w.p[1], q.p[2]-w.p[2]) > MIN_D)) centers.push(w)
    if (centers.length >= MAX_CLUSTERS) break
  }

  if (REPLACE) {
    code.push(`del("tree${tree}_twigs")`)
    code.push(`del("tree${tree}_leaves")`)
    code.push(`del("tree${tree}_leaves_b")`)
    code.push(`del("tree${tree}_leaves_c")`)
  } else {
    code.push(`del("tree${tree}_leaves")`)
  }
  const twigLines = []
  const leafSpots = []
  const pushTube = (line) => {
    twigLines.push(twigLines.length === 0 ? `_t${tree} = ${line}` : `_t${tree} = _t${tree} | add(${line})`)
  }
  centers.forEach((q, ci) => {
    const out = norm([q.p[0]-c[0], q.p[1]-c[1], q.p[2]-c[2]])
    const p0 = [q.p[0]-out[0]*0.03, q.p[1]-out[1]*0.03, q.p[2]-out[2]*0.03]
    const lenA = 0.10 + hash(ci, tree) * 0.09
    const dA = norm([out[0]*0.6 + jit(hash(ci+1, tree), 0.35), out[1]*0.6 + jit(hash(ci+2, tree), 0.35), out[2]*0.6 + 0.5 + jit(hash(ci+3, tree), 0.2)])
    const p1 = [p0[0]+dA[0]*lenA*0.45, p0[1]+dA[1]*lenA*0.45, p0[2]+dA[2]*lenA*0.45+0.02]
    const p2 = [p0[0]+dA[0]*lenA, p0[1]+dA[1]*lenA, p0[2]+dA[2]*lenA]
    pushTube(`tube(bezier([(${fmt(p0)}),(${fmt(p1)}),(${fmt(p2)})], segs=10), r=0.010)`)
    leafSpots.push({ at: [p0[0]+dA[0]*lenA*0.5, p0[1]+dA[1]*lenA*0.5, p0[2]+dA[2]*lenA*0.5], seed: ci * 31 + tree })
    leafSpots.push({ at: p2, seed: ci * 37 + tree })
    for (let k = 0; k < 2; k++) {
      const lenB = 0.06 + hash(ci*7+k, tree) * 0.05
      const dB = norm([
        dA[0]*0.7 + jit(hash(ci*11+k+1, tree), 0.6),
        dA[1]*0.7 + jit(hash(ci*13+k+2, tree), 0.6),
        dA[2]*0.7 + 0.3 + jit(hash(ci*17+k+3, tree), 0.3),
      ])
      const q1 = [p2[0]+dB[0]*lenB*0.5, p2[1]+dB[1]*lenB*0.5, p2[2]+dB[2]*lenB*0.5+0.012]
      const q2 = [p2[0]+dB[0]*lenB, p2[1]+dB[1]*lenB, p2[2]+dB[2]*lenB]
      pushTube(`tube(bezier([(${fmt(p2)}),(${fmt(q1)}),(${fmt(q2)})], segs=8), r=0.006)`)
      leafSpots.push({ at: [p2[0]+dB[0]*lenB*0.5, p2[1]+dB[1]*lenB*0.5, p2[2]+dB[2]*lenB*0.5], seed: ci * 41 + k * 7 + tree })
      leafSpots.push({ at: q2, seed: ci * 43 + k * 11 + tree })
    }
  })
  code.push(...twigLines)
  code.push(`tree${tree}_twigs = _t${tree} | mat("bark_twig", color=(0.30, 0.20, 0.12), roughness=0.9)`)

  // leaf clumps on the twigs, split across the 3 prototypes
  const groups = [[], [], []]
  leafSpots.forEach((s, si) => {
    const h = hash(si, s.seed)
    const rot = [
      -90 + jit(hash(si + 1, s.seed), 55),
      jit(hash(si + 2, s.seed), 40),
      h * 360,
    ].map((v) => +v.toFixed(0))
    groups[si % 3].push({ at: s.at.map((v) => +v.toFixed(4)), rot })
  })
  // one inst call per proto with unique names (same-name calls replace each other)
  groups.forEach((list, pi) => {
    if (!list.length) return
    const at = list.map((q) => `(${q.at.join(', ')})`).join(', ')
    const rot = list.map((q) => `(${q.rot.join(', ')})`).join(', ')
    code.push(`inst(_p${pi}, at=[${at}], rot=[${rot}], name="tree${tree}_leaves${['', '_b', '_c'][pi]}")`)
  })
  totalTwigs += twigLines.length + 1
  totalLeaves += leafSpots.length * LEAVES_PER_PROTO
  summary.push(`tree${tree}: ${centers.length} tips -> ${twigLines.length + 1} twigs, ${leafSpots.length} clumps x ${LEAVES_PER_PROTO} = ${leafSpots.length * LEAVES_PER_PROTO} leaves`)
}

writeFileSync(OUT, code.join('\n') + '\n')
console.log(summary.join('\n'))
console.log(`total: ${totalTwigs} twigs, ${totalLeaves} leaves`)
console.log('code written to', OUT, `(${(code.join('\n').length / 1024).toFixed(1)} KB)`)
