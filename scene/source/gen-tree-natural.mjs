// Rebuild the three trees naturally (sakura style):
// short primary branches, recursive finer levels, leaf clumps on the twigs,
// and sakura blossoms at a 1:10 flower:leaf ratio.
// Emits Sculta-Pipe code into desk-viewer/tree-rebuild.txt
import { writeFileSync } from 'node:fs'

const OUT = '/var/folders/x8/qvmkv71x1mzcsn04ydl82lsc0000gn/T/opencode/desk-viewer/tree-rebuild.txt'
const LEAVES_PER_CLUMP = 1 // one leaf per clump - blossoms dominate
const BLOSSOMS_PER_FLOWER_PROTO = 10

const hash = (i, s) => { const v = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453; return v - Math.floor(v) }
const jit = (h, a) => (h - 0.5) * 2 * a
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l) }
const add = (a, b) => a.map((x, i) => x + b[i])
const mul = (a, s) => a.map((x) => x * s)
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
const fmt = (v) => v.map((x) => +x.toFixed(4)).join(', ')

const code = []

// ---------- leaf clump protos: 10 leaves + 1 blossom spot kept separate ----------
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
  for (let i = 0; i < LEAVES_PER_CLUMP; i++) {
    const tier = (i + pi) % 3
    const h1 = hash(i + 1, pi), h2 = hash(i + 7, pi * 3 + 1), h3 = hash(i + 13, pi * 5 + 2), h4 = hash(i + 19, pi + 7)
    const dx = jit(h1, 0.03), dy = jit(h2, 0.03), dz = jit(h3, 0.022)
    const rx = -90 + jit(h4, 55), ry = jit(h1, 40), rz = h2 * 360
    code.push(`_p${pi} = _p${pi} | add(_lf${tier}|rot(${rx.toFixed(0)},${ry.toFixed(0)},${rz.toFixed(0)}), at=(${dx.toFixed(4)},${dy.toFixed(4)},${dz.toFixed(4)}))`)
  }
  code.push(`_p${pi} = _p${pi} | mat("tree_leaf_${'abc'[pi]}", color=${tiers[pi].color}, roughness=0.8)`)
}

// ---------- sakura blossom protos (clusters of 4 blossoms each) ----------
code.push(`_ptl = extrude2d([(0,0),(0.0039,0.0028),(0.0053,0.0073),(0.0036,0.0115),(0.0011,0.0137),(0,0.0129),(-0.0011,0.0137),(-0.0036,0.0115),(-0.0053,0.0073),(-0.0039,0.0028)], 0, 0.0007) | smooth()`)
code.push(`_blossom = _ptl | radial(5, 0.0022) | add(sphere(0.002), at=(0,0,0.0006))`)
for (let bi = 0; bi < 2; bi++) {
  code.push(`_flw${bi} = _blossom`)
  for (let k = 0; k < BLOSSOMS_PER_FLOWER_PROTO; k++) {
    const h1 = hash(k + 1, bi), h2 = hash(k + 9, bi * 3 + 2), h3 = hash(k + 17, bi * 5 + 3)
    const dx = jit(h1, 0.036), dy = jit(h2, 0.036), dz = jit(h3, 0.024)
    const rx = jit(h1, 30), ry = jit(h2, 30), rz = h3 * 360
    code.push(`_flw${bi} = _flw${bi} | add(_blossom|rot(${rx.toFixed(0)},${ry.toFixed(0)},${rz.toFixed(0)}), at=(${dx.toFixed(4)},${dy.toFixed(4)},${dz.toFixed(4)}))`)
  }
  code.push(`_flw${bi} = _flw${bi} | mat("sakura", color=(${bi ? '0.99, 0.78, 0.82' : '0.95, 0.62, 0.70'}), roughness=0.7)`)
}

