// Unit tests for the event layout parts, recipes, stand sharing, hooks, the
// parts list and the packing checklist (lib/layout/{parts,recipes,racks,hooks,parts-list,pack}.ts).
// Run: npx tsx scripts/test-layout-parts.ts
import assert from 'node:assert/strict'
import { STARTER_PARTS, partNameKey, HOOK_PART_NAME, type PartDef } from '../lib/layout/parts'
import { checkRecipe, resolveStarterLines, starterRecipeFor, STARTER_RECIPES } from '../lib/layout/recipes'
import { buildOutputs } from '../lib/layout/outputs'
import { COUNTER, COUNTER_HEIGHT_M, counterHeightMetres, counterPrims, buildCounters, patchMachinesFor } from '../lib/layout/counter-view'
import { missingForKind, outstandingFor } from '../lib/layout/pack'
import { findStandRuns, standSides, pegboardGeometry, pegboardSpecFor, rackHeightMetres, totalStands, type RackForRun } from '../lib/layout/racks'
import { DEFAULT_HOOK_PAIRS, hookPairsFromSettings, layoutHooks, itemHooks, pairsPerHook } from '../lib/layout/hooks'
import { buildPartsList } from '../lib/layout/parts-list'
import { stageProgress, latestEntries, missingFor, diffPartsLines, layoutNote, isLineDone, type PackEntry } from '../lib/layout/pack'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture, type RecipeLine } from '../lib/layout/types'
import { diffLayout, type DiffNames } from '../lib/layout/diff'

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
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

// ── A library shaped like the brief ─────────────────────────────────────────────
function makeParts(): PartDef[] {
  return STARTER_PARTS.map((p, i) => ({
    id: `p${i}`,
    name: p.name,
    size_variant: p.size_variant,
    kind: p.kind,
    qty_owned: 0,
    photo_url: null,
    notes: null,
    active: true,
  }))
}
const parts = makeParts()
const idOf = (name: string) => {
  const p = parts.find((x) => partNameKey(x.name) === partNameKey(name))
  if (!p) throw new Error(`no part ${name}`)
  return p.id
}
const partIdByKey = new Map(parts.map((p) => [partNameKey(p.name), p.id]))
const partNames = new Map(parts.map((p) => [p.id, p.name]))

function recipeFor(fixtureName: string): RecipeLine[] {
  const starter = starterRecipeFor(fixtureName)
  if (!starter) throw new Error(`no starter ${fixtureName}`)
  return resolveStarterLines(starter, partIdByKey).lines
}

// Cell size 0.5 m. Regular rack 0.69 × 0.35 m → 2 × 1 cells (rounded up). Wide 0.90 × 0.35 → 2 × 1 cells.
const CELL = { size: 0.5, unit: 'm' as const }
function fixture(id: string, name: string, width: number, depth: number, opts: Partial<FixtureDef> = {}): FixtureDef {
  return {
    id, name, width, depth, unit: 'm', height: null, quantity_owned: 10, display_capacity: 0, color: null,
    photo_url: null, notes: null, active: true, accessories: [], style: 'pegboard', top_image_url: null,
    recipe: undefined, ...opts,
  }
}
const regular = fixture('f-reg', 'Regular rack', 0.69, 0.35, { recipe: recipeFor('Regular rack') })
const wide = fixture('f-wide', 'Wide rack', 0.9, 0.35, { recipe: recipeFor('Wide rack') })
const shortReg = fixture('f-sreg', 'Short regular rack', 0.69, 0.35, { recipe: recipeFor('Short regular rack') })
const table = fixture('f-table', 'Table', 1.2, 0.6, { style: 'box', recipe: undefined, display_capacity: 20 })
const FIXTURES = [regular, wide, shortReg, table]

function item(id: string, fixtureId: string, x: number, y: number, rotation: 0 | 90 = 0, extra: Partial<PlacedFixture> = {}): PlacedFixture {
  return { id, fixture_id: fixtureId, x, y, rotation, types: ['crew'], product_ids: [], auto_pairs: true, pairs: {}, patches: false, ...extra }
}
function layout(items: PlacedFixture[], extra: Partial<LayoutContent> = {}): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, cell: CELL, booth: { width: 7, depth: 7, unit: 'm' }, items, zones: [], ...extra }
}

