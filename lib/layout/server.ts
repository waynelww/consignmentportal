// Event Layout Builder — server side: loads, saves and the views the pages use.
// Uses the service-role client; every caller must check access first
// (requireEventsAccess for admin routes; the token for the public share route).

import { randomBytes } from 'node:crypto'
import { createServiceClient } from '@/lib/supabase/server'
import { buildOutputs, type LayoutOutputs, type OutputProduct, type PosHistory } from './outputs'
import { diffLayout } from './diff'
import { materialiseHooks, pegboardPanels, rackPanels, withoutStrayPanels } from './rack-hooks'
import { newDuplicateMessages } from './rack-colours'
import { colourName } from './rack-panel'
import { enforceManualSwitch } from './colour-mode'
import { checkLayoutGeometry, isLayoutColour } from './validate'
import { withoutStrayStacks } from './stacks'
import { eventDays, layoutStatus, finalReminder, changesSinceFinal, mytToday } from './status'
import { DEFAULT_LAYOUT_CONTENT, FIXTURE_STYLES, type Accessory, type FixtureDef, type FixtureStyle, type LayoutContent, type LayoutUnit } from './types'
import { cellSizeMetres } from './geometry'
import { loadParts, loadHookPairs, loadRecipes } from './parts-server'
import { buildChecklist, type ChecklistView } from './pack-server'
import { packStageKeys } from './pack'
import type { PublicLayoutView } from './view-types'
import { itemHooks, layoutHooks, pairsPerHook } from './hooks'
import type { PartDef } from './parts'
import type { PartsList } from './parts-list'
import { buildPartsList } from './parts-list'
import { stampOverrides } from './pack-overrides'
import { isEventSize, type EventSize } from './event-size'
import { loadPastEvents, loadSizeChanges, loadSizeSettings } from './event-size-server'
import { packPhotoCounts } from './pack-photos-server'

type Svc = Awaited<ReturnType<typeof createServiceClient>>

export interface EventRow {
  id: string
  name: string
  start_date: string
  end_date: string | null
  status: 'active' | 'closed'
  event_size: EventSize
}

export interface LayoutRow {
  event_id: string
  content: LayoutContent
  version: number
  share_token: string | null
  updated_at: string
  updated_by: string | null
  /** When the layout was marked final; NULL = Draft. */
  final_at: string | null
  final_by: string | null
}

export class LayoutError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

/** Reads every row of a query in pages, so PostgREST's row cap never truncates a list. */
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

