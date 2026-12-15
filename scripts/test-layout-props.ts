// Unit test for the spinning wheel, the drop ball and the stock box (display props that hold no stock).
// Covers: the stock rule (holdsNoStock), the style list, the wheel and drop ball geometry (pure, no WebGL),
// heights, the stock and backup outputs (props left out, old layouts unchanged), the validation of the
// new styles, and the migration text (seeded once, style check widened, no UPDATE or DELETE).
// Run: npx tsx scripts/test-layout-props.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FixtureInputSchema, fixtureRow } from '../lib/layout/fixture-input'
import { buildScene3D, type ColourRef } from '../lib/layout/scene3d'
import { buildOutputs, type OutputProduct, type PosHistory } from '../lib/layout/outputs'
import { pegboardPanels } from '../lib/layout/rack-hooks'
import {
  DROPBALL, DROPBALL_CM, WHEEL, WHEEL_COLOURS, WHEEL_LABELS, WHEEL_SEGMENTS,
  buildProps, dropballPegCm, dropballPrims, propHeightMetres, wheelPrims, wheelSegmentCentre, wheelSegmentColour,
  type PropPrim,
} from '../lib/layout/special-view'
import { FIXTURE_STYLES, holdsNoStock, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let failures = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failures++
    console.log(`FAIL  ${name}`)
    console.log(`      ${(err as Error).message}`)
  }
}

function fixture(over: Partial<FixtureDef> & { id: string; name: string }): FixtureDef {
  return {
    width: 1, depth: 1, unit: 'm', height: null, quantity_owned: 0, display_capacity: 0,
    color: null, photo_url: null, notes: null, active: true, accessories: [], style: 'box',
    ...over,
  }
}