// ── Parts and recipes ─────────────────────────────────────────────────────────────
test('starter parts: 26 names, all unique by key, Regular and Wide separate, consumables marked', () => {
  assert.equal(STARTER_PARTS.length, 26)
  assert.equal(new Set(STARTER_PARTS.map((p) => partNameKey(p.name))).size, 26)
  const consumables = STARTER_PARTS.filter((p) => p.kind === 'consumable').map((p) => p.name).sort()
  assert.deepEqual(consumables, ['Free socks', 'Patches (24 designs)', 'Ziplock bags'])
  assert.equal(STARTER_PARTS.find((p) => p.name === 'Patch machine')!.kind, 'equipment')
  assert.ok(STARTER_PARTS.some((p) => p.name === 'Pegboard panel – regular'))
  assert.ok(STARTER_PARTS.some((p) => p.name === 'Pegboard panel – wide'))
  assert.equal(HOOK_PART_NAME.medium, 'Hook – medium')
})

test('starter recipes: four racks and the Table, stand 2 per rack, five pegboard for tall racks (top 3 stocked by default, 4th optional), two bottom panels for short', () => {
  assert.equal(STARTER_RECIPES.length, 5)
  const reg = resolveStarterLines(starterRecipeFor('Regular rack')!, partIdByKey)
  assert.deepEqual(reg.missing, [])
  assert.equal(reg.lines.find((l) => l.role === 'stand')!.qty, 2)
  assert.equal(reg.lines.find((l) => l.role === 'pegboard')!.qty, 5)
  assert.equal(reg.lines.find((l) => partNames.get(l.part_id) === 'Bulb')!.qty, 4)
  const sh = resolveStarterLines(starterRecipeFor('short wide rack')!, partIdByKey)
  assert.ok(sh.lines.some((l) => partNames.get(l.part_id) === 'Rack stand – 1m' && l.qty === 2))
  assert.ok(!sh.lines.some((l) => partNames.get(l.part_id) === 'Bulb'))
  assert.ok(!sh.lines.some((l) => partNames.get(l.part_id)?.startsWith('Light rail')))
  assert.equal(sh.lines.find((l) => partNames.get(l.part_id) === 'Bottom small panel – wide')!.qty, 2)
  assert.equal(sh.lines.find((l) => l.role === 'pegboard')!.qty, 3)
})

test('starter recipe with a missing part reports it instead of guessing', () => {
  const partial = new Map(partIdByKey)
  partial.delete(partNameKey('Light rail – wide'))
  const r = resolveStarterLines(starterRecipeFor('Wide rack')!, partial)
  assert.deepEqual(r.missing, ['Light rail – wide'])
})

test('checkRecipe: stand must be 2, one stand and one pegboard only, no duplicates', () => {
  const ok: RecipeLine[] = [{ part_id: idOf('Rack stand (2 m)'), qty: 2, role: 'stand' }, { part_id: idOf('Pegboard panel – regular'), qty: 4, role: 'pegboard' }]
  assert.deepEqual(checkRecipe(ok, partNames), [])
  const badStand = [{ part_id: idOf('Rack stand (2 m)'), qty: 1, role: 'stand' as const }]
  assert.match(checkRecipe(badStand, partNames).join(' '), /2 per rack/)
  const twoPeg = [{ part_id: idOf('Pegboard panel – regular'), qty: 1, role: 'pegboard' as const }, { part_id: idOf('Pegboard panel – wide'), qty: 1, role: 'pegboard' as const }]
  assert.match(checkRecipe(twoPeg, partNames).join(' '), /pegboard panel/)
  const dup = [{ part_id: idOf('Bulb'), qty: 1, role: 'other' as const }, { part_id: idOf('Bulb'), qty: 2, role: 'other' as const }]
  assert.match(checkRecipe(dup, partNames).join(' '), /twice/)
})

