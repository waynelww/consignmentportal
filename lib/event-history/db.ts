// Database side of event history. Server only. Pure rules live in the sibling files.
// Rules: snapshots match on event_id only. Test events are skipped by name. Sheet rows (event_id null) are never touched by snapshots.
import type { SupabaseClient } from '@supabase/supabase-js'
import { todayMYT } from '@/lib/sales/last-sale'
import { fetchNetSalesAtLocation } from '@/lib/shopify/event-sales'
import { buildSnapshot, type SnapshotItem } from './snapshot'
import { buildImportItems, isQueued, importSuccessPatch, importFailurePatch, resyncResetPatch } from './import'
import { normalizeCategory, type SockType } from './rules'

export const TEST_EVENT_NAMES = ['office', 'cm']

const SOCK_BY_CATEGORY: Record<string, SockType> = {
  ankle: 'ankle', half: 'half', crew: 'crew', no_show: 'no_show', kids: 'kids', design: 'designed',
}

// Generated columns in the database: never written.
const GENERATED = ['fixed_cost', 'profit', 'sales_per_day', 'pairs'] as const

type Svc = SupabaseClient

export type SnapshotOutcome =
  | { eventId: string; status: 'written'; sales: number; pairs: number }
  | { eventId: string; status: 'skipped'; reason: string }
  | { eventId: string; status: 'error'; error: string }