// ---------- recursive trees ----------
const trees = [
  { base: [-1.70, 2.20, 0], H: 1.40, r: 0.055, tilt: 0.05, seed: 11, idx: 1 },
  { base: [ 1.90, 2.60, 0], H: 1.70, r: 0.062, tilt: 0.04, seed: 27, idx: 2 },
  { base: [-2.40, 1.00, 0], H: 1.00, r: 0.042, tilt: 0.07, seed: 41, idx: 3 },
]
const summary = []
const S = 2 // structure scale: trees twice as large, foliage protos stay their size

for (const T of trees) {
  const [bx, by] = T.base
  const parts = { trunk: [], branches: [], twigs: [] }
  const clumps = [] // {at}
  let flowersNeeded = 0
  let tubeId = 0

  const grow = (p0, d, len, rad, level) => {
    const id = ++tubeId
    const side = norm(cross(d, [0, 0, 1]))
    const mid = add(add(p0, mul(d, len * 0.5)), add(mul(side, jit(hash(id, T.seed), len * 0.22)), [0, 0, len * 0.1]))
    const end = add(p0, mul(d, len))
    const tube = `tube(bezier([(${fmt(p0)}),(${fmt(mid)}),(${fmt(end)})], segs=8), r=${rad.toFixed(4)})`
    if (level <= 2) parts.branches.push(tube)
    else parts.twigs.push(tube)
    if (level >= 4) {
      clumps.push({ at: add(add(p0, mul(d, len * 0.35)), [jit(hash(id + 5, T.seed), 0.02), jit(hash(id + 6, T.seed), 0.02), jit(hash(id + 8, T.seed), 0.015)]) })
      clumps.push({ at: add(add(p0, mul(d, len * 0.65)), [jit(hash(id + 7, T.seed), 0.02), jit(hash(id + 9, T.seed), 0.02), jit(hash(id + 11, T.seed), 0.015)]) })
      clumps.push({ at: add(add(p0, mul(d, len * 0.85)), [jit(hash(id + 12, T.seed), 0.015), jit(hash(id + 14, T.seed), 0.015), jit(hash(id + 16, T.seed), 0.012)]) })
      clumps.push({ at: end })
      flowersNeeded += 2 // one blossom per clump of 10 leaves
    }
    if (level >= 5) return
    const lenNext = [0, 0.20, 0.16, 0.13, 0.10, 0.08][level + 1] * S
    const radNext = [0, 0.0085, 0.005, 0.003, 0.0018, 0.0012][level + 1] * S
    const n = level === 1 ? 3 : level === 2 ? 2 + (id % 2) : level === 3 ? 2 : 1 + (id % 2)
    for (let k = 0; k < n; k++) {
      const az = (k / n) * Math.PI * 2 + hash(id + k, T.seed) * 1.8
      const spread = [0, 1.0, 0.85, 0.75, 0.65, 0.55][level + 1]
      const side2 = norm(add(mul(side, Math.cos(az)), mul(norm(cross(d, side)), Math.sin(az))))
      const upBias = [0, 0.35, 0.25, 0.1, 0.0, -0.1][level + 1]
      const nd = norm(add(add(d, mul(side2, spread)), [0, 0, upBias]))
      const childStart = add(end, mul(nd, -0.006)) // embed into the parent tube for a robust union
      grow(childStart, nd, lenNext * (0.8 + hash(id + k + 17, T.seed) * 0.3), radNext, level + 1)
    }
  }

  // trunk: 3 tapering segments with a gentle lean, up to ~0.58H
  let p = [bx, by, 0]
  let dir = norm([T.tilt, T.tilt * 0.4, 1])
  const trunkPts = [p.slice()]
  const radii = [T.r * S, T.r * 0.72 * S, T.r * 0.5 * S]
  for (let s = 0; s < 3; s++) {
    const segH = (T.H * S * 0.58) / 3
    const end = add(p, mul(dir, segH))
    trunkPts.push(end.slice())
    p = add(end, mul(dir, -0.01))
    dir = norm(add(dir, [jit(hash(s + 9, T.seed), 0.2), jit(hash(s + 13, T.seed), 0.2), 0.05]))
  }
  // trunk as ONE tapered sweep: radius flows continuously, no segment joints
  const trunkProfile = Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2
    return `(${(Math.cos(a) * T.r * S * 0.8).toFixed(4)}, ${(Math.sin(a) * T.r * S * 0.8).toFixed(4)})`
  }).join(", ")
  parts.trunk.push(`sweep([${trunkProfile}], bezier([(${fmt(trunkPts[0])}),(${fmt(trunkPts[1])}),(${fmt(trunkPts[2])}),(${fmt(trunkPts[3])})], segs=24), scale_end=${(radii[2] / T.r * 0.6).toFixed(2)})`)
  // point on the actual trunk polyline at fraction h of its total length
  const pointAt = (h) => {
    const segs = []
    let total = 0
    for (let i = 0; i < trunkPts.length - 1; i++) {
      const l = Math.hypot(...trunkPts[i].map((v, d) => trunkPts[i + 1][d] - v))
      segs.push(l)
      total += l
    }
    let want = h * total
    for (let i = 0; i < segs.length; i++) {
      if (want <= segs[i] || i === segs.length - 1) {
        const t = Math.min(1, want / segs[i])
        return trunkPts[i].map((v, d) => v + (trunkPts[i + 1][d] - v) * t)
      }
      want -= segs[i]
    }
  }

  // primary branches: SHORT, starting low and fanning wide, attached on the trunk path
  const nPrim = 6
  for (let k = 0; k < nPrim; k++) {
    const h = 0.25 + k * 0.13 // fraction of trunk length
    const start = pointAt(Math.min(0.98, h))
    const az = k * 2.5 + hash(k, T.seed) * 2
    const up = 0.9 - h * 0.8
    const d = norm([Math.cos(az) * 1.0, Math.sin(az) * 1.0, up])
    grow(start, d, (0.055 + hash(k + 3, T.seed) * 0.02) * S, 0.03 * S, 1)
  }

  const name = (suf) => `tree${T.idx}${suf}` // assignments and insts replace same-named parts/sets
  code.push(`${name('_trunk')} = ${parts.trunk[0]}`)
  parts.trunk.slice(1).forEach((t) => code.push(`${name('_trunk')} = ${name('_trunk')} | add(${t})`))
  code.push(`${name('_trunk')} = ${name('_trunk')} | mat("bark", color=(0.28, 0.20, 0.14), roughness=0.9)`)
  code.push(`${name('_branches')} = ${parts.branches[0]}`)
  parts.branches.slice(1).forEach((t) => code.push(`${name('_branches')} = ${name('_branches')} | add(${t})`))
  code.push(`${name('_branches')} = ${name('_branches')} | mat("bark", color=(0.28, 0.20, 0.14), roughness=0.9)`)
  code.push(`${name('_twigs')} = ${parts.twigs[0]}`)
  parts.twigs.slice(1).forEach((t) => code.push(`${name('_twigs')} = ${name('_twigs')} | add(${t})`))
  code.push(`${name('_twigs')} = ${name('_twigs')} | mat("bark_twig", color=(0.30, 0.20, 0.12), roughness=0.9)`)

  // leaf clump instances, split across the 3 protos
  const groups = [[], [], []]
  clumps.forEach((c, ci) => {
    const h = hash(ci, T.seed)
    const rot = [-90 + jit(hash(ci + 1, T.seed), 55), jit(hash(ci + 2, T.seed), 40), h * 360].map((v) => +v.toFixed(0))
    groups[ci % 3].push({ at: c.at.map((v) => +v.toFixed(4)), rot })
  })
  groups.forEach((list, pi) => {
    if (!list.length) return
    const at = list.map((q) => `(${q.at.join(', ')})`).join(', ')
    const rot = list.map((q) => `(${q.rot.join(', ')})`).join(', ')
    code.push(`inst(_p${pi}, at=[${at}], rot=[${rot}], name="${name('_leaves' + ['', '_b', '_c'][pi])}")`)
  })

  // blossoms: one per clump (1:10), batched into 4-blossom flower protos
  const flowerGroups = [[], []]
  let fcount = 0
  clumps.forEach((c, ci) => {
    const h = hash(ci, T.seed + 99)
    const rot = [jit(hash(ci + 1, T.seed), 30), jit(hash(ci + 2, T.seed), 30), h * 360].map((v) => +v.toFixed(0))
    flowerGroups[ci % 2].push({ at: c.at.map((v) => +v.toFixed(4)), rot })
    fcount += BLOSSOMS_PER_FLOWER_PROTO
  })
  flowerGroups.forEach((list, fi) => {
    if (!list.length) return
    const at = list.map((q) => `(${q.at.join(', ')})`).join(', ')
    const rot = list.map((q) => `(${q.rot.join(', ')})`).join(', ')
    code.push(`inst(_flw${fi}, at=[${at}], rot=[${rot}], name="${name('_flowers' + (fi ? '_b' : ''))}")`)
  })

  summary.push(`tree${T.idx}: ${tubeId} tubes (L1=5), ${clumps.length} clumps -> ${clumps.length * LEAVES_PER_CLUMP} leaves, ${fcount} blossoms (leaves:blossoms 1:${(fcount / Math.max(1, clumps.length * LEAVES_PER_CLUMP)).toFixed(1)})`)
}