// ── Hooks ──────────────────────────────────────────────────────────────────────────
test('pairs per hook: medium ankle 8, medium crew/half 6, short 5 for everything', () => {
  assert.equal(pairsPerHook('medium', 'ankle', DEFAULT_HOOK_PAIRS), 8)
  assert.equal(pairsPerHook('medium', 'crew', DEFAULT_HOOK_PAIRS), 6)
  assert.equal(pairsPerHook('medium', 'half', DEFAULT_HOOK_PAIRS), 6)
  assert.equal(pairsPerHook('short', 'ankle', DEFAULT_HOOK_PAIRS), 5)
  assert.equal(pairsPerHook('short', 'crew', DEFAULT_HOOK_PAIRS), 5)
})

test('hook settings: stored values win, junk keeps the default', () => {
  const s = hookPairsFromSettings({ layout_hook_pairs_medium_ankle: '9', layout_hook_pairs_short: 'abc', layout_hook_pairs_medium_crew_half: 0 })
  assert.deepEqual(s, { medium_crew_half: 6, medium_ankle: 9, short: 5 })
})

test('layout hooks default to 6 medium; a placed fixture can override both', () => {
  const l = layoutHooks(DEFAULT_LAYOUT_CONTENT)
  assert.deepEqual(l, { perBoard: 6, type: 'medium' })
  assert.deepEqual(itemHooks(item('a', 'f', 0, 0), l), { perBoard: 6, type: 'medium' })
  assert.deepEqual(itemHooks(item('a', 'f', 0, 0, 0, { hooks_per_board: 7, hook_type: 'short' }), l), { perBoard: 7, type: 'short' })
  assert.deepEqual(layoutHooks({ hooks_per_board: 7, hook_type: 'short' }), { perBoard: 7, type: 'short' })
})

// ── Stand sharing ──────────────────────────────────────────────────────────────────
const rackRect = (x: number, y: number, w = 2, h = 1) => ({ x, y, w, h })
test('three regular racks in a straight row share stands: 3 racks → 4 stands', () => {
  const racks: RackForRun[] = [
    { key: 'a', rect: rackRect(0, 0), rotation: 0, heightM: 2, standPartId: 'S2' },
    { key: 'b', rect: rackRect(2, 0), rotation: 0, heightM: 2, standPartId: 'S2' },
    { key: 'c', rect: rackRect(4, 0), rotation: 0, heightM: 2, standPartId: 'S2' },
  ]
  const runs = findStandRuns(racks)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].stands, 4)
  assert.equal(totalStands(runs), 4)
  const sides = standSides(racks, runs)
  assert.deepEqual(sides.get('a'), { drawLeft: true, drawRight: true })
  assert.deepEqual(sides.get('b'), { drawLeft: false, drawRight: true })
  assert.deepEqual(sides.get('c'), { drawLeft: false, drawRight: true })
  // Drawn stands = right of each + the first left = 4.
  let drawn = 0
  for (const s of sides.values()) drawn += (s.drawLeft ? 1 : 0) + (s.drawRight ? 1 : 0)
  assert.equal(drawn, 4)
})

test('a 1 m and a 2 m rack side by side never share a stand', () => {
  const racks: RackForRun[] = [
    { key: 'tall', rect: rackRect(0, 0), rotation: 0, heightM: 2, standPartId: 'S2' },
    { key: 'short', rect: rackRect(2, 0), rotation: 0, heightM: 1, standPartId: 'S1' },
  ]
  const runs = findStandRuns(racks)
  assert.equal(runs.length, 2)
  assert.equal(totalStands(runs), 4)
})

test('same height and stand but not in a straight line (offset) do not share', () => {
  const racks: RackForRun[] = [
    { key: 'a', rect: rackRect(0, 0), rotation: 0, heightM: 2, standPartId: 'S2' },
    { key: 'b', rect: rackRect(2, 1), rotation: 0, heightM: 2, standPartId: 'S2' },
  ]
  assert.equal(totalStands(findStandRuns(racks)), 4)
})

test('different rotation never shares', () => {
  const racks: RackForRun[] = [
    { key: 'a', rect: rackRect(0, 0), rotation: 0, heightM: 2, standPartId: 'S2' },
    { key: 'b', rect: rackRect(2, 0), rotation: 90, heightM: 2, standPartId: 'S2' },
  ]
  assert.equal(totalStands(findStandRuns(racks)), 4)
})

