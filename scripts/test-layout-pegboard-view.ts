// Unit test for the pegboard rack view model (lib/layout/pegboard-view.ts).
// Run: npx tsx scripts/test-layout-pegboard-view.ts
import assert from 'node:assert/strict'
import { buildScene3D } from '../lib/layout/scene3d'
import {
  buildPegRacks,
  pegCardSize,
  pegFacing,
  pegFlipped,
  pegHolePoints,
  pegLocalStands,
  pegTheta,
  standSlotYs,
  type PegFixture,
  type PegRack,
} from '../lib/layout/pegboard-view'
import type { Edge } from '../lib/layout/scene3d'
import type { LayoutContent, PlacedFixture, RecipeLine } from '../lib/layout/types'

let failures = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (e) {
    failures++
    console.log(`FAIL  ${name}`)
    console.log(`      ${e instanceof Error ? e.message : String(e)}`)
  }
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

const RECIPE: RecipeLine[] = [
  { part_id: 'st', qty: 2, role: 'stand' },
  { part_id: 'pb', qty: 4, role: 'pegboard' },
  { part_id: 'bt', qty: 1, role: 'other' },
  { part_id: 'bu', qty: 4, role: 'other' },
]
const PART_NAMES = { st: 'Stand', pb: 'Pegboard', bt: 'Bottom small panel', bu: 'Bulb' }

function fixture(id: string, name: string, opts: Partial<PegFixture> = {}): PegFixture {
  return {
    id,
    name,
    width: 0.9,
    depth: 0.35,
    unit: 'm',
    height: null,
    color: null,
    style: 'pegboard',
    top_image_url: null,
    recipe: RECIPE,
    ...opts,
  }
}

function placed(id: string, fixtureId: string, x: number, y: number, rotation: 0 | 90 = 0, extra: Partial<PlacedFixture> = {}): PlacedFixture {
  return { id, fixture_id: fixtureId, x, y, rotation, types: [], product_ids: [], auto_pairs: true, pairs: {}, patches: false, ...extra }
}

// 7 m booth, 0.5 m cells: 14 × 14 cells, so a 0.9 m × 0.35 m rack is 2 × 1 cells (1.0 m × 0.5 m).
function layout(items: PlacedFixture[]): { content: LayoutContent } {
  return {
    content: {
      booth: { width: 7, depth: 7, unit: 'm' },
      cell: { size: 0.5, unit: 'm' },
      backup_multiplier: 1,
      items,
      zones: [],
      hooks_per_board: 6,
      hook_type: 'medium',
      extras: [],
    },
  }
}

function racksFor(items: PlacedFixture[], fixtures: PegFixture[], front: Edge): PegRack[] {
  const { content } = layout(items)
  const model = buildScene3D(content, fixtures, [])
  return buildPegRacks({ content, fixtures, boxes: model.boxes, front, partNames: PART_NAMES })
}

/** World position of each drawn stand (stand centres sit at local depth centre, so oz = 0). */
function worldStands(p: PegRack): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = []
  const c = Math.cos(p.theta)
  const s = Math.sin(p.theta)
  for (const b of p.boxes) {
    if (b.kind !== 'stand') continue
    const ox = (b.x0 + b.x1) / 2 - p.width / 2
    out.push({ x: p.x + ox * c, z: p.z - ox * s })
  }
  return out
}

// ── Facing and frames ────────────────────────────────────────────────────────────
test('rotation 0 faces along z, rotation 90 along x, sign from the booth front', () => {
  assert.deepEqual(pegFacing(0, 'south'), { x: 0, z: 1 })
  assert.deepEqual(pegFacing(0, 'north'), { x: 0, z: -1 })
  assert.deepEqual(pegFacing(0, 'east'), { x: 0, z: 1 }, 'front along x: default +z')
  assert.deepEqual(pegFacing(90, 'west'), { x: -1, z: 0 })
  assert.deepEqual(pegFacing(90, 'east'), { x: 1, z: 0 })
  assert.deepEqual(pegFacing(90, 'north'), { x: 1, z: 0 }, 'front along z: default +x')
})

test('theta turns local +z into the face normal', () => {
  near(pegTheta({ x: 0, z: 1 }), 0)
  near(pegTheta({ x: 0, z: -1 }), Math.PI)
  near(pegTheta({ x: 1, z: 0 }), Math.PI / 2)
  near(pegTheta({ x: -1, z: 0 }), -Math.PI / 2)
})

test('flipped racks swap the run stands to the local sides', () => {
  assert.equal(pegFlipped(0, { x: 0, z: 1 }), false)
  assert.equal(pegFlipped(0, { x: 0, z: -1 }), true)
  assert.equal(pegFlipped(90, { x: 1, z: 0 }), true)
  assert.equal(pegFlipped(90, { x: -1, z: 0 }), false)
  assert.deepEqual(pegLocalStands({ drawLeft: true, drawRight: false }, false), { left: true, right: false })
  assert.deepEqual(pegLocalStands({ drawLeft: true, drawRight: false }, true), { left: false, right: true })
})

