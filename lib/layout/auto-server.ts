// Event Layout Builder — server side for Auto colours. Loads event history and sales, ranks the
// colours per type (lib/event-history/ranking.ts) and refreshes the Auto racks.
//   refreshAutoSaved  — the saved layout. Writes a new version only when a rack changed.
//   previewAuto       — unsaved edits from the browser. Returns the result; nothing is saved.
// Service role. The route checks access first. Office stock is never read here.
import { createServiceClient } from '@/lib/supabase/server'
import { todayMYT } from '@/lib/sales/last-sale'
import { loadTestStoreIds } from '@/lib/stores/test-accounts'
import { loadTestEventIds, withoutTestRows } from '@/lib/events/test-events'
import { rankTypeColours, MIN_COLOURS, SALES_TOPUP_DAYS, type HistoryEventColours, type TypeRankPick } from '@/lib/event-history/ranking'
import { loadColours, loadEvent, loadFixtures, loadLayoutRow, saveLayout, LayoutError } from './server'
import { loadHookPairs } from './parts-server'
import { materialiseHooks } from './rack-hooks'
import { applyAutoRacks, type AutoApplyResult, type AutoRackFill, type AutoResponse, type Rankings } from './auto-colours'
import { PRODUCT_TYPES, type FixtureDef, type LayoutContent, type LayoutProductType } from './types'

type Svc = Awaited<ReturnType<typeof createServiceClient>>

const EMPTY: AutoResponse = { changed: [], version: null, lines: [], racks: {}, reasons: {}, final: false }

/** Reads every row of a query in pages, so PostgREST's row cap never truncates a list. */
async function pageAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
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

