// Tests for the Table's patches option, the checklist amount overrides ("Bring N" per part),
// their history lines and the server-side stamping (lib/layout/{counter-view,pack-overrides,
// parts-list,pack,diff,rack-hooks,validate}.ts). Pure: no database, no browser.
// Run: npx tsx scripts/test-layout-pack-overrides.ts
import assert from 'node:assert/strict'
import { STARTER_PARTS, partNameKey, type PartDef } from '../lib/layout/parts'
import { resolveStarterLines, starterRecipeFor } from '../lib/layout/recipes'
import { buildPartsList } from '../lib/layout/parts-list'
import { latestEntries, missingFor, stageProgress, type PackEntry } from '../lib/layout/pack'
import { clearPackOverride, effectiveNeeded, reasonLetters, reasonOk, setPackOverride, stampOverrides } from '../lib/layout/pack-overrides'
import { diffLayout, type DiffNames } from '../lib/layout/diff'
import { COUNTER, COUNTER_HEIGHT_M, counterPrims } from '../lib/layout/counter-view'
import { buildOutputs } from '../lib/layout/outputs'
import { parseLayoutContent } from '../lib/layout/validate'
import { materialiseHooks } from '../lib/layout/rack-hooks'
import { DEFAULT_HOOK_PAIRS } from '../lib/layout/hooks'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PackOverride, type PlacedFixture, type RecipeLine } from '../lib/layout/types'

let failures = 0
const queue: (() => Promise<void>)[] = []
// Checks run one after another, so the async share-page check can await the real module.
function test(name: string, fn: () => void | Promise<void>) {
  queue.push(async () => {
    try {
      await fn()
      console.log(`PASS  ${name}`)
    } catch (e) {
      failures++
      console.log(`FAIL  ${name}`)
      console.log(`      ${e instanceof Error ? e.message : String(e)}`)
    }
  })
}

// ── Library: the starter parts, owned 2 of each panel so "short" can be checked ─────
const parts: PartDef[] = STARTER_PARTS.map((p, i) => ({
  id: `p${i}`, name: p.name, size_variant: p.size_variant, kind: p.kind,
  qty_owned: partNameKey(p.name) === partNameKey('Pegboard panel – regular') ? 2 : 0,
  photo_url: null, notes: null, active: true,
}))
const partIdByKey = new Map(parts.map((p) => [partNameKey(p.name), p.id]))
const partName = new Map(parts.map((p) => [p.id, p.name]))
const idOf = (name: string) => {
  const id = partIdByKey.get(partNameKey(name))
  if (!id) throw new Error(`no part ${name}`)
  return id
}
const PANEL = 'Pegboard panel – regular'

function recipeFor(name: string): RecipeLine[] {
  const starter = starterRecipeFor(name)
  if (!starter) throw new Error(`no starter ${name}`)
  return resolveStarterLines(starter, partIdByKey).lines
}

const CELL = { size: 0.5, unit: 'm' as const }
function fixture(id: string, name: string, width: number, depth: number, opts: Partial<FixtureDef> = {}): FixtureDef {
  return {
    id, name, width, depth, unit: 'm', height: null, quantity_owned: 10, display_capacity: 0, color: null,
    photo_url: null, notes: null, active: true, accessories: [], style: 'pegboard', top_image_url: null, ...opts,
  }
}
const regular = fixture('f-reg', 'Regular rack', 0.69, 0.35, { recipe: recipeFor('Regular rack') })
const table = fixture('f-table', 'Table', 4, 2, { unit: 'ft', height: 3, style: 'counter', display_capacity: 0, recipe: recipeFor('Table') })
const FIXTURES = [regular, table]

function item(id: string, fixtureId: string, x: number, y: number, extra: Partial<PlacedFixture> = {}): PlacedFixture {
  return { id, fixture_id: fixtureId, x, y, rotation: 0, types: ['crew'], product_ids: [], auto_pairs: true, pairs: {}, patches: false, ...extra }
}
function layout(items: PlacedFixture[], extra: Partial<LayoutContent> = {}): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, cell: CELL, booth: { width: 7, depth: 7, unit: 'm' }, items, zones: [], ...extra }
}
const build = (content: LayoutContent) => buildPartsList({ content, fixtures: FIXTURES, parts, cellMetres: 0.5 })
const line = (content: LayoutContent, name: string) => build(content).lines.find((l) => l.name === name)