const WHEEL_DEF = fixture({ id: 'fx-wheel', name: 'Spinning wheel', width: 60, depth: 60, unit: 'cm', height: 180, style: 'wheel', no_stock: true })
const DROP_DEF = fixture({ id: 'fx-drop', name: 'Drop ball', width: 80, depth: 28, unit: 'cm', height: 150, style: 'dropball', no_stock: true })
const STOCK_BOX_DEF = fixture({ id: 'fx-box', name: 'Stock box', width: 70, depth: 75, unit: 'cm', height: 50, color: '#B08A5A', style: 'box', no_stock: true })
const PLAIN_BOX_DEF = fixture({ id: 'fx-plain', name: 'Grid wall panel', width: 1, depth: 1, unit: 'm', color: '#DDDDDD', style: 'box' })
const RACK_DEF = fixture({ id: 'fx-rack', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', style: 'pegboard', recipe: [{ part_id: 'pb', qty: 4, role: 'pegboard' }] })

// ── Stock rule and styles ─────────────────────────────────────────────────────────────────────
test('the style list keeps box, pegboard and counter and adds wheel and dropball', () => {
  assert.deepEqual([...FIXTURE_STYLES], ['box', 'pegboard', 'counter', 'wheel', 'dropball'])
})

test('holdsNoStock: wheel, dropball and counter hold no stock; a plain box and a rack do', () => {
  assert.equal(holdsNoStock(WHEEL_DEF), true)
  assert.equal(holdsNoStock(DROP_DEF), true)
  assert.equal(holdsNoStock({ style: 'counter' }), true)
  assert.equal(holdsNoStock(PLAIN_BOX_DEF), false)
  assert.equal(holdsNoStock(RACK_DEF), false)
  assert.equal(holdsNoStock({}), false)
})

test('holdsNoStock: the Stock box is a box, so only its no_stock flag makes it a prop', () => {
  assert.equal(STOCK_BOX_DEF.style, 'box')
  assert.equal(holdsNoStock(STOCK_BOX_DEF), true)
  assert.equal(holdsNoStock({ ...STOCK_BOX_DEF, no_stock: false }), false)
})

test('validation accepts wheel and dropball, and the row carries the style', () => {
  const base = { name: 'Spinning wheel', width: 60, depth: 60, unit: 'cm' as const, quantity_owned: 0, display_capacity: 0, color: null, notes: null, active: true, accessories: [] }
  for (const style of ['wheel', 'dropball', 'box', 'pegboard', 'counter']) {
    const parsed = FixtureInputSchema.safeParse({ ...base, style })
    assert.equal(parsed.success, true, `style ${style} should be accepted`)
    if (parsed.success) assert.equal(fixtureRow(parsed.data).style, style)
  }
  assert.equal(FixtureInputSchema.safeParse({ ...base, style: 'cube' }).success, false)
})

// ── Spinning wheel geometry ───────────────────────────────────────────────────────────────────
const W = 0.6
const D = 0.6
const wheel = wheelPrims(W, D)
const ofShape = <T extends PropPrim['shape']>(prims: PropPrim[], shape: T) => prims.filter((p) => p.shape === shape) as Extract<PropPrim, { shape: T }>[]
const ofName = (prims: PropPrim[], name: string) => prims.filter((p) => p.name === name)

test('wheel: twelve equal segments, each 30 degrees, centred clockwise from the top', () => {
  const sectors = ofName(wheel, 'segment') as Extract<PropPrim, { shape: 'sector' }>[]
  assert.equal(sectors.length, WHEEL_SEGMENTS)
  assert.equal(WHEEL_SEGMENTS, 12)
  for (let i = 0; i < 12; i++) {
    const s = sectors[i]
    assert.ok(Math.abs((s.a1 - s.a0) - Math.PI / 6) < 1e-9, `segment ${i} spans 30 degrees`)
    const centre = (s.a0 + s.a1) / 2
    assert.ok(Math.abs(centre - wheelSegmentCentre(i)) < 1e-9)
    assert.ok(Math.abs(s.r - WHEEL.radius) < 1e-9, 'segment radius is 40 cm (80 cm across)')
  }
  // Segment 0 is centred on the top (90 degrees), and each next one is 30 degrees clockwise.
  assert.ok(Math.abs(wheelSegmentCentre(0) - Math.PI / 2) < 1e-9)
  assert.ok(Math.abs(wheelSegmentCentre(1) - Math.PI / 3) < 1e-9)
})

test('wheel: colours alternate dark red, blue, yellow around the wheel', () => {
  assert.deepEqual([...WHEEL_COLOURS], ['#8E1F2F', '#3F78C1', '#E8B84A'])
  const sectors = ofName(wheel, 'segment') as Extract<PropPrim, { shape: 'sector' }>[]
  assert.deepEqual(sectors.map((s) => s.colour), Array.from({ length: 12 }, (_, i) => wheelSegmentColour(i)))
  assert.deepEqual(sectors.slice(0, 3).map((s) => s.colour), ['#8E1F2F', '#3F78C1', '#E8B84A'])
  // No two neighbours share a colour, and the cycle closes.
  for (let i = 0; i < 12; i++) assert.notEqual(sectors[i].colour, sectors[(i + 1) % 12].colour)
})

test('wheel: the labels, in order clockwise from the top, match the brief', () => {
  assert.deepEqual([...WHEEL_LABELS], [
    'TRY AGAIN', '8% DISCOUNT', '10% DISCOUNT', 'FREE GIFT', '5% DISCOUNT', '1 FREE SOCKS',
    '8% DISCOUNT', 'TRY AGAIN', '10% DISCOUNT', 'FREE GIFT', '5% DISCOUNT', '1 FREE SOCKS',
  ])
  const sheets = ofShape(wheel, 'sheet')
  assert.equal(sheets.length, 1)
  assert.equal(sheets[0].texture, 'wheel-labels')
})

test('wheel: centre at 140 cm, white rim, white cap, dark plus, red pointer at the top', () => {
  const cy = WHEEL.centreY
  assert.equal(cy, 1.4)
  const rim = ofName(wheel, 'rim')[0] as Extract<PropPrim, { shape: 'cyl' }>
  assert.equal(rim.colour, '#FFFFFF')
  assert.ok(rim.r > WHEEL.radius, 'the rim is wider than the wheel')
  const cap = ofName(wheel, 'cap')[0] as Extract<PropPrim, { shape: 'cyl' }>
  assert.equal(cap.colour, '#FFFFFF')
  assert.equal(cap.c.y, cy)
  const plus = ofName(wheel, 'plus') as Extract<PropPrim, { shape: 'box' }>[]
  assert.equal(plus.length, 2, 'the plus sign is two bars')
  assert.ok(plus.every((b) => b.colour === '#1A1A1A'))
  const pointer = ofName(wheel, 'pointer')[0] as Extract<PropPrim, { shape: 'poly' }>
  assert.equal(pointer.colour, '#C62828')
  const topOfRim = cy + WHEEL.radius
  assert.ok(Math.min(...pointer.pts.map((p) => p[1])) < topOfRim, 'pointer tip reaches into the wheel')
  assert.ok(Math.max(...pointer.pts.map((p) => p[1])) > topOfRim, 'pointer base sits above the wheel')
})

test('wheel: a tripod, three legs to three footprint corners, plus a centre pole; nothing below the floor', () => {
  const legs = ofName(wheel, 'leg') as Extract<PropPrim, { shape: 'rod' }>[]
  assert.equal(legs.length, 3)
  const feet = legs.map((l) => (l.b.y === 0 ? [l.b.x, l.b.z] : null)).filter(Boolean) as number[][]
  assert.equal(feet.length, 3)
  const corners = [[0, D], [W, D], [0, 0]]
  for (const c of corners) assert.ok(feet.some((f) => Math.abs(f[0] - c[0]) < 1e-9 && Math.abs(f[1] - c[1]) < 1e-9), `leg foot at corner ${c}`)
  assert.equal(ofName(wheel, 'pole').length, 1)
  assert.ok(legs.every((l) => l.r < 0.02), 'legs are thin')
  const ys = wheel.flatMap((p) => (p.shape === 'rod' ? [p.a.y, p.b.y] : p.shape === 'cyl' || p.shape === 'box' || p.shape === 'sheet' ? [p.c.y] : []))
  assert.ok(ys.every((y) => y >= 0), 'no part below the floor')
})

test('wheel: mesh count is small for a phone', () => {
  assert.ok(wheel.length <= 40, `wheel prims: ${wheel.length}`)
})

// ── Drop ball geometry ────────────────────────────────────────────────────────────────────────
const DW = 0.8
const DD = 0.28
const drop = dropballPrims(DW, DD)
const pegs = ofShape(drop, 'pegs')[0]

test('drop ball: the board is 80 x 150 cm, the face sheet covers it, and it stands at the front', () => {
  const face = ofName(drop, 'face')[0] as Extract<PropPrim, { shape: 'sheet' }>
  assert.equal(face.texture, 'dropball-face')
  assert.ok(Math.abs(face.w - 0.8) < 1e-9)
  assert.ok(Math.abs(face.h - 1.5) < 1e-9)
  assert.ok(face.c.z > DD - 0.01, 'the face is at the front of the 28 cm depth')
  assert.ok(Math.abs(face.c.y - 0.75) < 1e-9, 'the board runs from the floor to 150 cm')
})

test('drop ball: the A-frame legs are behind the board, so the 28 cm depth is the stand', () => {
  const legs = ofName(drop, 'leg') as Extract<PropPrim, { shape: 'rod' }>[]
  assert.equal(legs.length, 2)
  for (const l of legs) {
    assert.ok(l.a.z < DD - 0.02, 'legs start behind the board')
    assert.ok(l.a.z >= 0 && l.b.z >= 0 && l.b.z <= DD, 'legs stay inside the 28 cm depth')
    assert.ok(l.r < 0.02, 'thin legs')
  }
  // Apex just under the top: the A reaches the top of the board.
  assert.ok(legs.every((l) => Math.abs(l.a.y - DROPBALL.legApexY) < 1e-9))
})

test('drop ball: 52 pegs in staggered rows, all on the face, one instanced mesh', () => {
  assert.equal(dropballPegCm().length, 52)
  assert.equal(ofShape(drop, 'pegs').length, 1)
  assert.equal(pegs.points.length, 52)
  assert.ok(pegs.points.every((p) => p.x > 0 && p.x < DW && p.y > 0.3 && p.y < 1.5), 'pegs sit on the face')
  // Staggered: the first two rows start at different x.
  const row0 = dropballPegCm().filter((p) => p.v === DROPBALL_CM.pegBottom).map((p) => p.u)
  const row1 = dropballPegCm().filter((p) => p.v === DROPBALL_CM.pegBottom + DROPBALL_CM.pegStep).map((p) => p.u)
  assert.notDeepEqual(row0.slice(0, 2), row1.slice(0, 2))
})

test('drop ball: the 8 slots, header and base are drawn from the centimetre layout', () => {
  assert.equal(DROPBALL_CM.slots, 8)
  assert.equal(DROPBALL_CM.w, 80)
  assert.equal(DROPBALL_CM.h, 150)
  assert.ok(DROPBALL_CM.headerBottom > DROPBALL_CM.pegBottom + 7 * DROPBALL_CM.pegStep, 'pegs stop below the header')
  assert.ok(DROPBALL_CM.slotTop < DROPBALL_CM.pegBottom, 'slots sit below the pegs')
})

test('drop ball: mesh count is small for a phone', () => {
  assert.ok(drop.length <= 20, `drop ball prims: ${drop.length}`)
})

// ── Heights ───────────────────────────────────────────────────────────────────────────────────
test('heights: stored height wins (cm); defaults are 180 cm for the wheel and 150 cm for the drop ball', () => {
  assert.ok(Math.abs(propHeightMetres(WHEEL_DEF, 0.5) - 1.8) < 1e-9)
  assert.ok(Math.abs(propHeightMetres(DROP_DEF, 0.5) - 1.5) < 1e-9)
  assert.ok(Math.abs(propHeightMetres(fixture({ id: 'w', name: 'X', style: 'wheel', unit: 'cm', height: null }), 0.5) - WHEEL.height) < 1e-9)
  assert.ok(Math.abs(propHeightMetres(fixture({ id: 'd', name: 'X', style: 'dropball', unit: 'cm', height: null }), 0.5) - DROPBALL.height) < 1e-9)
  assert.ok(Math.abs(propHeightMetres(fixture({ id: 'w2', name: 'X', style: 'wheel', unit: 'cm', height: 200 }), 0.5) - 2) < 1e-9)
})

// ── Scene model and placement ─────────────────────────────────────────────────────────────────
const content: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: { size: 0.5, unit: 'm' },
  backup_multiplier: 1,
  items: [
    { id: 'i-wheel', fixture_id: 'fx-wheel', x: 2, y: 2, rotation: 0, types: [], product_ids: [] } as unknown as PlacedFixture,
    { id: 'i-drop', fixture_id: 'fx-drop', x: 6, y: 2, rotation: 90, types: [], product_ids: [] } as unknown as PlacedFixture,
    { id: 'i-box', fixture_id: 'fx-box', x: 2, y: 6, rotation: 0, types: [], product_ids: [] } as unknown as PlacedFixture,
    { id: 'i-plain', fixture_id: 'fx-plain', x: 6, y: 6, rotation: 0, types: ['ankle'], product_ids: ['p-a1'] } as unknown as PlacedFixture,
    { id: 'i-rack', fixture_id: 'fx-rack', x: 10, y: 10, rotation: 0, types: ['ankle'], product_ids: ['p-a1'] } as unknown as PlacedFixture,
  ],
  zones: [],
}
const ALL_DEFS = [WHEEL_DEF, DROP_DEF, STOCK_BOX_DEF, PLAIN_BOX_DEF, RACK_DEF]
const ankle: ColourRef = { id: 'p-a1', sku: 'A1', name: 'Test colour', image_url: null, category: 'ankle' } as unknown as ColourRef

test('scene: wheel and drop ball boxes use their props heights and the stock box keeps its colour', () => {
  const model = buildScene3D(content, ALL_DEFS, [ankle])
  const wheelBox = model.boxes.find((b) => b.id === 'i-wheel')!
  assert.ok(Math.abs(wheelBox.h - 1.8) < 1e-9)
  const dropBox = model.boxes.find((b) => b.id === 'i-drop')!
  assert.ok(Math.abs(dropBox.h - 1.5) < 1e-9)
  // The plan box is rounded up to whole grid cells (cell 0.5 m), so it is at least the 28 cm depth.
  assert.ok(dropBox.w >= 0.28 - 1e-9, 'plan box is at least the 28 cm depth, rotated to run along x')
  const stockBox = model.boxes.find((b) => b.id === 'i-box')!
  assert.equal(stockBox.color, '#B08A5A')
})

test('buildProps: wheel and drop ball only; rotation swaps the footprint; the stock box is not a prop', () => {
  const boxes = buildScene3D(content, ALL_DEFS, [ankle]).boxes
  const props = buildProps({ content, fixtures: ALL_DEFS, boxes, front: 'south' })
  assert.deepEqual(props.map((p) => p.id), ['i-wheel', 'i-drop'])
  assert.equal(props[0].kind, 'wheel')
  assert.equal(props[1].kind, 'dropball')
  // Drawn at the true footprint (80 x 28 cm), rotated 90 degrees, centred in its plan box.
  assert.ok(Math.abs(props[1].width - 0.28) < 1e-9)
  assert.ok(Math.abs(props[1].depth - 0.8) < 1e-9)
  assert.ok(Math.abs(props[1].x - boxes.find((b) => b.id === 'i-drop')!.x) < 1e-9, 'centred on the plan box')
  assert.ok(Math.abs(props[0].width - 0.6) < 1e-9 && Math.abs(props[0].depth - 0.6) < 1e-9, 'wheel footprint 60 x 60 cm')
  assert.ok(props.every((p) => p.prims.length > 0))
})

// ── Stock list, Auto colours and backup: props are left out, old layouts unchanged ─────────────
const products: OutputProduct[] = [{ id: 'p-a1', sku: 'A1', name: 'Test colour', image_url: null, category: 'ankle' }]
const emptyHistory: PosHistory = { events: [] }
const outputArgs = { eventDays: 2, eventSize: 'medium' as const, products, history: emptyHistory }

test('stock list: props add no pairs, no colours and no backup rows', () => {
  const withProps = buildOutputs({ ...outputArgs, content, fixtures: ALL_DEFS })
  const withoutProps = buildOutputs({
    ...outputArgs,
    content: { ...content, items: content.items.filter((i) => !['i-wheel', 'i-drop', 'i-box'].includes(i.id)) },
    fixtures: ALL_DEFS,
  })
  assert.deepEqual(withProps.stock, withoutProps.stock, 'stock list unchanged by props')
  assert.deepEqual(withProps.totals, withoutProps.totals, 'totals unchanged by props')
  const rows = withProps.stock.flatMap((g) => g.rows.map((r) => r.sku))
  assert.deepEqual(rows, ['A1'])
})

test('stock list: a prop given a product by mistake still adds nothing', () => {
  const sneaky: LayoutContent = {
    ...content,
    items: [{ id: 'i-wheel', fixture_id: 'fx-wheel', x: 2, y: 2, rotation: 0, types: ['ankle'], product_ids: ['p-a1'], pairs: { 'p-a1': 12 }, auto_pairs: false } as unknown as PlacedFixture],
  }
  const out = buildOutputs({ ...outputArgs, content: sneaky, fixtures: ALL_DEFS })
  assert.equal(out.stock.length, 0)
  assert.equal(out.totals.display, 0)
})

test('used vs owned: props count as used, and an unowned prop is over-owned', () => {
  const out = buildOutputs({ ...outputArgs, content, fixtures: ALL_DEFS })
  const wheelRow = out.fixtures.find((f) => f.name === 'Spinning wheel')!
  assert.equal(wheelRow.used, 1)
  assert.equal(wheelRow.owned, 0)
  assert.equal(wheelRow.over, true)
  const dropRow = out.fixtures.find((f) => f.name === 'Drop ball')!
  assert.equal(dropRow.used, 1)
  assert.equal(dropRow.over, true)
  assert.ok(out.warnings.some((w) => w.startsWith('Spinning wheel')))
})

test('Auto colours: props have no pegboard panels, so they are never auto-filled', () => {
  assert.equal(pegboardPanels(WHEEL_DEF), 0)
  assert.equal(pegboardPanels(DROP_DEF), 0)
  assert.equal(pegboardPanels(STOCK_BOX_DEF), 0)
})

test('old layouts: a plain box and a rack give the same stock as before', () => {
  const oldLayout: LayoutContent = {
    ...content,
    items: content.items.filter((i) => ['i-plain', 'i-rack'].includes(i.id)),
  }
  const out = buildOutputs({ ...outputArgs, content: oldLayout, fixtures: [PLAIN_BOX_DEF, RACK_DEF] })
  assert.equal(out.stock.flatMap((g) => g.rows).length, 1)
  assert.equal(holdsNoStock(PLAIN_BOX_DEF), false)
})

// ── Migration text ────────────────────────────────────────────────────────────────────────────
const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261219_layout_wheel_dropball_fixtures.sql'), 'utf8')
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')

test('migration: style check widened, existing styles kept', () => {
  assert.match(code, /CHECK \(style IN \('box', 'pegboard', 'counter', 'wheel', 'dropball'\)\)/)
  assert.match(code, /DROP CONSTRAINT IF EXISTS layout_fixtures_style_check/)
  assert.match(code, /ADD COLUMN IF NOT EXISTS no_stock BOOLEAN NOT NULL DEFAULT false/)
})

test('migration: the three props are seeded with the brief sizes, skipped if the name exists', () => {
  assert.match(code, /\('Spinning wheel', 60\.00::numeric, 60\.00::numeric, 180\.00::numeric, NULL::text, 'wheel'\)/)
  assert.match(code, /\('Stock box', 70\.00::numeric, 75\.00::numeric, 50\.00::numeric, '#B08A5A'::text, 'box'\)/)
  assert.match(code, /\('Drop ball', 80\.00::numeric, 28\.00::numeric, 150\.00::numeric, NULL::text, 'dropball'\)/)
  assert.match(code, /WHERE NOT EXISTS/)
  assert.match(code, /lower\(btrim\(f\.name\)\) = lower\(v\.name\)/)
  assert.match(code, /'cm'/)
  assert.match(code, /0, 0, v\.color/)
})

test('migration: no UPDATE or DELETE (pg_safeupdate is on)', () => {
  assert.doesNotMatch(code, /\bUPDATE\b/i)
  assert.doesNotMatch(code, /\bDELETE\b/i)
})

console.log(failures === 0 ? '\nAll display prop tests passed.' : `\n${failures} test(s) failed.`)
if (failures > 0) process.exit(1)