export async function loadEvent(svc: Svc, eventId: string): Promise<EventRow | null> {
  const { data, error } = await svc.from('events').select('id, name, start_date, end_date, status, event_size').eq('id', eventId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const row = data as Omit<EventRow, 'event_size'> & { event_size: string | null }
  return { ...row, event_size: isEventSize(row.event_size) ? row.event_size : 'medium' }
}

export async function loadFixtures(svc: Svc): Promise<FixtureDef[]> {
  const [rows, recipes] = await Promise.all([
    fetchAll<Record<string, unknown>>((from, to) =>
      svc.from('layout_fixtures')
        .select('id, name, width, depth, unit, height, quantity_owned, display_capacity, color, photo_url, notes, active, accessories, style, top_image_url, no_stock')
        .order('name')
        .range(from, to)),
    loadRecipes(svc),
  ])
  return rows.map((r) => ({ ...toFixtureDef(r), recipe: recipes.get(String(r.id)) ?? [] }))
}

export function toFixtureDef(r: Record<string, unknown>): FixtureDef {
  return {
    id: String(r.id),
    name: String(r.name),
    width: Number(r.width),
    depth: Number(r.depth),
    unit: r.unit as LayoutUnit,
    height: r.height == null ? null : Number(r.height),
    quantity_owned: Number(r.quantity_owned ?? 0),
    display_capacity: Number(r.display_capacity ?? 0),
    color: (r.color as string | null) ?? null,
    photo_url: (r.photo_url as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    active: r.active !== false,
    accessories: (Array.isArray(r.accessories) ? r.accessories : []) as Accessory[],
    style: (FIXTURE_STYLES as readonly string[]).includes(String(r.style)) ? (r.style as FixtureStyle) : 'box',
    top_image_url: (r.top_image_url as string | null) ?? null,
    no_stock: r.no_stock === true,
  }
}

/** Colours a fixture can use (see isLayoutColour). Inactive products are left out. */
export async function loadColours(svc: Svc): Promise<OutputProduct[]> {
  const rows = await fetchAll<{ id: string; sku: string; name: string; category: string | null; image_url: string | null; is_active: boolean }>((from, to) =>
    svc.from('products')
      .select('id, sku, name, category, image_url, is_active')
      .eq('is_active', true)
      .order('sku')
      .range(from, to))
  return rows
    .filter((p) => isLayoutColour(p))
    .map((p) => ({ id: p.id, sku: p.sku, name: p.name, image_url: p.image_url, category: p.category as string }))
}

/**
 * Past events with POS sales, each with its size, days and pairs per colour
 * (closed, or ended before today MYT; voided sales excluded), from SQL.
 */
export async function loadPosHistory(svc: Svc, eventId: string): Promise<PosHistory> {
  return { events: await loadPastEvents(svc, eventId) }
}

export async function loadLayoutRow(svc: Svc, eventId: string): Promise<LayoutRow | null> {
  const { data, error } = await svc.from('event_layouts')
    .select('event_id, content, version, share_token, updated_at, updated_by, final_at, final_by')
    .eq('event_id', eventId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  return data as unknown as LayoutRow
}

async function nameMap(svc: Svc, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const { data, error } = await svc.from('profiles').select('id, full_name').in('id', unique)
  if (error) throw new Error(error.message)
  // An empty full_name is left out, so callers fall back to null.
  const rows = (data ?? []) as { id: string; full_name: string | null }[]
  return new Map(rows.filter((p) => p.full_name?.trim()).map((p) => [p.id, p.full_name!.trim()]))
}

export interface ChangeLine {
  /** Null for an event size change (it is not a layout version). */
  version_no: number | null
  description: string
  after_final: boolean
  reason: string | null
  changed_at: string
  changed_by_name: string | null
}

async function loadChanges(svc: Svc, eventId: string, limit: number): Promise<ChangeLine[]> {
  const { data, error } = await svc.from('event_layout_changes')
    .select('version_no, description, after_final, reason, changed_at, changed_by')
    .eq('event_id', eventId)
    .order('changed_at', { ascending: false })
    .order('version_no', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as { version_no: number; description: string; after_final: boolean; reason: string | null; changed_at: string; changed_by: string | null }[]
  const names = await nameMap(svc, rows.map((r) => r.changed_by ?? ''))
  return rows.map((r) => ({
    version_no: r.version_no,
    description: r.description,
    after_final: r.after_final,
    reason: r.reason,
    changed_at: r.changed_at,
    changed_by_name: r.changed_by ? names.get(r.changed_by) ?? null : null,
  }))
}

/** Layout change lines and event size changes together, newest first (the size lines have no version). */
async function loadAllChanges(svc: Svc, eventId: string, limit: number): Promise<ChangeLine[]> {
  const [layoutLines, sizeLines] = await Promise.all([loadChanges(svc, eventId, limit), loadSizeChanges(svc, eventId, limit)])
  return [...layoutLines, ...sizeLines]
    .sort((a, b) => Date.parse(b.changed_at) - Date.parse(a.changed_at))
    .slice(0, limit)
}

/** Everything the layout page shows for one event (admin view, token included). */
export async function buildAdminView(svc: Svc, event: EventRow) {
  const today = mytToday()
  const [fixtures, colours, history, sizeSettings, row, versions, changes, parts, hookPairs] = await Promise.all([
    loadFixtures(svc),
    loadColours(svc),
    loadPosHistory(svc, event.id),
    loadSizeSettings(svc),
    loadLayoutRow(svc, event.id),
    svc.from('event_layout_versions')
      .select('version_no, change_count, after_final, reason, created_at, created_by')
      .eq('event_id', event.id)
      .order('version_no', { ascending: false })
      .limit(200)
      .then(({ data, error }) => { if (error) throw new Error(error.message); return data ?? [] }),
    loadAllChanges(svc, event.id, 300),
    loadParts(svc),
    loadHookPairs(svc),
  ])
  const content = row && row.version > 0 ? row.content : DEFAULT_LAYOUT_CONTENT
  const days = eventDays(event.start_date, event.end_date)
  const outputs: LayoutOutputs = buildOutputs({
    content,
    fixtures,
    products: colours,
    history,
    eventDays: days,
    eventSize: event.event_size,
    sizeSettings,
    hookPairs,
  })
  const { checklist, partsList } = await buildChecklist({
    svc, eventId: event.id, version: row?.version ?? 0, content, fixtures, parts,
    cellMetres: cellSizeMetres(content.cell), includeHistory: true,
  })
  const editorNames = await nameMap(svc, [
    row?.updated_by ?? '',
    row?.final_by ?? '',
    ...versions.map((v: { created_by: string | null }) => v.created_by ?? ''),
  ])
  return {
    event: { id: event.id, name: event.name, start_date: event.start_date, end_date: event.end_date, status: event.status, event_size: event.event_size },
    today,
    status: layoutStatus(row?.final_at),
    final: row?.final_at ? { at: row.final_at, by_name: row.final_by ? editorNames.get(row.final_by) ?? null : null } : null,
    final_reminder: finalReminder(event.start_date, event.end_date, today, row?.final_at),
    layout: {
      version: row?.version ?? 0,
      content,
      updated_at: row?.updated_at ?? null,
      updated_by_name: row?.updated_by ? editorNames.get(row.updated_by) ?? null : null,
    },
    fixtures,
    colours,
    outputs,
    parts: parts.map((p) => ({ id: p.id, name: p.name, size_variant: p.size_variant, qty_owned: p.qty_owned, photo_url: p.photo_url, notes: p.notes, active: p.active })),
    parts_list: partsList,
    hook_pairs: hookPairs,
    checklist,
    photo_counts: await packPhotoCounts(svc, event.id),
    backup: {
      event_days: days,
      past_event_days: outputs.formula.past_event_days,
      event_size: event.event_size,
      size_multiplier: outputs.formula.size_multiplier,
      size_method: outputs.formula.size_method,
      multiplier: content.backup_multiplier,
      has_history: outputs.formula.has_history,
    },
    share: { token: row?.share_token ?? null },
    versions: versions.map((v: { version_no: number; change_count: number; after_final: boolean; reason: string | null; created_at: string; created_by: string | null }) => ({
      version_no: v.version_no,
      change_count: v.change_count,
      after_final: v.after_final,
      reason: v.reason,
      created_at: v.created_at,
      created_by_name: v.created_by ? editorNames.get(v.created_by) ?? null : null,
    })),
    changes,
    changes_after_final: changesSinceFinal(changes, row?.final_at),
  }
}

/** The checklist as the share page may see it: counts and progress, never who typed them or owned stock. */
export function publicChecklist(c: ChecklistView): PublicLayoutView['checklist'] {
  const strip = <T extends { by: string | null }>(x: T | null): Omit<T, 'by'> & { by: null } | null => (x ? { ...x, by: null } : null)
  return {
    ...c,
    stages: c.stages.map((s) => ({ ...s, started_by: null })),
    // Lines not being brought are not on the share page. The share page sees that an amount is edited, not who or why.
    lines: c.lines.filter((l) => !l.not_bringing).map((l) => ({
      part_id: l.part_id,
      name: l.name,
      size_variant: l.size_variant,
      kind: l.kind,
      needed: l.needed,
      recipe: l.recipe,
      edited: l.edited,
      not_bringing: false,
      override: null,
      counts: {
        packed_office: strip(l.counts.packed_office),
        set_up_booth: strip(l.counts.set_up_booth),
        packed_back: strip(l.counts.packed_back),
      },
      missing: l.missing,
      // Loss figures stay internal: the share page never sees outstanding or confirmed losses.
      outstanding: 0,
      confirmed: 0,
    })),
    losses: { confirmed: [], outstanding_lines: 0, outstanding_qty: 0 },
    history: [],
  }
}

export interface SaveInput {
  eventId: string
  baseVersion: number
  content: LayoutContent
  userId: string
  reason: string | null
  /** Restores keep their own wording in the log. */
  restoredFrom?: number
  /** Racks this save filled automatically (auto-server.ts). Any other change to an Auto rack makes it Manual. */
  autoRackIds?: Set<string>
  /** The auto refresh writes its own lines (one per rack) instead of the diff. */
  linesOverride?: string[]
}

export interface SaveResult {
  changed: boolean
  version: number
  lines: string[]
  after_final: boolean
}

/**
 * The one save path for a layout (edit, restore). Checks the geometry and
 * colours, writes the change lines, and refuses changes after Final without a
 * reason. The write itself is event_layout_save (one transaction).
 */
/** Display name for who changed a checklist amount (as the packing checklist shows names). */
async function memberName(svc: Svc, userId: string): Promise<string> {
  const { data } = await svc.from('profiles').select('full_name').eq('id', userId).maybeSingle()
  return (data as { full_name: string | null } | null)?.full_name?.trim() || 'A team member'
}

export async function saveLayout(svc: Svc, input: SaveInput): Promise<SaveResult> {
  const event = await loadEvent(svc, input.eventId)
  if (!event) throw new LayoutError(404, 'Event not found')

  const [fixtures, colours, row, hookPairs] = await Promise.all([
    loadFixtures(svc),
    loadColours(svc),
    loadLayoutRow(svc, input.eventId),
    loadHookPairs(svc),
  ])
  const fixtureById = new Map(fixtures.map((f) => [f.id, f]))
  const colourById = new Map(colours.map((c) => [c.id, c]))
  const categoryOf = (pid: string) => colourById.get(pid)?.category ?? 'other'
  // A hand change to an Auto rack makes it Manual here too, so the server never trusts the browser's mode alone.
  const prevMaterial = row && row.version > 0 ? materialiseHooks(row.content, fixtureById, hookPairs, categoryOf).content : null
  input = { ...input, content: enforceManualSwitch(prevMaterial, input.content, input.autoRackIds ?? new Set()) }

  const badColour = input.content.items
    .flatMap((i) => i.product_ids)
    .find((pid) => !colourById.has(pid))
  if (badColour) throw new LayoutError(400, 'A colour in this layout is not in the product list any more. Remove it and save again.')
  const unknownFixture = input.content.items.find((i) => !fixtureById.has(i.fixture_id))
  if (unknownFixture) throw new LayoutError(400, 'A fixture in this layout is no longer in the library.')
  // A stack count is only kept on a Stock box: any other fixture's value is dropped before the save.
  input = { ...input, content: withoutStrayStacks(input.content, fixtureById) }
  // Stock panels (3 or 4) are kept only on a pegboard recipe with 4 or more panels; any other value is dropped.
  input = { ...input, content: withoutStrayPanels(input.content, fixtureById) }

  const geometry = checkLayoutGeometry(input.content, fixtures, { fixtureName: (id) => fixtureById.get(id)?.name ?? 'A fixture' })
  if (geometry.length) throw new LayoutError(400, geometry[0])

  const parts = await loadParts(svc)
  const partById = new Map(parts.map((p) => [p.id, p]))
  if ((input.content.extras ?? []).some((x) => !partById.has(x.part_id))) {
    throw new LayoutError(400, 'A part in the extras is no longer in the parts library. Remove it and save again.')
  }

  // Checklist amounts: checked against the recipe amounts, and stamped with who and when. An unchanged
  // amount keeps its stamp, so a save that does not touch it adds nothing.
  const recipeOf = new Map(buildPartsList({ content: { ...input.content, pack_overrides: undefined }, fixtures, parts, cellMetres: cellSizeMetres(input.content.cell) })
    .lines.map((l) => [l.part_id, l.recipe]))
  const stamped = stampOverrides({
    prev: prevMaterial?.pack_overrides,
    next: input.content.pack_overrides,
    recipeOf: (id) => recipeOf.get(id),
    nameOf: (id) => partById.get(id)?.name ?? 'A part',
    by: await memberName(svc, input.userId),
    at: new Date().toISOString(),
  })
  if (!stamped.ok) throw new LayoutError(400, stamped.error)
  input = { ...input, content: { ...input.content, pack_overrides: stamped.overrides } }

  // Early check for a clear message; event_layout_save checks again under the row lock.
  const afterFinal = layoutStatus(row?.final_at) === 'final'
  const reason = input.reason?.trim() || null
  if (afterFinal && (!reason || reason.length < 3)) {
    throw new LayoutError(400, 'This layout is Final. Say briefly why it changed (at least 3 letters).')
  }

  // Both sides count pegboard racks in hooks, so an older layout converted on read is not a change.
  const prev = prevMaterial
  const next = materialiseHooks(input.content, fixtureById, hookPairs, categoryOf).content
  // A colour is on one rack only. An old duplicate loads and saves; a new one is refused.
  const clashes = newDuplicateMessages(prev, next, fixtureById, (pid) => colourName(colourById.get(pid)))
  if (clashes.length) throw new LayoutError(400, clashes[0])
  const layoutHookDefaults = layoutHooks(next)
  const lines = input.linesOverride ?? diffLayout(prev, next, {
    fixtureName: (id) => fixtureById.get(id)?.name ?? 'A fixture',
    rackPanels: (item) => { const d = fixtureById.get(item.fixture_id); return pegboardPanels(d) > 0 ? rackPanels(item, d) : undefined },
    colourLabel: (id) => colourById.get(id)?.sku ?? 'a colour',
    partName: (id) => partById.get(id)?.name ?? 'A removed part',
    pairsPerHook: (pid, item) => pairsPerHook(itemHooks(item, layoutHookDefaults).type, categoryOf(pid), hookPairs),
    partRecipe: (id) => recipeOf.get(id),
  })
  if (lines.length === 0) {
    return { changed: false, version: row?.version ?? 0, lines, after_final: afterFinal }
  }
  if (input.restoredFrom) lines.unshift(`Restored version ${input.restoredFrom}`)

  const { data, error } = await svc.rpc('event_layout_save', {
    p_event_id: input.eventId,
    p_base_version: input.baseVersion,
    p_content: input.content,
    p_user: input.userId,
    p_after_final: afterFinal,
    p_reason: reason,
    p_lines: lines,
  })
  if (error) {
    if (error.message.includes('layout_conflict')) {
      throw new LayoutError(409, 'Someone saved this layout since you opened it. Reload to see their changes, then make your edit again.')
    }
    if (error.message.includes('layout_reason_required')) {
      throw new LayoutError(409, 'This layout was just marked final. Reload, then save again with a reason (at least 3 letters).')
    }
    throw new LayoutError(500, `Could not save the layout: ${error.message}`)
  }
  return { changed: true, version: Number(data), lines, after_final: afterFinal }
}

/**
 * Mark the current version final, or unmark it (reason required). One
 * transaction in event_layout_set_final: row lock, base-version check, the
 * final_at/final_by change and one line in the change log.
 */
export async function setLayoutFinal(svc: Svc, input: { eventId: string; baseVersion: number; final: boolean; userId: string; reason: string | null }): Promise<{ final_at: string | null }> {
  const reason = input.reason?.trim() || null
  if (!input.final && (!reason || reason.length < 3)) {
    throw new LayoutError(400, 'Say briefly why the layout is no longer final (at least 3 letters).')
  }
  const { data, error } = await svc.rpc('event_layout_set_final', {
    p_event_id: input.eventId,
    p_base_version: input.baseVersion,
    p_final: input.final,
    p_user: input.userId,
    p_reason: reason,
  })
  if (error) {
    const m = error.message
    if (m.includes('layout_not_saved')) throw new LayoutError(400, 'Save the layout first, then mark it as final.')
    if (m.includes('layout_conflict')) throw new LayoutError(409, 'Someone saved this layout since you opened it. Reload and check it, then try again.')
    if (m.includes('layout_already_final')) throw new LayoutError(409, 'This layout is already final. Reload to see who marked it.')
    if (m.includes('layout_not_final')) throw new LayoutError(409, 'This layout is not final any more. Reload to see the latest.')
    if (m.includes('layout_reason_required')) throw new LayoutError(400, 'Say briefly why the layout is no longer final (at least 3 letters).')
    throw new LayoutError(500, `Could not change the final mark: ${m}`)
  }
  return { final_at: (data as string | null) ?? null }
}

export function newShareToken(): string {
  return randomBytes(24).toString('base64url')
}

/** A version's stored content (for viewing or restoring). */
export async function loadVersion(svc: Svc, eventId: string, versionNo: number) {
  const { data, error } = await svc.from('event_layout_versions')
    .select('version_no, content, change_count, after_final, reason, created_at, created_by')
    .eq('event_id', eventId)
    .eq('version_no', versionNo)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as { version_no: number; content: LayoutContent; change_count: number; after_final: boolean; reason: string | null; created_at: string; created_by: string | null } | null
}

/**
 * Public view-only page data, found by the unguessable token. Shows the
 * latest version, the two lists and the changes after Final. No names of
 * people and no internal ids beyond what the picture needs.
 */
export async function buildPublicView(svc: Svc, token: string): Promise<PublicLayoutView | null> {
  const { data, error } = await svc.from('event_layouts')
    .select('event_id, content, version, updated_at, final_at')
    .eq('share_token', token)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const layout = data as unknown as { event_id: string; content: LayoutContent; version: number; updated_at: string; final_at: string | null }
  const event = await loadEvent(svc, layout.event_id)
  if (!event) return null

  const [fixtures, colours, history, sizeSettings, changes, parts, hookPairs] = await Promise.all([
    loadFixtures(svc),
    loadColours(svc),
    loadPosHistory(svc, event.id),
    loadSizeSettings(svc),
    loadAllChanges(svc, event.id, 300),
    loadParts(svc),
    loadHookPairs(svc),
  ])
  const content = layout.version > 0 ? layout.content : DEFAULT_LAYOUT_CONTENT
  const outputs = buildOutputs({
    content, fixtures, products: colours, history, eventDays: eventDays(event.start_date, event.end_date),
    eventSize: event.event_size, sizeSettings, hookPairs,
  })
  // The share page sees the checklist without history, names of people who typed a count only as entered, and no owned quantities.
  const { checklist, partsList } = await buildChecklist({
    svc, eventId: event.id, version: layout.version, content, fixtures, parts,
    cellMetres: cellSizeMetres(content.cell), includeHistory: false,
  })
  const partNameById = new Map(parts.map((p) => [p.id, p.name]))
  return {
    event: { name: event.name, start_date: event.start_date, end_date: event.end_date, event_size: event.event_size },
    status: layoutStatus(layout.final_at),
    final_at: layout.final_at,
    version: layout.version,
    updated_at: layout.updated_at,
    content,
    fixtures: fixtures.filter((f) => f.active || content.items.some((i) => i.fixture_id === f.id)).map((f) => ({
      id: f.id, name: f.name, width: f.width, depth: f.depth, unit: f.unit, height: f.height, color: f.color, photo_url: f.photo_url, display_capacity: f.display_capacity,
      style: f.style ?? 'box',
      no_stock: f.no_stock === true,
      top_image_url: f.top_image_url ?? null,
      recipe: (f.recipe ?? []).map((l) => ({ part_id: l.part_id, part_name: partNameById.get(l.part_id) ?? 'Part', qty: l.qty, role: l.role, optional: l.optional === true })),
    })),
    parts: parts.map((p) => ({ id: p.id, name: p.name })),
    hooks: layoutHooks(content),
    hook_pairs: hookPairs,
    parts_list: {
      lines: partsList.lines.filter((l) => !l.not_bringing).map((l) => ({ part_id: l.part_id, name: l.name, size_variant: l.size_variant, needed: l.needed })),
      hook_notes: partsList.hook_notes.map((h) => ({ fixture: h.fixture, panels: h.panels, per_board: h.per_board, hook_type: h.hook_type, hooks: h.hooks, part: h.part, text: h.text })),
      stand_runs: partsList.stand_runs.map((s) => ({ text: s.text })),
    },
    checklist: publicChecklist(checklist),
    photo_counts: await packPhotoCounts(svc, event.id),
    colours: colours.map((c) => ({ id: c.id, sku: c.sku, name: c.name, image_url: c.image_url, category: c.category })),
    outputs,
    changes_after_final: changesSinceFinal(changes, layout.final_at).map((c) => ({
      version_no: c.version_no, description: c.description, reason: c.reason, changed_at: c.changed_at,
    })),
    stage_keys: packStageKeys(),
  }
}

/** The current parts list for an event (needed per part), with the layout it was worked out from. */
export async function loadCurrentPartsList(svc: Svc, eventId: string) {
  const [fixtures, parts, row] = await Promise.all([loadFixtures(svc), loadParts(svc), loadLayoutRow(svc, eventId)])
  const content = row && row.version > 0 ? row.content : DEFAULT_LAYOUT_CONTENT
  const partsList = buildPartsList({ content, fixtures, parts, cellMetres: cellSizeMetres(content.cell) })
  return { version: row?.version ?? 0, content, fixtures, parts, partsList }
}