test('rotated 90°: racks stacked along y share stands', () => {
  const racks: RackForRun[] = [
    { key: 'a', rect: { x: 0, y: 0, w: 1, h: 2 }, rotation: 90, heightM: 2, standPartId: 'S2' },
    { key: 'b', rect: { x: 0, y: 2, w: 1, h: 2 }, rotation: 90, heightM: 2, standPartId: 'S2' },
  ]
  assert.equal(totalStands(findStandRuns(racks)), 3)
})

test('rack height comes from the stored height, else the name ("short" = 1 m, others 2 m)', () => {
  assert.equal(rackHeightMetres(regular, 0.5), 2)
  assert.equal(rackHeightMetres(shortReg, 0.5), 1)
  assert.equal(rackHeightMetres({ ...regular, height: 1.8 }, 0.5), 1.8)
  assert.equal(rackHeightMetres({ ...regular, height: 4, unit: 'cells' }, 0.5), 2)
})

// ── Pegboard model ─────────────────────────────────────────────────────────────────
test('tall pegboard rack: 5 panels drawn, top 3 stocked by default × 6 hooks = 18 hooks (4 optional = 24), logo board, light rail, 4 bulbs', () => {
  const spec = pegboardSpecFor({ def: regular, cellMetres: 0.5, hooksPerBoard: 6, partName: (id) => partNames.get(id) ?? '' })
  assert.equal(spec.panels, 5)
  assert.equal(spec.stockPanels, 3)
  assert.equal(spec.bulbs, 4)
  const g = pegboardGeometry(spec)
  assert.equal(g.tall, true)
  assert.equal(g.boxes.filter((b) => b.kind === 'pegboard').length, 5)
  assert.equal(g.panelCount, 3)
  assert.equal(g.hooks.length, 18)
  assert.equal(pegboardGeometry({ ...spec, stockPanels: 4 }).hooks.length, 24)
  assert.ok(g.boxes.some((b) => b.kind === 'logo_board'))
  assert.ok(g.boxes.some((b) => b.kind === 'light_rail'))
  assert.equal(g.bulbs.length, 4)
  assert.equal(g.boxes.filter((b) => b.kind === 'stand').length, 2)
  assert.ok(g.boxes.some((b) => b.kind === 'base'))
})

test('short pegboard rack: 3 panels, a top small panel, no logo board, no light rail, no bulbs', () => {
  const spec = pegboardSpecFor({ def: shortReg, cellMetres: 0.5, hooksPerBoard: 6, partName: (id) => partNames.get(id) ?? '' })
  const g = pegboardGeometry(spec)
  assert.equal(g.tall, false)
  assert.equal(g.hooks.length, 18)
  assert.ok(!g.boxes.some((b) => b.kind === 'logo_board'))
  assert.ok(!g.boxes.some((b) => b.kind === 'light_rail'))
  assert.equal(g.boxes.filter((b) => b.kind === 'bottom_panel').length, 1)
  assert.equal(g.boxes.filter((b) => b.kind === 'top_panel').length, 1)
  assert.equal(g.bulbs.length, 0)
})

test('a rack without a recipe still draws with the defaults (4 panels, top board, 4 bulbs)', () => {
  const bare = fixture('f-bare', 'Regular rack', 0.69, 0.35)
  const spec = pegboardSpecFor({ def: bare, cellMetres: 0.5, hooksPerBoard: 7, partName: () => '' })
  assert.equal(spec.panels, 4)
  assert.equal(spec.bulbs, 4)
  assert.equal(pegboardGeometry(spec).hooks.length, 28)
})

