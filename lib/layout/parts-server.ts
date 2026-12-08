// Event Layout Builder — parts library, recipes and hook settings on the server.
// Service-role client only; every caller checks access first (requireEventsAccess).
// Owned quantities change only through layout_part_adjust (the SQL function).
import { createServiceClient } from '@/lib/supabase/server'
import { HOOK_PAIR_SETTING_KEYS, hookPairsFromSettings, type HookPairs } from './hooks'
import { partNameKey, STARTER_PARTS, type PartDef, type PartInput } from './parts'
import { resolveStarterLines, STARTER_RECIPES, starterRecipeFor, checkRecipe } from './recipes'
import { RECIPE_ROLES, type RecipeLine, type RecipeRole } from './types'

type Svc = Awaited<ReturnType<typeof createServiceClient>>

export class PartsError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

/** Maps a Postgres error from the SQL functions to a message for the admin. */
export function partsDbError(message: string): PartsError {
  if (message.includes('part_qty_negative')) {
    const m = message.match(/part_qty_negative: (.*)/)
    return new PartsError(409, `Cannot take that many away: ${m ? m[1] : 'not enough owned'}.`)
  }
  if (message.includes('part_reason_required')) return new PartsError(400, 'Say why (at least 3 letters).')
  if (message.includes('part_not_found')) return new PartsError(404, 'That part is not in the library any more.')
  if (message.includes('part_delta_zero')) return new PartsError(400, 'The change cannot be zero.')
  if (message.includes('losses_reason_required')) return new PartsError(400, 'Say why (at least 3 letters).')
  return new PartsError(500, `Could not save: ${message}`)
}

async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  const size = 1000
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1)
    if (error) throw new Error(error.message)
    const rows = data ?? []
    out.push(...rows)
    if (rows.length < size) break
  }
  return out
}