// ---------- bamboo: proper stalks with node rings and several leaves ----------
code.push(`del("bamboo1")`, `del("bamboo2")`, `del("bamboo3")`, `del("bamboo_leaf")`)
code.push(`_bn = torus(0.033, 0.005) | smooth()`)
code.push(`_bleaf = extrude2d([(0,0),(0.012,0.02),(0.02,0.05),(0.012,0.085),(0,0.11),(-0.012,0.085),(-0.02,0.05),(-0.012,0.02)], 0, 0.001) | smooth()`)
const stalks = [
  { r: 0.030, h: 2.2, at: [1.60, 1.40, 1.1], n: 6 },
  { r: 0.028, h: 1.9, at: [1.75, 1.50, 0.95], n: 5 },
  { r: 0.025, h: 2.4, at: [1.50, 1.55, 1.2], n: 7 },
]
stalks.forEach((s, si) => {
  const nm = `bamboo${si + 1}`
  code.push(`${nm} = cyl(${s.r}, ${s.h}) | move(${s.at[0]}, ${s.at[1]}, ${s.at[2]})`)
  for (let k = 1; k < s.n; k++) {
    const z = (s.h * k) / s.n + (s.at[2] - s.h / 2)
    code.push(`${nm} = ${nm} | add(_bn | scale(${(s.r / 0.03).toFixed(2)}, ${(s.r / 0.03).toFixed(2)}, 1), at=(${s.at[0]}, ${s.at[1]}, ${z.toFixed(3)}))`)
  }
  code.push(`${nm} = ${nm} | mat("bamboo", color=(0.45, 0.50, 0.25), roughness=0.7)`)
})
// several leaves near the stalk tops instead of one fat cone
code.push(`bamboo_leaf = _bleaf | rot(20, 0, 30) | move(1.62, 1.42, 2.05) | add(_bleaf|rot(-15, 10, 140), at=(0.06, 0.05, -0.04)) | add(_bleaf|rot(30, -20, 250), at=(-0.05, 0.07, -0.1)) | add(_bleaf|rot(5, 25, 80), at=(0.02, -0.06, -0.16)) | mat("leaf_light", color=(0.25, 0.40, 0.20), roughness=0.8)`)

writeFileSync(OUT, code.join('\n') + '\n')
console.log(summary.join('\n'))
console.log('code written to', OUT, `(${(code.join('\n').length / 1024).toFixed(1)} KB)`)