// ── Parts list ─────────────────────────────────────────────────────────────────────
test('parts list: three regular racks in a row → stands 4, 15 pegboard panels (5 each), hooks 54 (top 3 × 6 each), bulbs 12', () => {
  const content = layout([
    item('r1', 'f-reg', 0, 0),
    item('r2', 'f-reg', 2, 0),
    item('r3', 'f-reg', 4, 0),
  ])
  const list = buildPartsList({ content, fixtures: FIXTURES, parts, cellMetres: 0.5 })
  const line = (n: string) => list.lines.find((l) => l.name === n)!
  assert.equal(line('Rack stand (2 m)').needed, 4)
  assert.equal(line('Pegboard panel – regular').needed, 15)
  assert.equal(line('Hook – medium').needed, 54)
  assert.equal(line('Hook – medium').from.hooks, 54)
  assert.equal(line('Bulb').needed, 12)
  assert.equal(list.stand_runs[0].text, '3 racks in a row → 4 stands')
  assert.equal(list.hook_notes[0].hooks, 18)
  assert.equal(list.totals.stands, 4)
})

test('parts list: owned quantities, shortfall never negative, extras added, hooks 7 short', () => {
  const owned = parts.map((p) => (p.name === 'Bulb' ? { ...p, qty_owned: 20 } : p.name === 'Foamboard' ? { ...p, qty_owned: 1 } : p.name === 'Hook – short' ? { ...p, qty_owned: 0 } : p))
  const content = layout(
    [item('s1', 'f-sreg', 0, 0, 0, { hooks_per_board: 7, hook_type: 'short' })],
    { extras: [{ part_id: idOf('Foamboard'), qty: 3 }, { part_id: idOf('Extension cord'), qty: 2 }] },
  )
  const list = buildPartsList({ content, fixtures: FIXTURES, parts: owned, cellMetres: 0.5 })
  const hook = list.lines.find((l) => l.name === 'Hook – short')!
  assert.equal(hook.needed, 21)
  assert.equal(hook.short, 21)
  const foam = list.lines.find((l) => l.name === 'Foamboard')!
  assert.equal(foam.needed, 3)
  assert.equal(foam.short, 2)
  assert.equal(foam.from.extras, 3)
  assert.equal(list.lines.find((l) => l.name === 'Extension cord')!.needed, 2)
  assert.ok(!list.lines.some((l) => l.name === 'Bulb'), 'short rack has no bulbs')
  assert.ok(list.lines.every((l) => l.short >= 0))
})

test('parts list: a hook part missing from the library is a warning, not a silent zero', () => {
  const noHook = parts.filter((p) => p.name !== 'Hook – medium')
  const list = buildPartsList({ content: layout([item('r1', 'f-reg', 0, 0)]), fixtures: FIXTURES, parts: noHook, cellMetres: 0.5 })
  assert.ok(list.warnings.some((w) => w.includes('Hook – medium')))
})

// ── The event Table (counter) ────────────────────────────────────────────────────
const counterTable = fixture('f-counter', 'Table', 4, 2, { unit: 'ft', height: 3, style: 'counter', display_capacity: 0, quantity_owned: 3, recipe: recipeFor('Table') })

test('Table starter recipe: all parts in the library, patch machines optional ×2, patches ×24, consumables as lines', () => {
  const starter = resolveStarterLines(starterRecipeFor('Table')!, partIdByKey)
  assert.deepEqual(starter.missing, [])
  assert.equal(starterRecipeFor('Table')!.style, 'counter')
  const byName = (n: string) => starter.lines.find((l) => partNames.get(l.part_id) === n)
  assert.equal(byName('Patch machine')!.qty, 2)
  assert.equal(byName('Patch machine')!.optional, true)
  assert.equal(byName('Patches (24 designs)')!.qty, 24)
  assert.equal(byName('Ziplock bags')!.qty, 1)
  assert.equal(byName('Free socks')!.qty, 1)
  assert.equal(starter.lines.filter((l) => l.optional).length, 1)
  assert.deepEqual(checkRecipe(starter.lines, partNames), [])
})

test('Table with patch machines on: machines, patches and consumables all on the parts list', () => {
  const list = buildPartsList({ content: layout([item('t1', 'f-counter', 0, 3)]), fixtures: [...FIXTURES, counterTable], parts, cellMetres: 0.5 })
  const need = (n: string) => list.lines.find((l) => l.name === n)
  assert.equal(need('Patch machine')!.needed, 2)
  assert.equal(need('Patches (24 designs)')!.needed, 24)
  assert.equal(need('Patches (24 designs)')!.kind, 'consumable')
  assert.equal(need('Ziplock bags')!.kind, 'consumable')
  assert.equal(need('Card terminal')!.needed, 1)
  assert.equal(need('Patch machine')!.kind, 'equipment')
})