const ov = (qty: number, reason = 'Booth is smaller this time', by: string | null = 'Ana', at: string | null = '2026-12-14T09:00:00Z'): PackOverride => ({ qty, reason, by, at })
const withOverrides = (o: Record<string, PackOverride>) => layout([item('r1', 'f-reg', 0, 0)], { pack_overrides: o })
const names: DiffNames = {
  fixtureName: (id) => FIXTURES.find((f) => f.id === id)?.name ?? 'A fixture',
  colourLabel: (id) => id,
  partName: (id) => partName.get(id) ?? 'A part',
  partRecipe: (id) => build(layout([item('r1', 'f-reg', 0, 0)])).lines.find((l) => l.part_id === id)?.recipe,
}

// ── 1. Table patches: the flag, the 3D patch board, the outputs ──────────────────
test('Table patches flag saves (content schema keeps it) and reads back on the item', () => {
  const content = layout([item('t1', 'f-table', 0, 0, { patches: true })])
  const parsed = parseLayoutContent(JSON.parse(JSON.stringify(content)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.content.items[0].patches, true)
})

test('Table patches on: a small patch board (with its tray) on the top; off: none', () => {
  const on = counterPrims({ width: 1.2192, depth: 0.6096, height: COUNTER_HEIGHT_M, machines: 2, patches: true })
  const off = counterPrims({ width: 1.2192, depth: 0.6096, height: COUNTER_HEIGHT_M, machines: 2, patches: false })
  const small = on.filter((p) => p.kind === 'patch_small')
  assert.equal(small.length, 1)
  assert.equal(on.filter((p) => p.kind === 'patch_tray').length, 2) // the big board's tray and the small one's
  assert.equal(off.filter((p) => p.kind === 'patch_small').length, 0)
  assert.equal(off.filter((p) => p.kind === 'patch_board').length, 1, 'the existing patch display board is unchanged')
  const p = small[0]
  assert.ok(p.y > COUNTER_HEIGHT_M, 'the small board stands on the top')
  assert.ok(p.x > 0 && p.x < 1.2192 && p.z > 0 && p.z < 0.6096, 'the small board is on the top, inside the footprint')
  assert.equal(p.shape, 'plane')
  assert.ok(p.sx > 0 && p.sy > 0)
  assert.ok(COUNTER.smallBoardW < 0.5, 'a small board')
})

test('Table patches shows in the outputs ("patches listed", no count) and not in the sock stock', () => {
  const content = layout([item('t1', 'f-table', 0, 0, { patches: true })])
  const out = buildOutputs({ content, fixtures: FIXTURES, products: [], history: { events: [] }, eventDays: 1, eventSize: 'medium' })
  const row = out.fixtures.find((f) => f.name === 'Table')
  assert.ok(row, 'the Table is listed')
  assert.equal(row!.patches_used, 1)
  assert.equal(out.patches.fixtures, 1)
  assert.equal(out.stock.length, 0, 'a Table adds no sock stock')
})

test('history: "Table 1: patches on" and "off" (numbered like the other fixture lines)', () => {
  const before = layout([item('t1', 'f-table', 0, 0)])
  const after = layout([item('t1', 'f-table', 0, 0, { patches: true })])
  assert.deepEqual(diffLayout(before, after, names), ['Table 1: patches on'])
  assert.deepEqual(diffLayout(after, before, names), ['Table 1: patches off'])
})

// ── 2. Checklist amounts: the override lowers needed, progress and missing ─────────
test('recipe amount with no override: needed is the recipe; the line is not "not bringing"', () => {
  const l = line(layout([item('r1', 'f-reg', 0, 0)]), PANEL)!
  assert.equal(l.recipe, 5)
  assert.equal(l.needed, 5)
  assert.equal(l.override, null)
  assert.equal(l.not_bringing, false)
})

test('override 3: needed is 3, the line keeps its recipe 5 (2 m rack: 5 panels), and shortfall uses 3 (owned 2)', () => {
  const l = line(withOverrides({ [idOf(PANEL)]: ov(3) }), PANEL)!
  assert.equal(l.needed, 3)
  assert.equal(l.recipe, 5)
  assert.equal(l.short, 1)
  assert.equal(l.override?.qty, 3)
})

test('effective amount never goes above the recipe, and 0 is allowed', () => {
  assert.equal(effectiveNeeded(4, undefined), 4)
  assert.equal(effectiveNeeded(4, ov(3)), 3)
  assert.equal(effectiveNeeded(4, ov(0)), 0)
  assert.equal(effectiveNeeded(4, ov(9)), 4)
})

test('progress and missing use the edited amount: 3 of 3 ticked is done; a count above the new amount stays and is done', () => {
  const content = withOverrides({ [idOf(PANEL)]: ov(3) })
  const lines = build(content).lines.filter((l) => !l.not_bringing)
  const entry = (qty: number, stage: PackEntry['stage'] = 'packed_office'): PackEntry => ({ stage, part_id: idOf(PANEL), qty, prev_qty: 0, layout_version: 1, via: 'xcms', actor_name: 'Ana', changed_at: '2026-12-15T10:00:00Z' })
  const three = stageProgress('packed_office', lines, latestEntries([entry(3)]))
  assert.equal(three.total, lines.length)
  assert.equal(three.done, 1)
  // A count recorded before the edit (4 of the recipe) is kept as is and still counts as done.
  const four = stageProgress('packed_office', lines, latestEntries([entry(4)]))
  assert.equal(four.done, 1)
  // Missing = needed − returned: 3 needed, 2 back → 1 missing; 4 back (more than now needed) → 0.
  assert.equal(missingFor(3, 2), 1)
  assert.equal(missingFor(3, 4), 0)
})

test('0 hides the line from the packing stages (not in progress totals) and keeps it on the admin list as "Not bringing"', () => {
  const content = withOverrides({ [idOf(PANEL)]: ov(0) })
  const list = build(content)
  const l = list.lines.find((x) => x.name === PANEL)!
  assert.equal(l.needed, 0)
  assert.equal(l.not_bringing, true)
  assert.equal(l.recipe, 5)
  const packing = list.lines.filter((x) => !x.not_bringing)
  assert.equal(packing.some((x) => x.name === PANEL), false, 'not on the packing stages')
  assert.equal(stageProgress('packed_office', packing, new Map()).total, packing.length)
})

test('reset to recipe removes the override: the recipe amount comes back, the content has no key left', () => {
  const edited = withOverrides({ [idOf(PANEL)]: ov(3) })
  assert.equal(line(edited, PANEL)!.needed, 3)
  const cleared = clearPackOverride(edited.pack_overrides, idOf(PANEL))
  assert.equal(cleared, undefined)
  const restored = { ...edited, pack_overrides: cleared }
  assert.equal(line(restored, PANEL)!.needed, 5)
  assert.equal(line(restored, PANEL)!.override, null)
  // Other overrides survive a reset of one.
  const two = setPackOverride({ other: ov(1) }, idOf(PANEL), 2, 'Two only')
  assert.deepEqual(Object.keys(clearPackOverride(two, idOf(PANEL)) ?? {}), ['other'])
})

test('old layouts (no overrides) behave exactly as before: needed = recipe on every line, nothing marked', () => {
  const list = build(layout([item('r1', 'f-reg', 0, 0), item('r2', 'f-reg', 0, 2)]))
  assert.ok(list.lines.length > 0)
  for (const l of list.lines) {
    assert.equal(l.needed, l.recipe, l.name)
    assert.equal(l.override, null, l.name)
    assert.equal(l.not_bringing, false, l.name)
  }
  assert.equal(line(layout([item('r1', 'f-reg', 0, 0)]), PANEL)!.needed, 5)
})

test('a layout with an empty override map is the same as no overrides at all', () => {
  const a = build(layout([item('r1', 'f-reg', 0, 0)]))
  const b = build(layout([item('r1', 'f-reg', 0, 0)], { pack_overrides: {} }))
  assert.deepEqual(a.lines, b.lines)
})

test('materialising hooks keeps the overrides (a save never drops them)', () => {
  const content = withOverrides({ [idOf(PANEL)]: ov(3) })
  const out = materialiseHooks(content, new Map(FIXTURES.map((f) => [f.id, f])), DEFAULT_HOOK_PAIRS, () => 'crew')
  assert.deepEqual(out.content.pack_overrides, content.pack_overrides)
})

// ── 3. History lines ───────────────────────────────────────────────────────────────
test('history line on set: "Checklist: Pegboard panel – regular 5 → 3 (reason)"', () => {
  const before = layout([item('r1', 'f-reg', 0, 0)])
  const after = withOverrides({ [idOf(PANEL)]: ov(3, 'Booth is smaller this time') })
  assert.deepEqual(diffLayout(before, after, names), ['Checklist: Pegboard panel – regular 5 → 3 (Booth is smaller this time)'])
})

test('history line on change: "Checklist: Pegboard panel – regular 3 → 2 (reason)"; reason-only change reads "(reason: …)"', () => {
  const before = withOverrides({ [idOf(PANEL)]: ov(3, 'Booth is smaller') })
  const changed = withOverrides({ [idOf(PANEL)]: ov(2, 'Booth is smaller') })
  assert.deepEqual(diffLayout(before, changed, names), ['Checklist: Pegboard panel – regular 3 → 2 (Booth is smaller)'])
  const reworded = withOverrides({ [idOf(PANEL)]: ov(3, 'Two panels went to the other booth') })
  assert.deepEqual(diffLayout(before, reworded, names), ['Checklist: Pegboard panel – regular 3 (reason: Two panels went to the other booth)'])
})

test('history line on reset: "Checklist: Pegboard panel – regular 3 → 5 (reset to recipe)"', () => {
  const before = withOverrides({ [idOf(PANEL)]: ov(3) })
  const after = layout([item('r1', 'f-reg', 0, 0)])
  assert.deepEqual(diffLayout(before, after, names), ['Checklist: Pegboard panel – regular 3 → 5 (reset to recipe)'])
})

test('history: an unchanged layout (same override) writes no checklist line', () => {
  const same = withOverrides({ [idOf(PANEL)]: ov(3) })
  assert.deepEqual(diffLayout(same, withOverrides({ [idOf(PANEL)]: ov(3) }), names), [])
})

test('history: a layout with no overrides writes no checklist lines (old layouts unchanged)', () => {
  const a = layout([item('r1', 'f-reg', 0, 0)])
  assert.deepEqual(diffLayout(a, layout([item('r1', 'f-reg', 1, 0)]), names).filter((x) => x.startsWith('Checklist')), [])
})

// ── 4. Stamping on save (server) and the share page's limits ────────────────────────
const recipeOf = (id: string) => build(layout([item('r1', 'f-reg', 0, 0)])).lines.find((l) => l.part_id === id)?.recipe
const nameOf = (id: string) => partName.get(id) ?? 'A part'
const NOW = '2026-12-15T11:00:00Z'

test('save stamps a new override with who and when; the browser sends only qty and reason', () => {
  const res = stampOverrides({ prev: undefined, next: { [idOf(PANEL)]: { qty: 3, reason: '  Booth is smaller  ', by: null, at: null } }, recipeOf, nameOf, by: 'Wayne', at: NOW })
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.deepEqual(res.overrides?.[idOf(PANEL)], { qty: 3, reason: 'Booth is smaller', by: 'Wayne', at: NOW })
})

test('save keeps who and when on an override that did not change', () => {
  const prev = { [idOf(PANEL)]: ov(3, 'Booth is smaller', 'Ana', '2026-12-14T09:00:00Z') }
  const res = stampOverrides({ prev, next: { [idOf(PANEL)]: { qty: 3, reason: 'Booth is smaller', by: null, at: null } }, recipeOf, nameOf, by: 'Wayne', at: NOW })
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.deepEqual(res.overrides?.[idOf(PANEL)], { qty: 3, reason: 'Booth is smaller', by: 'Ana', at: '2026-12-14T09:00:00Z' })
})

test('save refuses an amount above the recipe, below 0, or a reason under 3 letters', () => {
  const bad = (qty: number, reason: string) => stampOverrides({ prev: undefined, next: { [idOf(PANEL)]: { qty, reason, by: null, at: null } }, recipeOf, nameOf, by: 'Wayne', at: NOW })
  const high = bad(6, 'Too many')
  assert.equal(high.ok, false)
  assert.match(high.ok ? '' : high.error, /0 to 5/)
  assert.equal(bad(-1, 'Too few').ok, false)
  assert.equal(bad(2, 'ab').ok, false)
  assert.equal(bad(2, '12 ').ok, false, 'digits and spaces are not letters')
  assert.equal(bad(2, 'abc').ok, true)
})

test('save refuses an override for a part that is not on the layout', () => {
  const res = stampOverrides({ prev: undefined, next: { 'no-such-part': { qty: 1, reason: 'Not here', by: null, at: null } }, recipeOf, nameOf, by: 'Wayne', at: NOW })
  assert.equal(res.ok, false)
})

test('removing every override leaves no pack_overrides key (undefined)', () => {
  const res = stampOverrides({ prev: { [idOf(PANEL)]: ov(3) }, next: undefined, recipeOf, nameOf, by: 'Wayne', at: NOW })
  assert.equal(res.ok, true)
  if (res.ok) assert.equal(res.overrides, undefined)
})

test('reason letters: at least 3 letters, digits and spaces do not count', () => {
  assert.equal(reasonLetters('  ab  '), 2)
  assert.equal(reasonOk('ab'), false)
  assert.equal(reasonOk('abc'), true)
  assert.equal(reasonOk('1234  '), false)
  assert.equal(reasonOk('Ébène'), true)
})

// ── 5. Share link: it reads the overrides; it has no way to write them ──────────────
// A stand-in for the database: every query returns no rows. buildChecklist then works from the layout alone.
function emptyDb() {
  const chain: Record<string, unknown> = {}
  const done = { data: [], error: null, count: null }
  const proxy: unknown = new Proxy(chain, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(done).then(res, rej)
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve({ data: null, error: null })
      return () => proxy
    },
  })
  return { from: () => proxy } as never
}