export function toPartDef(r: Record<string, unknown>): PartDef {
  return {
    id: String(r.id),
    name: String(r.name),
    size_variant: (r.size_variant as PartDef['size_variant']) ?? 'none',
    kind: r.kind === 'consumable' ? 'consumable' : 'equipment',
    qty_owned: Number(r.qty_owned ?? 0),
    photo_url: (r.photo_url as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    active: r.active !== false,
  }
}

export async function loadParts(svc: Svc): Promise<PartDef[]> {
  const rows = await fetchAll<Record<string, unknown>>((from, to) =>
    svc.from('layout_parts')
      .select('id, name, size_variant, kind, qty_owned, photo_url, notes, active')
      .order('name')
      .range(from, to))
  return rows.map(toPartDef)
}

/** Recipe lines of every fixture, keyed by fixture id. */
export async function loadRecipes(svc: Svc): Promise<Map<string, RecipeLine[]>> {
  const rows = await fetchAll<{ fixture_id: string; part_id: string; qty: number; role: RecipeRole; optional: boolean | null }>((from, to) =>
    svc.from('layout_fixture_parts')
      .select('fixture_id, part_id, qty, role, optional')
      .order('fixture_id')
      .range(from, to))
  const out = new Map<string, RecipeLine[]>()
  for (const r of rows) {
    const list = out.get(r.fixture_id) ?? []
    list.push({ part_id: r.part_id, qty: Number(r.qty), role: RECIPE_ROLES.includes(r.role) ? r.role : 'other', ...(r.optional ? { optional: true } : {}) })
    out.set(r.fixture_id, list)
  }
  return out
}

export async function loadHookPairs(svc: Svc): Promise<HookPairs> {
  const { data, error } = await svc.from('settings').select('key, value').in('key', Object.values(HOOK_PAIR_SETTING_KEYS))
  if (error) throw new Error(error.message)
  const rows: Record<string, unknown> = {}
  for (const r of (data ?? []) as { key: string; value: unknown }[]) rows[r.key] = r.value
  return hookPairsFromSettings(rows)
}

export async function saveHookPairs(svc: Svc, pairs: HookPairs): Promise<void> {
  const now = new Date().toISOString()
  const rows = (Object.keys(HOOK_PAIR_SETTING_KEYS) as (keyof HookPairs)[]).map((k) => ({
    key: HOOK_PAIR_SETTING_KEYS[k],
    value: String(pairs[k]),
    updated_at: now,
  }))
  const { error } = await svc.from('settings').upsert(rows, { onConflict: 'key' })
  if (error) throw new PartsError(500, `Could not save the hook pairs: ${error.message}`)
}

export async function profileName(svc: Svc, userId: string | null): Promise<string | null> {
  if (!userId) return null
  const { data } = await svc.from('profiles').select('full_name').eq('id', userId).maybeSingle()
  const n = (data as { full_name: string | null } | null)?.full_name?.trim()
  return n || null
}

export async function createPart(svc: Svc, input: PartInput, userId: string): Promise<PartDef> {
  const { data, error } = await svc.from('layout_parts')
    .insert({
      name: input.name,
      size_variant: input.size_variant,
      kind: input.kind,
      photo_url: input.photo_url ?? null,
      notes: input.notes || null,
      active: input.active,
      created_by: userId,
      updated_by: userId,
    })
    .select('id, name, size_variant, kind, qty_owned, photo_url, notes, active')
    .single()
  if (error) {
    if (error.message.includes('idx_layout_parts_name') || error.code === '23505') throw new PartsError(409, `"${input.name}" is already in the library.`)
    throw new PartsError(500, `Could not add the part: ${error.message}`)
  }
  return toPartDef(data as Record<string, unknown>)
}

export async function updatePart(svc: Svc, partId: string, input: PartInput, userId: string): Promise<void> {
  const { error } = await svc.from('layout_parts')
    .update({
      name: input.name,
      size_variant: input.size_variant,
      kind: input.kind,
      photo_url: input.photo_url ?? null,
      notes: input.notes || null,
      active: input.active,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', partId)
  if (error) {
    if (error.code === '23505' || error.message.includes('idx_layout_parts_name')) throw new PartsError(409, `"${input.name}" is already in the library.`)
    throw new PartsError(500, `Could not save the part: ${error.message}`)
  }
}

/** Adds or takes away owned quantity, with a reason. One transaction in layout_part_adjust. */
export async function adjustPart(svc: Svc, args: { partId: string; delta: number; reason: string; userId: string }): Promise<number> {
  const { data, error } = await svc.rpc('layout_part_adjust', {
    p_part_id: args.partId,
    p_delta: args.delta,
    p_reason: args.reason,
    p_user: args.userId,
    p_event_id: null,
    p_source: 'manual',
  })
  if (error) throw partsDbError(error.message)
  return Number(data)
}

export interface AdjustmentRow {
  id: string
  part_id: string
  part_name: string
  delta: number
  owned_before: number
  owned_after: number
  reason: string
  source: 'manual' | 'loss_confirm'
  event_id: string | null
  event_name: string | null
  adjusted_by_name: string | null
  adjusted_at: string
}

/** Most recent owned-quantity changes (who, when, +/−, reason). */
export async function loadAdjustments(svc: Svc, limit = 300): Promise<AdjustmentRow[]> {
  const { data, error } = await svc.from('layout_part_adjustments')
    .select('id, part_id, delta, owned_before, owned_after, reason, source, event_id, adjusted_by, adjusted_at')
    .order('adjusted_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as { id: string; part_id: string; delta: number; owned_before: number; owned_after: number; reason: string; source: 'manual' | 'loss_confirm'; event_id: string | null; adjusted_by: string | null; adjusted_at: string }[]
  const partIds = [...new Set(rows.map((r) => r.part_id))]
  const eventIds = [...new Set(rows.map((r) => r.event_id).filter((x): x is string => !!x))]
  const userIds = [...new Set(rows.map((r) => r.adjusted_by).filter((x): x is string => !!x))]
  const [parts, events, users] = await Promise.all([
    partIds.length ? svc.from('layout_parts').select('id, name').in('id', partIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    eventIds.length ? svc.from('events').select('id, name').in('id', eventIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    userIds.length ? svc.from('profiles').select('id, full_name').in('id', userIds) : Promise.resolve({ data: [] as { id: string; full_name: string | null }[] }),
  ])
  const partName = new Map(((parts.data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]))
  const eventName = new Map(((events.data ?? []) as { id: string; name: string }[]).map((e) => [e.id, e.name]))
  const userName = new Map(((users.data ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name?.trim() || null]))
  return rows.map((r) => ({
    id: r.id,
    part_id: r.part_id,
    part_name: partName.get(r.part_id) ?? 'Part no longer listed',
    delta: r.delta,
    owned_before: r.owned_before,
    owned_after: r.owned_after,
    reason: r.reason,
    source: r.source,
    event_id: r.event_id,
    event_name: r.event_id ? eventName.get(r.event_id) ?? null : null,
    adjusted_by_name: r.adjusted_by ? userName.get(r.adjusted_by) ?? null : null,
    adjusted_at: r.adjusted_at,
  }))
}

/** Adds the starter parts that are not in the library yet (0 owned). Returns what was added and skipped. */
export async function loadStarterParts(svc: Svc, userId: string): Promise<{ added: string[]; skipped: string[] }> {
  const existing = new Set((await loadParts(svc)).map((p) => partNameKey(p.name)))
  const added: string[] = []
  const skipped: string[] = []
  for (const s of STARTER_PARTS) {
    if (existing.has(partNameKey(s.name))) {
      skipped.push(s.name)
      continue
    }
    const { error } = await svc.from('layout_parts').insert({
      name: s.name, size_variant: s.size_variant, kind: s.kind, notes: s.notes ?? null, qty_owned: 0, active: true, created_by: userId, updated_by: userId,
    })
    if (error && error.code !== '23505') throw new PartsError(500, `Could not add ${s.name}: ${error.message}`)
    if (error) skipped.push(s.name)
    else added.push(s.name)
  }
  return { added, skipped }
}

export interface StarterRecipesResult {
  set: { fixture: string; lines: number }[]
  skipped: { fixture: string; reason: string }[]
}

/**
 * Sets the starter recipe on the four racks (matched by name) and marks them as
 * pegboard racks. A fixture that already has a recipe is skipped, not overwritten.
 */
export async function loadStarterRecipes(svc: Svc, userId: string): Promise<StarterRecipesResult> {
  const [parts, { data: fixtureRows, error }] = await Promise.all([
    loadParts(svc),
    svc.from('layout_fixtures').select('id, name').eq('active', true),
  ])
  if (error) throw new PartsError(500, error.message)
  const partIdByKey = new Map(parts.map((p) => [partNameKey(p.name), p.id]))
  const fixtures = (fixtureRows ?? []) as { id: string; name: string }[]
  const existing = await loadRecipes(svc)
  const result: StarterRecipesResult = { set: [], skipped: [] }
  for (const starter of STARTER_RECIPES) {
    const fixture = fixtures.find((f) => partNameKey(f.name) === partNameKey(starter.fixtureName))
    if (!fixture) {
      result.skipped.push({ fixture: starter.fixtureName, reason: 'No fixture with this name in the library' })
      continue
    }
    if (starter.style === 'counter') {
      // The Table: a counter that holds no sock stock. Its display capacity is always 0.
      const { error: styleError } = await svc.from('layout_fixtures')
        .update({ style: 'counter', display_capacity: 0, updated_by: userId, updated_at: new Date().toISOString() })
        .eq('id', fixture.id)
      if (styleError) throw new PartsError(500, `Could not set ${fixture.name} to counter: ${styleError.message}`)
    }
    if ((existing.get(fixture.id) ?? []).length > 0) {
      result.skipped.push({ fixture: fixture.name, reason: 'Already has a recipe (edit it on the fixture)' })
      continue
    }
    const resolved = resolveStarterLines(starterRecipeFor(starter.fixtureName)!, partIdByKey)
    if (resolved.missing.length) {
      result.skipped.push({ fixture: fixture.name, reason: `Missing parts: ${resolved.missing.join(', ')}. Load starter parts first.` })
      continue
    }
    const names = new Map(parts.map((p) => [p.id, p.name]))
    const problems = checkRecipe(resolved.lines, names)
    if (problems.length) {
      result.skipped.push({ fixture: fixture.name, reason: problems[0] })
      continue
    }
    await writeRecipe(svc, fixture.id, resolved.lines)
    if (starter.style === 'pegboard') {
      await svc.from('layout_fixtures').update({ style: 'pegboard', updated_by: userId, updated_at: new Date().toISOString() }).eq('id', fixture.id)
    }
    result.set.push({ fixture: fixture.name, lines: resolved.lines.length })
  }
  return result
}

async function writeRecipe(svc: Svc, fixtureId: string, lines: RecipeLine[]): Promise<void> {
  const { error: delError } = await svc.from('layout_fixture_parts').delete().eq('fixture_id', fixtureId)
  if (delError) throw new PartsError(500, `Could not clear the old recipe: ${delError.message}`)
  if (lines.length === 0) return
  const { error } = await svc.from('layout_fixture_parts').insert(lines.map((l) => ({ fixture_id: fixtureId, part_id: l.part_id, qty: l.qty, role: l.role, optional: l.optional === true })))
  if (error) throw new PartsError(500, `Could not save the recipe: ${error.message}`)
}

/** Replaces a fixture's recipe after checking it against the library. */
export async function setRecipe(svc: Svc, fixtureId: string, lines: RecipeLine[]): Promise<void> {
  const parts = await loadParts(svc)
  const names = new Map(parts.map((p) => [p.id, p.name]))
  const problems = checkRecipe(lines, names)
  if (problems.length) throw new PartsError(400, problems[0])
  await writeRecipe(svc, fixtureId, lines)
}