test('Table with "Bring patch machines" off: the two machines drop off the parts list, the rest stays', () => {
  const list = buildPartsList({ content: layout([item('t1', 'f-counter', 0, 3, 0, { bring_patch_machines: false })]), fixtures: [...FIXTURES, counterTable], parts, cellMetres: 0.5 })
  assert.equal(list.lines.find((l) => l.name === 'Patch machine'), undefined)
  assert.equal(list.lines.find((l) => l.name === 'Patches (24 designs)')!.needed, 24)
  assert.equal(list.lines.find((l) => l.name === 'Company phone')!.needed, 1)
})

test('Table holds no stock: no pairs, no stock rows, capacity 0 even when a colour is picked', () => {
  const products = [{ id: 'c-crew', sku: 'CR-01', name: 'Crew black', image_url: null, category: 'crew' }]
  const content = layout([item('t1', 'f-counter', 0, 3, 0, { product_ids: ['c-crew'], auto_pairs: false, pairs: { 'c-crew': 40 } })])
  const out = buildOutputs({ content, fixtures: [...FIXTURES, counterTable], products, history: { events: [{ event_id: 'e1', size: 'medium', days: 2, pairs: { 'c-crew': 10 } }] }, eventDays: 1, eventSize: 'medium' })
  assert.equal(out.totals.display, 0)
  assert.equal(out.stock.length, 0)
  assert.equal(out.fixtures.find((f) => f.fixture_id === 'f-counter')!.capacity, 0)
})

test('Table: consumables never a loss; equipment still is', () => {
  assert.equal(missingForKind('consumable', 24, 0), null)
  assert.equal(outstandingFor('consumable', 24, 0, 0), 0)
  assert.equal(missingForKind('equipment', 2, 0), 2)
  assert.equal(outstandingFor('equipment', 2, 0, 0), 2)
  assert.equal(outstandingFor('equipment', 2, 0, 2), 0)
})

test('counter model: 9 castors (5 front, 2 per end), open-back cabinet, wings, cable hole 100 mm in, machines per toggle', () => {
  const prims = counterPrims({ width: 1.2192, depth: 0.6096, height: COUNTER_HEIGHT_M, machines: 2 })
  assert.equal(prims.filter((p) => p.kind === 'wheel').length, 9)
  assert.equal(prims.filter((p) => p.kind === 'wing').length, 2)
  assert.equal(prims.filter((p) => p.kind === 'machine').length, 2)
  assert.equal(counterPrims({ width: 1.2, depth: 0.6, height: 0.9, machines: 0 }).filter((p) => p.kind === 'machine').length, 0)
  const hole = prims.find((p) => p.kind === 'hole')!
  near(hole.x, COUNTER.holeInset)
  near(hole.z, COUNTER.holeInset)
  assert.ok(prims.some((p) => p.kind === 'sticker'))
  assert.ok(prims.some((p) => p.kind === 'patch_board' && p.rotX < 0))
  assert.ok(prims.some((p) => p.kind === 'qr_sign'))
  assert.equal(prims.filter((p) => p.kind === 'clip').length, 12)
  // Front sticker sits on the front face (z at the depth).
  near(prims.find((p) => p.kind === 'sticker')!.z, 0.6096 + 0.002)
})

test('counter height: 3 ft by default, the stored height when set (in ft)', () => {
  near(counterHeightMetres({ height: null, unit: 'ft' }, 0.5), COUNTER_HEIGHT_M)
  near(counterHeightMetres({ height: 3, unit: 'ft' }, 0.5), 0.9144, 1e-6)
})

test('patch machines per placed Table: the optional recipe qty, or 0 when the toggle is off', () => {
  assert.equal(patchMachinesFor(counterTable, undefined), 2)
  assert.equal(patchMachinesFor(counterTable, true), 2)
  assert.equal(patchMachinesFor(counterTable, false), 0)
})