// ── Joined racks: the drawn stands in world space ─────────────────────────────────
const FRONTS: Edge[] = ['north', 'south', 'east', 'west']
for (const front of FRONTS) {
  test(`two racks in a row (rotation 0, booth front ${front}): 3 stands, the joint drawn once`, () => {
    const fx = [fixture('f', 'Pegboard rack')]
    const racks = racksFor([placed('a', 'f', 0, 0), placed('b', 'f', 2, 0)], fx, front)
    const all = racks.flatMap(worldStands).map((s) => s.x).sort((p, q) => p - q)
    assert.equal(all.length, 3, `stands drawn: ${all.length}`)
    const boundary = -2.5 // booth 7 m, racks at cells 0..2 and 2..4 (0.5 m cells)
    near(all[1], boundary - 0.025, 0.01)
    assert.ok(all[0] < boundary - 0.5 && all[2] > boundary + 0.5, 'outer stands at the ends of the run')
  })

  test(`two racks in a column (rotation 90, booth front ${front}): 3 stands, the joint drawn once`, () => {
    const fx = [fixture('f', 'Pegboard rack')]
    const racks = racksFor([placed('a', 'f', 0, 0, 90), placed('b', 'f', 0, 2, 90)], fx, front)
    const all = racks.flatMap(worldStands).map((s) => s.z).sort((p, q) => p - q)
    assert.equal(all.length, 3, `stands drawn: ${all.length}`)
    const boundary = -2.5
    // The joint stand is the first rack's stand on the side facing the second rack.
    near(all[1], boundary - 0.025, 0.01)
  })
}

test('a single rack draws both stands', () => {
  const racks = racksFor([placed('a', 'f', 0, 0)], [fixture('f', 'Pegboard rack')], 'south')
  assert.equal(worldStands(racks[0]).length, 2)
})

// ── Geometry ──────────────────────────────────────────────────────────────────────
test('tall rack: logo board, light rail and bulbs; hooks = panels × hooks per board', () => {
  const racks = racksFor([placed('a', 'f', 0, 0)], [fixture('f', 'Pegboard rack')], 'south')
  const r = racks[0]
  assert.equal(r.tall, true)
  assert.ok(r.boxes.some((b) => b.kind === 'logo_board'))
  assert.ok(r.boxes.some((b) => b.kind === 'light_rail'))
  assert.equal(r.bulbs.length, 4)
  assert.equal(r.boxes.filter((b) => b.kind === 'pegboard').length, 4)
  // 3 stock panels by default (the 4th is optional): 3 × 6 hooks; set to 4: 4 × 6.
  assert.equal(r.hooks.length, 3 * 6)
  assert.equal(racksFor([placed('a', 'f', 0, 0, 0, { panels: 4 })], [fixture('f', 'Pegboard rack')], 'south')[0].hooks.length, 4 * 6)
})

test('hooks per board override (7) changes the hook count', () => {
  const racks = racksFor([placed('a', 'f', 0, 0, 0, { hooks_per_board: 7 })], [fixture('f', 'Pegboard rack')], 'south')
  assert.equal(racks[0].hooks.length, 3 * 7)
  assert.equal(racks[0].hooksPerBoard, 7)
})

test('short rack (1 m): no logo board, no light rail, a top panel from two bottom panels', () => {
  const short = fixture('s', 'Short pegboard rack', { height: 1, recipe: [
    { part_id: 'st', qty: 2, role: 'stand' },
    { part_id: 'pb', qty: 3, role: 'pegboard' },
    { part_id: 'bt', qty: 2, role: 'other' },
  ] })
  const r = racksFor([placed('a', 's', 0, 0)], [short], 'south')[0]
  assert.equal(r.tall, false)
  assert.equal(r.boxes.some((b) => b.kind === 'logo_board' || b.kind === 'light_rail'), false)
  assert.equal(r.boxes.some((b) => b.kind === 'top_panel'), true)
  assert.equal(r.hooks.length, 3 * 6)
})

test('a box fixture is not a pegboard rack and is left out', () => {
  const box = fixture('b', 'Table', { style: 'box' })
  const racks = racksFor([placed('a', 'b', 0, 0)], [box], 'south')
  assert.equal(racks.length, 0)
})

test('a pegboard rack with no recipe still draws, with the model defaults', () => {
  const plain = fixture('p', 'Pegboard rack', { recipe: undefined })
  const r = racksFor([placed('a', 'p', 0, 0)], [plain], 'south')[0]
  assert.ok(r, 'drawn')
  assert.equal(r.tall, true)
  assert.equal(r.boxes.filter((b) => b.kind === 'pegboard').length, 4, 'tall default: 4 pegboard panels')
  assert.equal(r.bulbs.length, 4, 'tall default: 4 bulbs')
})

test('hole points stay on the board; slots stay on the stand', () => {
  const r = racksFor([placed('a', 'f', 0, 0)], [fixture('f', 'Pegboard rack')], 'south')[0]
  const board = r.boxes.find((b) => b.kind === 'pegboard')!
  const holes = pegHolePoints(board, 0.05)
  assert.ok(holes.length > 50, `holes: ${holes.length}`)
  for (const h of holes) {
    assert.ok(h.x > board.x0 && h.x < board.x1 && h.y > board.y0 && h.y < board.y1)
  }
  const stand = r.boxes.find((b) => b.kind === 'stand')!
  const ys = standSlotYs(stand, 0.05)
  assert.ok(ys.length > 30, `slots: ${ys.length}`)
  assert.ok(ys.every((y) => y > stand.y0 && y < stand.y1))
})

test('card size: at most 13 cm, fits the hook spacing', () => {
  const racks = racksFor([placed('a', 'f', 0, 0), placed('b', 'f', 2, 0)], [fixture('f', 'Pegboard rack')], 'south')
  const s = pegCardSize(racks)
  assert.ok(s > 0.03 && s <= 0.13, `size ${s}`)
  // 0.9 m rack: (0.9 - 2 × 0.05) / 6 × 0.82 ≈ 0.109 m
  near(s, ((0.9 - 0.1) / 6) * 0.82, 0.02)
})

console.log(failures === 0 ? '\nAll pegboard view tests passed.' : `\n${failures} test(s) failed.`)
if (failures > 0) process.exit(1)