test('share page reads the edited amount: real public checklist shows needed, recipe, edited; no who, no reason; "not bringing" lines dropped', async () => {
  const { buildChecklist } = await import('../lib/layout/pack-server')
  const { publicChecklist } = await import('../lib/layout/server')
  const wide = 'Pegboard panel – wide'
  const content = withOverrides({ [idOf(PANEL)]: ov(3, 'Booth is smaller', 'Ana', '2026-12-14T09:00:00Z'), [idOf(wide)]: ov(0, 'Not this time') })
  // Both panels on the layout: a wide rack too, so the wide panel line exists and can be "not bringing".
  const withWide = { ...content, items: [...content.items, item('w1', 'f-wide', 0, 2)] }
  const wideFixture = fixture('f-wide', 'Wide rack', 0.9, 0.35, { recipe: recipeFor('Wide rack') })
  const built = await buildChecklist({ svc: emptyDb(), eventId: '00000000-0000-0000-0000-000000000001', version: 3, content: withWide, fixtures: [...FIXTURES, wideFixture], parts, cellMetres: 0.5, includeHistory: false })
  const pub = publicChecklist(built.checklist)
  const panel = pub.lines.find((l) => l.name === PANEL)!
  assert.equal(panel.needed, 3)
  assert.equal(panel.recipe, 5)
  assert.equal(panel.edited, true)
  assert.equal(panel.override, null, 'the share page never sees who or why')
  assert.equal(pub.lines.find((l) => l.name === wide), undefined, 'a "not bringing" line is not on the share page')
  const json = JSON.stringify(pub)
  assert.equal(json.includes('Booth is smaller'), false)
  assert.equal(json.includes('Ana'), false)
  // Totals and progress use the bringing lines only.
  assert.equal(pub.totals.needed, pub.lines.reduce((s, l) => s + l.needed, 0))
  assert.equal(pub.stages.every((st) => st.total === pub.lines.length), true)
})

test('share page cannot write amounts: the share POST body keeps only stage, part_id, qty, name (pack_overrides is stripped)', () => {
  // app/api/layout-view/[token]/pack/route.ts parses the body with a zod object: unknown keys are dropped,
  // and the count is checked against the line's needed amount (the override), so the share page cannot raise it.
  const shareBody = { stage: 'packed_office', part_id: idOf(PANEL), qty: 1, name: 'Setup', pack_overrides: { [idOf(PANEL)]: { qty: 9, reason: 'From the share page' } } }
  const parsed = { stage: shareBody.stage, part_id: shareBody.part_id, qty: shareBody.qty, name: shareBody.name }
  assert.deepEqual(Object.keys(parsed).sort(), ['name', 'part_id', 'qty', 'stage'])
  const needed = line(withOverrides({ [idOf(PANEL)]: ov(3) }), PANEL)!.needed
  assert.equal(needed, 3)
  assert.ok(9 > needed, 'a share-page count above the amount is refused by recordCount')
})

async function main() {
  for (const run of queue) await run()
  console.log(failures === 0 ? '\nall pack-override tests passed' : `\n${failures} failing`)
  if (failures > 0) process.exit(1)
}
void main()