test('buildCounters: a counter gets its own box and logo, a box fixture is left alone', () => {
  const boxes = [
    { id: 't1', name: 'Table', x: 1, z: 1, w: 1.2192, d: 0.6096, h: 0.9144, color: '#000', heightIsDefault: false, stack: 1, photoKind: 'top' as const, skus: [], patches: false },
    { id: 'r1', name: 'Regular rack', x: 3, z: 3, w: 0.69, d: 0.35, h: 2, color: '#000', heightIsDefault: true, stack: 1, photoKind: 'front' as const, skus: [], patches: false },
  ]
  const content = layout([item('t1', 'f-counter', 0, 3), item('r1', 'f-reg', 4, 4)])
  const models = buildCounters({ content, fixtures: [...FIXTURES, counterTable], boxes, front: 'south' })
  assert.equal(models.length, 1)
  assert.equal(models[0].logoUrl, '/xocks-logo.png')
  assert.equal(models[0].machines, 2)
})

test('diff: bring patch machines off and on are logged as change lines', () => {
  const before = layout([item('t1', 'f-counter', 0, 3)])
  const off = layout([item('t1', 'f-counter', 0, 3, 0, { bring_patch_machines: false })])
  const names: DiffNames = { fixtureName: () => 'Table', colourLabel: () => 'c' }
  assert.deepEqual(diffLayout(before, off, names), ['Table: bring patch machines off'])
  assert.deepEqual(diffLayout(off, before, names), ['Table: bring patch machines on'])
  assert.deepEqual(diffLayout(before, layout([item('t1', 'f-counter', 0, 3)]), names), [])
})

test('table (no recipe) contributes nothing to the parts list', () => {
  const list = buildPartsList({ content: layout([item('t1', 'f-table', 0, 3)]), fixtures: FIXTURES, parts, cellMetres: 0.5 })
  assert.equal(list.lines.length, 0)
})

// ── Packing checklist ──────────────────────────────────────────────────────────────
const e = (stage: PackEntry['stage'], part: string, qty: number, at: string, version = 1): PackEntry => ({
  stage, part_id: part, qty, prev_qty: 0, layout_version: version, via: 'xcms', actor_name: 'Ana', changed_at: at,
})

test('stage progress: tick reaches needed; partial count is not done; untick undoes', () => {
  const lines = [{ part_id: 'a', needed: 4 }, { part_id: 'b', needed: 2 }, { part_id: 'c', needed: 1 }]
  const latest = latestEntries([
    e('packed_office', 'a', 4, '2026-12-01T10:00:00Z'),
    e('packed_office', 'b', 1, '2026-12-01T10:01:00Z'),
  ])
  assert.deepEqual(stageProgress('packed_office', lines, latest), { done: 1, total: 3 })
  const after = latestEntries([
    e('packed_office', 'a', 4, '2026-12-01T10:00:00Z'),
    e('packed_office', 'b', 2, '2026-12-01T10:01:00Z'),
    e('packed_office', 'a', 0, '2026-12-01T10:02:00Z'),
  ])
  assert.deepEqual(stageProgress('packed_office', lines, after), { done: 1, total: 3 })
  assert.equal(isLineDone('set_up_booth', 4, undefined), false)
})

test('packed back: a returned count (even 0) marks the line counted; missing = needed − returned', () => {
  const lines = [{ part_id: 'a', needed: 4 }, { part_id: 'b', needed: 2 }]
  const latest = latestEntries([e('packed_back', 'a', 0, '2026-12-02T09:00:00Z')])
  assert.deepEqual(stageProgress('packed_back', lines, latest), { done: 1, total: 2 })
  assert.equal(missingFor(4, 0), 4)
  assert.equal(missingFor(4, 3), 1)
  assert.equal(missingFor(2, 5), 0)
  assert.equal(missingFor(2, undefined), 2)
})