export async function snapshotEvent(svc: Svc, eventId: string): Promise<SnapshotOutcome> {
  const { data: ev, error: evErr } = await svc
    .from('events')
    .select('id, name, start_date, end_date, category')
    .eq('id', eventId)
    .maybeSingle()
  if (evErr) return { eventId, status: 'error', error: evErr.message }
  if (!ev) return { eventId, status: 'skipped', reason: 'event not found' }
  if (TEST_EVENT_NAMES.includes(ev.name.trim().toLowerCase())) return { eventId, status: 'skipped', reason: 'test event' }

  const { data: sales, error: sErr } = await svc
    .from('pos_sales')
    .select('total')
    .eq('event_id', eventId)
    .is('voided_at', null)
  if (sErr) return { eventId, status: 'error', error: sErr.message }

  const { data: lines, error: lErr } = await svc
    .from('pos_sale_items')
    .select('sku, qty, products(category), pos_sales!inner(event_id, voided_at)')
    .eq('pos_sales.event_id', eventId)
    .is('pos_sales.voided_at', null)
  if (lErr) return { eventId, status: 'error', error: lErr.message }

  const { data: target } = await svc
    .from('event_targets')
    .select('rental, delivery, other_fixed, pt_daily_rate, pt_days')
    .eq('event_id', eventId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const items: SnapshotItem[] = (lines ?? []).map((l) => {
    const cat = (l.products as unknown as { category: string } | null)?.category ?? ''
    return { sku: l.sku, qty: l.qty, netSales: 0, sockType: SOCK_BY_CATEGORY[cat] }
  })

  const row = buildSnapshot({
    eventId,
    name: ev.name,
    startDate: ev.start_date,
    endDate: ev.end_date ?? ev.start_date,
    category: normalizeCategory(ev.category),
    sales: (sales ?? []).reduce((s, x) => s + Number(x.total), 0),
    rental: Number(target?.rental ?? 0),
    ptDailyRate: Number(target?.pt_daily_rate ?? 0),
    ptDays: Number(target?.pt_days ?? 0),
    otherFixed: Number(target?.other_fixed ?? 0),
    delivery: Number(target?.delivery ?? 0),
    items,
  })
  const payload: Record<string, unknown> = { ...row }
  for (const g of GENERATED) delete payload[g]

  const { error: upErr } = await svc.from('event_history').upsert(payload, { onConflict: 'event_id' })
  if (upErr) return { eventId, status: 'error', error: upErr.message }
  return { eventId, status: 'written', sales: row.sales, pairs: row.pairs }
}

// Events to snapshot now: ended (MYT) or closed, and either never snapshotted or recent (last 7 days).
export async function snapshotDueEvents(svc: Svc, budgetMs: number) {
  const started = Date.now()
  const today = todayMYT()
  const weekAgo = shiftDate(today, -7)
  const { data: events, error } = await svc
    .from('events')
    .select('id, status, start_date, end_date')
  if (error) throw new Error(error.message)
  const { data: existing } = await svc.from('event_history').select('event_id').not('event_id', 'is', null)
  const have = new Set((existing ?? []).map((r) => r.event_id as string))

  const due = (events ?? []).filter((e) => {
    const end = e.end_date ?? e.start_date
    const ended = e.status === 'closed' || end < today
    if (!ended) return false
    return !have.has(e.id) || end >= weekAgo
  })

  const outcomes: SnapshotOutcome[] = []
  for (const e of due) {
    if (Date.now() - started > budgetMs) break
    outcomes.push(await snapshotEvent(svc, e.id))
  }
  return { due: due.length, done: outcomes.length, outcomes }
}

function shiftDate(ymd: string, days: number) {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export type ImportOutcome =
  | { id: string; status: 'synced'; sales: number; items: number; unmatched: number }
  | { id: string; status: 'partial'; reason: string }
  | { id: string; status: 'error'; error: string }

async function loadProducts(svc: Svc) {
  const out: { id: string; sku: string }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await svc.from('products').select('id, sku').range(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

// Read-only Shopify import for one history row. Writes only when the read finished.
type ImportRow = {
  id: string
  shopify_location_id: string
  shopify_from: string
  shopify_to: string
  shopify_sales: number | null
  shopify_import_attempts: number
}

async function recordFailure(svc: Svc, row: ImportRow, error: string) {
  await svc.from('event_history').update(importFailurePatch(row.shopify_import_attempts, error)).eq('id', row.id)
}

async function importOne(
  svc: Svc,
  row: ImportRow,
  products: { id: string; sku: string }[],
  budgetMs: number,
): Promise<ImportOutcome> {
  let fetched
  try {
    fetched = await fetchNetSalesAtLocation({
      locationId: row.shopify_location_id,
      startDate: row.shopify_from,
      endDate: row.shopify_to,
      budgetMs,
    })
  } catch (e) {
    await recordFailure(svc, row, (e as Error).message)
    return { id: row.id, status: 'error', error: (e as Error).message }
  }
  if (!fetched.complete) {
    await recordFailure(svc, row, 'Shopify read did not finish in the time budget')
    return { id: row.id, status: 'partial', reason: 'time budget reached; will retry' }
  }

  const built = buildImportItems(fetched.lines, products)
  const { error: delErr } = await svc.from('event_history_items').delete().eq('history_id', row.id)
  if (delErr) {
    await recordFailure(svc, row, delErr.message)
    return { id: row.id, status: 'error', error: delErr.message }
  }
  if (built.items.length > 0) {
    const { error: insErr } = await svc.from('event_history_items').insert(
      built.items.map((i) => ({
        history_id: row.id,
        sku: i.sku,
        product_id: i.product_id,
        qty: i.qty,
        net_sales: i.netSales,
        is_pair: i.is_pair,
      })),
    )
    if (insErr) {
      await recordFailure(svc, row, insErr.message)
      return { id: row.id, status: 'error', error: insErr.message }
    }
  }
  // Seeded shopify_sales is never overwritten (see importSuccessPatch).
  const { error: upErr } = await svc
    .from('event_history')
    .update(importSuccessPatch(row.shopify_sales, built.totalSales, new Date().toISOString()))
    .eq('id', row.id)
  if (upErr) {
    await recordFailure(svc, row, upErr.message)
    return { id: row.id, status: 'error', error: upErr.message }
  }
  return { id: row.id, status: 'synced', sales: built.totalSales, items: built.items.length, unmatched: built.unmatched.length }
}

// Daily: a few un-synced mapped rows per run, within a time budget.
export async function importShopifyRows(svc: Svc, budgetMs: number, maxRows = 3) {
  const started = Date.now()
  let { data: rows, error } = await svc
    .from('event_history')
    .select('id, shopify_location_id, shopify_from, shopify_to, shopify_sales, shopify_import_attempts')
    .not('shopify_location_id', 'is', null)
    .is('shopify_synced_at', null)
    .lt('shopify_import_attempts', 3)
    .order('start_date', { ascending: true })
    .limit(maxRows)
  if (error) throw new Error(error.message)
  const queued = (rows ?? []).filter(isQueued)
  if (queued.length === 0) return { pending: 0, outcomes: [] as ImportOutcome[] }
  rows = queued
  const products = await loadProducts(svc)
  const outcomes: ImportOutcome[] = []
  for (const r of rows) {
    const left = budgetMs - (Date.now() - started)
    if (left <= 0) break
    outcomes.push(await importOne(svc, r as never, products, left))
  }
  return { pending: rows.length, outcomes }
}

// Admin per-row re-sync: clears the synced mark and runs the import for that row now.
export async function resyncHistoryRow(svc: Svc, id: string, budgetMs = 25000): Promise<ImportOutcome> {
  const { data: row, error } = await svc
    .from('event_history')
    .select('id, shopify_location_id, shopify_from, shopify_to, shopify_sales, shopify_import_attempts')
    .eq('id', id)
    .maybeSingle()
  if (error) return { id, status: 'error', error: error.message }
  if (!row || !row.shopify_location_id || !row.shopify_from || !row.shopify_to) {
    return { id, status: 'error', error: 'This row has no Shopify mapping' }
  }
  await svc.from('event_history').update(resyncResetPatch()).eq('id', id)
  row.shopify_import_attempts = 0
  const products = await loadProducts(svc)
  return importOne(svc, row as never, products, budgetMs)
}