function daysBefore(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

/** Pairs per colour for every history event, from the sheet/Shopify lines and from XCMS POS sales. */
async function loadHistory(svc: Svc, eventId: string): Promise<HistoryEventColours[]> {
  const rows = await pageAll<{ id: string; event_id: string | null; name: string; end_date: string; days: number; category: string; source: string }>((from, to) =>
    svc.from('event_history')
      .select('id, event_id, name, end_date, days, category, source')
      .order('id')
      .range(from, to))
  // The event being laid out is never its own history.
  const testIds = await loadTestEventIds(svc)
  const events = withoutTestRows(rows, testIds).filter((r) => r.event_id !== eventId)
  const ids = new Set(events.map((e) => e.id))

  const itemRows = await pageAll<{ history_id: string; product_id: string; qty: number }>((from, to) =>
    svc.from('event_history_items')
      .select('history_id, product_id, qty')
      .eq('is_pair', true)
      .not('product_id', 'is', null)
      .order('id')
      .range(from, to))
  const pairs = new Map<string, Map<string, number>>()
  const add = (historyId: string, pid: string, qty: number) => {
    const m = pairs.get(historyId) ?? new Map<string, number>()
    m.set(pid, (m.get(pid) ?? 0) + qty)
    pairs.set(historyId, m)
  }
  for (const r of itemRows) if (ids.has(r.history_id)) add(r.history_id, r.product_id, r.qty)

  // XCMS events: the POS lines of the event (voided sales excluded), not the snapshot counts.
  for (const e of events) {
    if (e.source !== 'xcms' || !e.event_id) continue
    const lines = await pageAll<{ qty: number; product_id: string }>((from, to) =>
      svc.from('pos_sale_items')
        .select('qty, product_id, pos_sales!inner(event_id, voided_at)')
        .eq('pos_sales.event_id', e.event_id as string)
        .is('pos_sales.voided_at', null)
        .eq('is_pair', true)
        .order('id')
        .range(from, to))
    for (const l of lines) add(e.id, l.product_id, l.qty)
  }

  return events.map((e) => ({
    key: e.id,
    category: e.category,
    endDate: e.end_date,
    days: Number(e.days),
    pairs: pairs.get(e.id) ?? new Map<string, number>(),
  }))
}

/** Consignment pairs per colour in the last 90 days, test stores left out. */
async function loadSalesPairs(svc: Svc, today: string): Promise<Map<string, number>> {
  const testIds = await loadTestStoreIds(svc)
  const rows = await pageAll<{ product_id: string; quantity: number; store_id: string }>((from, to) =>
    svc.from('sales')
      .select('id, product_id, quantity, store_id')
      .gte('sale_date', daysBefore(today, SALES_TOPUP_DAYS))
      .order('id')
      .range(from, to))
  const out = new Map<string, number>()
  for (const r of rows) {
    if (testIds.has(r.store_id)) continue
    out.set(r.product_id, (out.get(r.product_id) ?? 0) + Number(r.quantity))
  }
  return out
}

/**
 * Best colours per type for the event being laid out. The sales top-up is only read when a type
 * has fewer than MIN_COLOURS colours with event history.
 */
export async function loadRankings(
  svc: Svc,
  args: { eventId: string; eventCategory: string; colours: { id: string; sku: string; category: string }[]; today: string },
): Promise<Rankings> {
  const events = await loadHistory(svc, args.eventId)
  const colourIdsByType = new Map<LayoutProductType, string[]>()
  for (const t of PRODUCT_TYPES) {
    colourIdsByType.set(t, args.colours.filter((c) => c.category === t).sort((a, b) => a.sku.localeCompare(b.sku)).map((c) => c.id))
  }
  const rank = (salesPairs: Map<string, number>) => {
    const out: Rankings = new Map()
    for (const t of PRODUCT_TYPES) {
      out.set(t, rankTypeColours({
        colours: colourIdsByType.get(t) ?? [],
        events,
        eventCategory: args.eventCategory,
        today: args.today,
        salesPairs,
      }))
    }
    return out
  }
  const first = rank(new Map())
  const needsTopUp = PRODUCT_TYPES.some((t) => (first.get(t) ?? []).filter((p) => p.source === 'history').length < MIN_COLOURS)
  return needsTopUp ? rank(await loadSalesPairs(svc, args.today)) : first
}

async function context(svc: Svc, eventId: string) {
  const event = await loadEvent(svc, eventId)
  if (!event) throw new LayoutError(404, 'Event not found')
  const [fixtures, colours, hookPairs, cat, row] = await Promise.all([
    loadFixtures(svc),
    loadColours(svc),
    loadHookPairs(svc),
    svc.from('events').select('category').eq('id', eventId).maybeSingle(),
    loadLayoutRow(svc, eventId),
  ])
  const defs = new Map<string, FixtureDef>(fixtures.map((f) => [f.id, f]))
  const catById = new Map(colours.map((c) => [c.id, c.category ?? 'other']))
  const categoryOf = (pid: string) => catById.get(pid) ?? 'other'
  return {
    event,
    defs,
    colours,
    hookPairs,
    categoryOf,
    row,
    eventCategory: (cat.data?.category as string | undefined) ?? 'other',
    today: todayMYT(),
  }
}

function responseOf(result: AutoApplyResult, version: number | null): AutoResponse {
  // Every rack the refresh covered, changed or not: the browser marks them all as auto-filled, so the
  // save guard keeps them Auto even when the refill matched what the draft already held.
  const racks: Record<string, AutoRackFill> = {}
  for (const id of Object.keys(result.plans)) {
    const item = result.content.items.find((i) => i.id === id)
    if (item) racks[id] = { product_ids: item.product_ids, hooks: item.hooks ?? {}, boards: item.boards ?? {} }
  }
  const reasons: Record<string, Record<string, string>> = {}
  for (const [id, plan] of Object.entries(result.plans)) reasons[id] = plan.reasons
  return { changed: result.changed, version, lines: result.lines, racks, reasons, final: false }
}

/** Auto refresh of the saved layout. Saves a new version only if a rack changed. */
export async function refreshAutoSaved(svc: Svc, args: { eventId: string; userId: string; baseVersion: number }): Promise<AutoResponse> {
  const c = await context(svc, args.eventId)
  if (!c.row || c.row.version === 0) return { ...EMPTY, version: 0 }
  if (c.row.version !== args.baseVersion) {
    throw new LayoutError(409, 'Someone saved this layout since you opened it. Reload to see their changes.')
  }
  if (c.row.final_at) return { ...EMPTY, version: c.row.version, final: true }

  const content = materialiseHooks(c.row.content, c.defs, c.hookPairs, c.categoryOf).content
  const rankings = await loadRankings(svc, { eventId: args.eventId, eventCategory: c.eventCategory, colours: c.colours, today: c.today })
  const result = applyAutoRacks(content, { defs: c.defs, rankings, final: false, only: null })
  if (result.changed.length === 0) return { ...responseOf(result, c.row.version), changed: [], lines: [] }

  const saved = await saveLayout(svc, {
    eventId: args.eventId,
    baseVersion: c.row.version,
    content: result.content,
    userId: args.userId,
    reason: null,
    autoRackIds: new Set(result.changed),
    linesOverride: result.lines,
  })
  return responseOf(result, saved.version)
}

/** Auto result for unsaved edits in the browser. `only` limits it to some racks. Nothing is saved. */
export async function previewAuto(svc: Svc, args: { eventId: string; content: LayoutContent; only: Set<string> | null }): Promise<AutoResponse> {
  const c = await context(svc, args.eventId)
  if (c.row?.final_at) return { ...EMPTY, final: true }
  const content = materialiseHooks(args.content, c.defs, c.hookPairs, c.categoryOf).content
  const rankings = await loadRankings(svc, { eventId: args.eventId, eventCategory: c.eventCategory, colours: c.colours, today: c.today })
  return responseOf(applyAutoRacks(content, { defs: c.defs, rankings, final: false, only: args.only }), null)
}