test('layout changes since a stage started: lines added, removed, changed; version only = saved', () => {
  const started = [{ part_id: 'a', name: 'Bulb', needed: 4 }, { part_id: 'b', name: 'Foamboard', needed: 3 }]
  const now = [{ part_id: 'a', name: 'Bulb', needed: 6 }, { part_id: 'c', name: 'Hook – short', needed: 5 }]
  const c = diffPartsLines(started, now)
  assert.deepEqual(c.changed, ['Bulb: 4 → 6'])
  assert.deepEqual(c.added, ['Hook – short ×5'])
  assert.deepEqual(c.removed, ['Foamboard (was 3)'])
  assert.equal(layoutNote(3, 4, c), 'changed')
  assert.equal(layoutNote(3, 4, diffPartsLines(started, started)), 'saved')
  assert.equal(layoutNote(3, 3, c), 'same')
})

test('loss rule: a tick count stays inside what is needed for done-ness', () => {
  assert.equal(isLineDone('packed_office', 4, e('packed_office', 'a', 5, '2026-12-01T10:00:00Z')), true)
  assert.equal(isLineDone('packed_office', 4, e('packed_office', 'a', 3, '2026-12-01T10:00:00Z')), false)
})

// ── Layout hooks and extras in the change log ─────────────────────────────────────
const diffNames: DiffNames = {
  fixtureName: (id) => FIXTURES.find((f) => f.id === id)?.name ?? 'A fixture',
  colourLabel: (id) => id,
  partName: (id) => partNames.get(id) ?? 'A removed part',
}
const foamId = idOf('Foamboard')
const cordId = idOf('Extension cord')

test('diff: no hook or extras lines when only the defaults differ from missing fields', () => {
  const before = layout([item('a', 'f-reg', 0, 0)], { hooks_per_board: undefined, hook_type: undefined, extras: undefined })
  const after = layout([item('a', 'f-reg', 0, 0, 0, { hooks_per_board: null, hook_type: null })], { hooks_per_board: 6, hook_type: 'medium', extras: [] })
  assert.deepEqual(diffLayout(before, after, diffNames), [])
})

test('diff: layout hooks per board and hook type changes are described', () => {
  const lines = diffLayout(layout([]), layout([], { hooks_per_board: 7, hook_type: 'short' }), diffNames)
  assert.deepEqual(lines, ['Hooks per board 6 → 7', 'Hook type Medium → Short'])
})

test('diff: a per-fixture hooks override is described, with "layout default" when cleared', () => {
  const before = layout([item('a', 'f-reg', 0, 0, 0, { hooks_per_board: null, hook_type: 'short' })])
  const after = layout([item('a', 'f-reg', 0, 0, 0, { hooks_per_board: 7, hook_type: null })])
  assert.deepEqual(diffLayout(before, after, diffNames), [
    'Regular rack: hooks per board layout default → 7',
    'Regular rack: hook type short → layout default',
  ])
})

test('diff: extras added, qty changed and removed are described with part names', () => {
  const before = layout([], { extras: [{ part_id: foamId, qty: 2 }, { part_id: cordId, qty: 1 }] })
  const after = layout([], { extras: [{ part_id: foamId, qty: 5 }, { part_id: idOf('Bulb'), qty: 3 }] })
  assert.deepEqual(diffLayout(before, after, diffNames), [
    `Extra ${partNames.get(foamId)} qty 2 → 5`,
    `Extra added: ${partNames.get(idOf('Bulb'))} × 3`,
    `Extra removed: ${partNames.get(cordId)}`,
  ])
})

test('diff: extras without a part-name resolver say "a part" (server fallback)', () => {
  const lines = diffLayout(layout([], { extras: [] }), layout([], { extras: [{ part_id: foamId, qty: 4 }] }), { fixtureName: () => 'x', colourLabel: () => 'y' })
  assert.deepEqual(lines, ['Extra added: a part × 4'])
})

test('diff: existing change lines are unchanged for a booth move', () => {
  const before = layout([item('a', 'f-reg', 0, 0)])
  const after = layout([item('a', 'f-reg', 2, 0)])
  assert.deepEqual(diffLayout(before, after, diffNames), ['Regular rack: moved from (0, 0) to (2, 0)'])
})

// ── Done ─────────────────────────────────────────────────────────────────────────────
console.log(failures === 0 ? '\nAll layout parts tests passed.' : `\n${failures} test(s) failed.`)
if (failures > 0) process.exit(1)
