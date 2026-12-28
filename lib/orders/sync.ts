// The order tracker run: read Shopify, read Flexship, then recompute every open order's stage,
// due time and cases. Used by the 30-minute cron job and the "Refresh now" button.
//
// READ-ONLY towards Shopify and Flexship. Writes only to the tracker tables (service role),
// the settings watermark, and team notifications. The routes run in sin1 (next to Flexship) with
// maxDuration 300 and pass budgetMs = maxDuration: Shopify gets up to ~20 s, Flexship reads stop
// 30 s before the function limit (FLEXSHIP_RESERVE), oldest-due orders first.
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { insertWithSequenceCode } from '@/lib/sequence-code'
import { FlexshipClient, isOutOfTime, type FlexshipReader } from '@/lib/flexship/client'
import { dbSessionStore } from '@/lib/flexship/session'
import { flexshipConcurrency, flexshipConfigured, redactSecrets, shopifyNumericId } from '@/lib/flexship/config'
import { errorLogVerdict, fmtSkus, type FlexshipOrderRow, type Scan } from '@/lib/flexship/parse'
import { notifyCaseInApp } from '@/lib/notify'
import { BACKFILL_DAYS, SHOPIFY_CURSOR_KEY, SHOPIFY_SKUS_PREFIX, decideShopifyOrder, fetchShopifyPage, fetchShopifySkus, shopifyConfigured, type FetchShipTo, type FetchShopifyPage, type FetchShopifySkus } from './shopify'
import { caseStuckAt, caseSummary, computeStage, courierFor, dueForStage, expectedCases, flexshipRank, marketplaceOrder, quietBackfill, regionForState, sentByHand } from './stages'
import { loadTargets } from './targets'
import { addHoursSkippingSundays, dispatchHoursBetween, fmtDayTime } from './time'
import { runFlexshipChase, type ChaseSummary, type SendWa } from './chase'
import { realGdexDeps, runGdexSync, type GdexDeps, type GdexSyncResult } from '@/lib/gdex/pickups'
import { COURIER_READ_MARKER, NO_FACTS, PLATFORM_READ_MARKER, loadOrderFacts } from './facts'
import { MARKET_BACKFILL_DAYS, MARKET_WINDOW_S, backfillingChannels, defaultShopeeReader, defaultTikTokReader, fmtMarketSkus, marketCursorKey, marketOrderName, marketSkusPrefix, parseCheckpoint, platformScans, statusScans, type MarketChannel, type MarketCheckpoint, type MarketOrder, type MarketReader } from './marketplace'

export { COURIER_READ_MARKER }
import { CASE_TYPE_LABELS, INSTANT_ALERT_TYPES, OPEN_CASE_STATUSES, STAGE_LABELS, TRACKER_CASE_TYPES } from './types'
import type { CaseRow, EventKind, EventSource, OrderRow, Targets, TrackerCaseType } from './types'

export type RunKind = 'sync' | 'refresh'

export interface SyncDeps {
  db?: SupabaseClient
  now?: () => Date
  /** null = Shopify not read this run. Default: the live reader when Shopify env vars are set. */
  fetchShopifyPage?: FetchShopifyPage | null
  /** null = Flexship not connected. Default: FlexshipClient when FLEXSHIP_* env vars are set. */
  flexship?: (() => FlexshipReader) | null
  /** Total time budget in ms: the route's maxDuration (default 50 s). Flexship stops reading new
   * orders flexshipReserveMs(budget) before it (30 s at 300 s). */
  budgetMs?: number
  /** Orders read side by side (default FLEXSHIP_CONCURRENCY, 3). The client spaces request starts. */
  flexshipConcurrency?: number
  /** Shopify SKUs by order id, for refused orders tracked before SKUs were kept. null = skip. */
  fetchShopifySkus?: FetchShopifySkus | null
  /** The WhatsApp send for the Flexship chase (tests). Default: the Cloud API when configured. */
  sendWa?: SendWa | null
  /** Ship-to for chased orders not in Flexship (read-only). null = skip. Default: Shopify when configured. */
  fetchShipTo?: FetchShipTo | null
  /** TikTok / Shopee readers (read-only). null = not read this run. Default: the live reader when connected. */
  tiktok?: MarketReader | null
  shopee?: MarketReader | null
  /** GDEX return pickups status refresh (open pickups, max 20 per run). null = skip. Default: the
   * real client when GDEX_ENV / GDEX_API_TOKEN / GDEX_SUBSCRIPTION_KEY are set (else it skips itself). */
  gdex?: GdexDeps | null
}

/** One marketplace channel's read this run. */
export interface MarketSummary {
  read: boolean; pages: number; tracked: number; ended: number; skipped: Record<string, number>
  /** Platform tracking pages read (picked up / in transit / delivered). */
  trackingReads: number
  /** Open orders whose current platform status was re-read. */
  statusReads?: number
  /** Platform tracking reads that failed (the others were still read). */
  trackingFailed?: number
  /** Still backfilling the first 30 days. */
  backfill?: boolean
  /** The channel's slice of the run ran out: a clean stop, the next run continues. */
  outOfTime?: boolean
  error?: string
}

export interface SyncSummary {
  skipped?: 'already_running'
  runId: string | null
  /** The Vercel region the function ran in (VERCEL_REGION; null locally). */
  region: string | null
  shopify: { read: boolean; pages: number; tracked: number; skipped: Record<string, number>; ended: number; error?: string }
  tiktok?: MarketSummary
  shopee?: MarketSummary
  flexship: {
    connected: boolean; ok: boolean; ordersRead: number; requests: number; refused: number; error?: string
    /** The run's time ran out: Flexship reads stopped cleanly (not an error); `due` orders were waiting. */
    outOfTime?: boolean; due?: number; retries?: number
    /** Orders whose J&T tracking page could not be read this run (the run read on). */
    trackingFailed?: number
    /** How long sign-in took (ms); requests that timed out; the slowest request (page name, ms). */
    signInMs?: number; timeouts?: number; slowest?: { route: string; ms: number }
    /** Per-order error-log lookups (orders not in Flexship); POS rows ignored; pages with no readable table. */
    errorLogReads?: number; posIgnored?: number; errorLogNoTable?: number
    /** Wall time of the whole Flexship pass (sign-in, reads, saving the session), ms. */
    totalMs?: number
    /** The saved session was reused (no sign-in at the start); fresh sign-ins this run. */
    sessionReused?: boolean; signIns?: number
  }
  recompute: { orders: number; stageChanges: number; casesOpened: number; casesAutoResolved: number; alerts: number; casesHeld?: boolean; error?: string
    /** TikTok / Shopee orders that would have opened a case but their channel is still backfilling. */
    quietBackfill?: number }
  /** Flexship stopped pulling Shopify orders (one shop-wide case). */
  link?: { down: boolean; missing: number; lastImportAt: string | null; caseOpened?: boolean; alerted?: boolean; recovered?: boolean; refusedNotLink?: boolean }
  /** The Flexship chase (sync runs only). */
  chase?: ChaseSummary
  gdex?: GdexSyncResult | { error: string }
}


const FINISHED: string[] = ['done', 'cancelled']
/** Not read from Flexship any more: delivered (J&T says so) or finished. */
const NO_FLEXSHIP_READ: string[] = ['done', 'cancelled', 'delivered', 'check_in_due']

type Db = SupabaseClient

async function insertEvents(db: Db, rows: { order_tracking_id: string; at: string; source: EventSource; kind: EventKind; place?: string | null; raw_label?: string | null }[]) {
  if (!rows.length) return 0
  const { error, count } = await db
    .from('order_tracking_events')
    .upsert(rows.map((r) => ({ place: null, raw_label: null, ...r })), { onConflict: 'order_tracking_id,source,kind,at', ignoreDuplicates: true, count: 'exact' })
  if (error) throw new Error(`events: ${error.message}`)
  return count ?? 0
}

// ── 1. Shopify ──────────────────────────────────────────────────────────────────────────────

async function shopifyPass(db: Db, fetchPage: FetchShopifyPage, now: Date, deadline: number, s: SyncSummary['shopify']) {
  const { data: cur } = await db.from('settings').select('value').eq('key', SHOPIFY_CURSOR_KEY).maybeSingle()
  const stored = (cur as { value?: string } | null)?.value
  const since = stored && !Number.isNaN(Date.parse(stored)) ? stored : new Date(now.getTime() - BACKFILL_DAYS * 86400_000).toISOString()
  let after: string | null = null
  let maxUpdated = since
  for (let page = 0; page < 40 && Date.now() < deadline; page++) {
    const data = await fetchPage(since, after)
    s.pages++
    const nodes = data.orders.edges.map((e) => e.node)
    const ids = nodes.map((n) => n.id)
    const { data: existing } = ids.length
      ? await db.from('order_tracking').select('id, shopify_order_id, shopify_cancelled').in('shopify_order_id', ids)
      : { data: [] }
    const known = new Map(((existing ?? []) as { id: string; shopify_order_id: string; shopify_cancelled: boolean }[]).map((r) => [r.shopify_order_id, r]))

    for (const node of nodes) {
      if (node.updatedAt > maxUpdated) maxUpdated = node.updatedAt
      const k = known.get(node.id)
      const d = decideShopifyOrder(node, !!k)
      if (d.action === 'skip') {
        s.skipped[d.reason] = (s.skipped[d.reason] ?? 0) + 1
        continue
      }
      if (d.action === 'end') {
        if (!k!.shopify_cancelled) {
          await db.from('order_tracking').update({ shopify_cancelled: true, updated_at: now.toISOString() }).eq('id', k!.id)
          await insertEvents(db, [{ order_tracking_id: k!.id, at: d.at, source: 'shopify', kind: 'cancelled' }])
          s.ended++
        }
        continue
      }
      const { courier_hint: _courierHint, ...row } = d.row
      void _courierHint
      const { data: up, error } = await db
        .from('order_tracking')
        .upsert({ ...row, updated_at: now.toISOString() }, { onConflict: 'shopify_order_id' })
        .select('id')
        .single()
      if (error || !up) throw new Error(`order upsert: ${error?.message ?? 'no row'}`)
      const upId = (up as { id: string }).id
      await insertEvents(db, d.events.map((e) => ({ order_tracking_id: upId, at: e.at, source: 'shopify' as const, kind: e.kind, raw_label: e.raw_label ?? null })))
      // Orders tracked before the SKUs were kept: fill them in on the 'placed' event.
      const skuLabel = d.events.find((e) => e.kind === 'placed')?.raw_label
      if (skuLabel) {
        await db.from('order_tracking_events').update({ raw_label: skuLabel })
          .eq('order_tracking_id', upId).eq('source', 'shopify').eq('kind', 'placed').is('raw_label', null)
      }
      s.tracked++
    }

    // Watermark after every page, so a killed run resumes where it stopped.
    await db.from('settings').upsert(
      { key: SHOPIFY_CURSOR_KEY, value: maxUpdated, description: 'Order tracker: Shopify orders read up to this updated_at', updated_at: now.toISOString() },
      { onConflict: 'key' },
    )
    if (!data.orders.pageInfo.hasNextPage) break
    after = data.orders.pageInfo.endCursor
  }
}

// ── 1b. TikTok Shop / Shopee ────────────────────────────────────────────────────────────────

/** Open stages whose platform status (and tracking) the run re-reads. */
const MARKET_TRACK_STAGES = ['placed_paid', 'refused', 'in_flexship', 'label', 'picked_up', 'in_transit', 'out_for_delivery']
/** Most open orders whose platform status one run re-reads (stalest first; 50 per call). */
const MARKET_STATUS_MAX = 200
/** Most platform tracking pages one run reads per channel. */
const MARKET_TRACK_MAX = 40
/** Share of a channel's slice for open orders before reading more order pages (backfill or new). */
const MARKET_OPEN_SHARE = 0.6

/** Insert/update one platform order; cancel; platform tracking number. */
async function saveMarketOrder(db: Db, o: MarketOrder, known: OrderRow | undefined, now: Date, s: MarketSummary): Promise<OrderRow | null> {
  const nowIso = now.toISOString()
  if (o.cancelled) {
    if (known && !known.shopify_cancelled) {
      await db.from('order_tracking').update({ shopify_cancelled: true, updated_at: nowIso }).eq('id', known.id)
      await insertEvents(db, [{ order_tracking_id: known.id, at: new Date(o.updatedAt * 1000 || now.getTime()).toISOString(), source: o.channel, kind: 'cancelled' }])
      s.ended++
    } else if (!known) s.skipped.cancelled = (s.skipped.cancelled ?? 0) + 1
    return null
  }
  if (!o.paid && !known) {
    s.skipped.unpaid = (s.skipped.unpaid ?? 0) + 1
    return null
  }
  const row = {
    channel: o.channel,
    marketplace_order_id: o.id,
    order_name: marketOrderName(o.channel, o.id),
    placed_at: o.placedAt,
    paid_at: o.paidAt ?? o.placedAt,
    // As the platform shows it (often masked). No phone, email or address is kept.
    customer_name: o.buyerName,
    ship_state: o.state,
    region: regionForState(o.state) === 'east' ? 'east' : o.state ? 'peninsula' : null,
    ship_by_at: o.shipByAt,
    is_test: false,
    updated_at: nowIso,
  }
  const { data: up, error } = await db.from('order_tracking')
    .upsert(row, { onConflict: 'channel,marketplace_order_id' }).select('*').single()
  if (error || !up) throw new Error(`${o.channel} order upsert: ${error?.message ?? 'no row'}`)
  const saved = up as OrderRow
  const skus = fmtMarketSkus(o.items)
  const placedLabel = skus ? marketSkusPrefix(o.channel) + skus : null
  await insertEvents(db, [
    { order_tracking_id: saved.id, at: o.placedAt, source: o.channel, kind: 'placed', raw_label: placedLabel },
    { order_tracking_id: saved.id, at: o.paidAt ?? o.placedAt, source: o.channel, kind: 'paid' },
  ])
  if (placedLabel) {
    await db.from('order_tracking_events').update({ raw_label: placedLabel })
      .eq('order_tracking_id', saved.id).eq('source', o.channel).eq('kind', 'placed').is('raw_label', null)
  }
  // The platform's own tracking number = a label was made (Flexship arranges the platform shipment).
  if (o.trackingNo && !saved.tracking_no) {
    const patch: Partial<OrderRow> = {
      tracking_no: o.trackingNo.replace(/\s+/g, ''),
      label_at: saved.label_at ?? nowIso,
      courier: courierFor(o.trackingNo) === 'GDEX' ? 'GDEX' : o.courier || saved.courier || 'J&T Express',
    }
    await db.from('order_tracking').update(patch).eq('id', saved.id)
    await insertEvents(db, [{ order_tracking_id: saved.id, at: patch.label_at!, source: o.channel, kind: 'label', raw_label: `${o.channel === 'tiktok' ? 'TikTok' : 'Shopee'} tracking ${patch.tracking_no}` }])
    Object.assign(saved, patch)
  }
  await applyPlatformStatus(db, saved, o, now)
  s.tracked++
  return saved
}

/** The platform's order status → picked up / delivered, with no tracking read (see statusScans). */
async function applyPlatformStatus(db: Db, row: OrderRow, o: MarketOrder, now: Date): Promise<boolean> {
  const scans = statusScans(o, row)
  if (!scans.length) return false
  const sc = applyScans(row, scans)
  await db.from('order_tracking').update({ ...sc.patch, updated_at: now.toISOString() }).eq('id', row.id)
  await insertEvents(db, sc.events.map((e) => ({ order_tracking_id: row.id, at: e.at, source: o.channel, kind: e.kind, place: e.place, raw_label: e.raw_label })))
  Object.assign(row, sc.patch)
  return true
}

/** Remember that the platform was read for this order (once; see PLATFORM_READ_MARKER). */
async function markPlatformRead(db: Db, row: OrderRow, c: MarketChannel, now: Date) {
  const { data: seen } = await db.from('order_tracking_events').select('id').eq('order_tracking_id', row.id)
    .eq('source', c).eq('kind', 'label').eq('raw_label', PLATFORM_READ_MARKER).limit(1)
  if (!seen?.length) await insertEvents(db, [{ order_tracking_id: row.id, at: now.toISOString(), source: c, kind: 'label', raw_label: PLATFORM_READ_MARKER }])
}

/** The platform's tracking → picked up / in transit / out for delivery / delivered. */
async function applyPlatformTracking(db: Db, reader: MarketReader, row: OrderRow, o: MarketOrder, now: Date, s: MarketSummary) {
  const events = await reader.tracking(o.id)
  s.trackingReads++
  const scans = platformScans(o, events)
  const sc = applyScans(row, scans)
  await db.from('order_tracking').update({ ...sc.patch, updated_at: now.toISOString() }).eq('id', row.id)
  await insertEvents(db, sc.events.map((e) => ({ order_tracking_id: row.id, at: e.at, source: o.channel, kind: e.kind, place: e.place, raw_label: e.raw_label })))
  Object.assign(row, sc.patch)
  // Read: the courier cases may now open for it (they wait for a first platform read).
  await markPlatformRead(db, row, o.channel, now)
}

/**
 * One marketplace channel, in this order (the open orders come first, so a long backfill never
 * leaves them unread: 28 Dec 2026 the backfill took the whole slice, 0 tracking reads):
 *   1. open orders: current status (50 per call) → stage; platform tracking for those with a
 *      tracking number (at most MARKET_TRACK_MAX), until MARKET_OPEN_SHARE of the slice;
 *   2. new/updated paid orders (backfill once, then by update time), status → stage;
 *   3. open orders not read yet this run (e.g. just found), until the deadline.
 * Stops cleanly at `deadline` (summary.outOfTime); the checkpoint is saved after every page, so
 * the next run continues where this one stopped.
 */
async function marketplacePass(db: Db, reader: MarketReader, now: Date, deadline: number, s: MarketSummary) {
  const c: MarketChannel = reader.channel
  const key = marketCursorKey(c)
  const nowS = Math.floor(now.getTime() / 1000)
  const { data: cpRow } = await db.from('hr_secrets').select('value').eq('key', key).maybeSingle()
  let cp: MarketCheckpoint = parseCheckpoint((cpRow as { value?: string } | null)?.value)
    ?? { phase: 'backfill', from: nowS - MARKET_BACKFILL_DAYS * 86400, end: nowS, cursor: null }
  const save = async () => {
    await db.from('hr_secrets').upsert({ key, value: JSON.stringify(cp), updated_at: now.toISOString() }, { onConflict: 'key' })
  }
  s.statusReads ??= 0
  const readThisRun = new Set<string>()
  let trackFails = 0

  /** Open orders' status (and tracking). Returns false when it stopped at `until` with work left. */
  const readOpen = async (until: number): Promise<boolean> => {
    const { data: open } = await db.from('order_tracking').select('*').eq('channel', c).eq('shopify_cancelled', false)
      .in('stage', MARKET_TRACK_STAGES).order('updated_at', { ascending: true }).limit(MARKET_STATUS_MAX)
    const rows = ((open ?? []) as OrderRow[]).filter((r) => r.marketplace_order_id && !readThisRun.has(r.marketplace_order_id))
    if (!rows.length) return true
    if (Date.now() > until) return false
    const ids = rows.map((r) => r.marketplace_order_id!)
    const haveTracking = new Set(rows.filter((r) => r.tracking_no).map((r) => r.marketplace_order_id!))
    const current = new Map((await reader.get(ids, { haveTracking })).map((o) => [o.id, o]))
    s.statusReads! += current.size
    for (const id of ids) readThisRun.add(id)
    // The status we just read is always applied (database writes only): on 28 Dec 2026 the Shopee
    // read itself outlasted `until`, so every run counted 93 status reads and applied none.
    // `until` only limits the platform tracking pages (one call each).
    let timeUp = false
    for (const row of rows) {
      if (!timeUp && Date.now() > until) timeUp = true
      const o = current.get(row.marketplace_order_id!)
      if (!o) continue
      if (o.cancelled) { await saveMarketOrder(db, o, row, now, s); continue }
      const fresh = o.trackingNo && !row.tracking_no ? (await saveMarketOrder(db, o, row, now, s)) ?? row : row
      if (fresh === row) await applyPlatformStatus(db, fresh, o, now)
      if (fresh.delivered_at) continue
      if (!fresh.tracking_no && !o.trackingNo) {
        // No tracking number yet: the status read is the platform read (still to ship).
        await markPlatformRead(db, fresh, c, now)
        await db.from('order_tracking').update({ updated_at: now.toISOString() }).eq('id', fresh.id)
        continue
      }
      if (timeUp || s.trackingReads >= MARKET_TRACK_MAX || trackFails >= 3) {
        await db.from('order_tracking').update({ updated_at: now.toISOString() }).eq('id', fresh.id)
        continue
      }
      try {
        await applyPlatformTracking(db, reader, fresh, o, now, s)
      } catch (e) {
        // One bad tracking page never stops the others (three in a row: the rest wait a run).
        trackFails++
        s.trackingFailed = (s.trackingFailed ?? 0) + 1
        console.error(`[order-tracker] ${c} tracking ${row.order_name} failed:`, redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 200))
      }
    }
    return !timeUp
  }

  try {
    // 1. Open orders first (their own share of the slice).
    const started = Date.now()
    await readOpen(started + (deadline - started) * MARKET_OPEN_SHARE)

    // 2. Orders.
    for (let page = 0; page < 60; page++) {
      if (Date.now() > deadline) { s.outOfTime = true; break }
      const field = cp.phase === 'backfill' ? 'create' : 'update'
      const limit = cp.phase === 'backfill' ? (cp.end ?? nowS) : nowS
      if (cp.from >= limit) {
        if (cp.phase === 'backfill') { cp = { phase: 'update', from: cp.end ?? nowS, cursor: null }; await save(); continue }
        break
      }
      const to = Math.min(cp.from + MARKET_WINDOW_S, limit)
      const res = await reader.list(field, cp.from, to, cp.cursor)
      s.pages++
      const ids = res.orders.map((o) => o.id)
      const { data: existing } = ids.length
        ? await db.from('order_tracking').select('*').eq('channel', c).in('marketplace_order_id', ids)
        : { data: [] }
      const known = new Map(((existing ?? []) as OrderRow[]).map((r) => [r.marketplace_order_id!, r]))
      for (const o of res.orders) await saveMarketOrder(db, o, known.get(o.id), now, s)
      if (res.next) cp = { ...cp, cursor: res.next }
      else cp = { ...cp, from: to, cursor: null }
      await save()
    }

    // 3. Open orders not read yet this run (just found, or left from step 1).
    if (!s.outOfTime && !(await readOpen(deadline))) s.outOfTime = true
  } finally {
    s.backfill = cp.phase === 'backfill'
  }
}

// ── 2. Flexship ─────────────────────────────────────────────────────────────────────────────

/** Fields to write from one Flexship order-list row, and the timeline events it adds. */
export function applyFlexshipRow(o: OrderRow, row: FlexshipOrderRow | null, now: Date): { patch: Partial<OrderRow>; events: { kind: EventKind; at: string; raw_label?: string | null }[]; labels: Partial<Record<'imported' | 'insufficient_stock', string>>; error?: string } {
  const nowIso = now.toISOString()
  const patch: Partial<OrderRow> = { flexship_read_at: nowIso }
  const events: { kind: EventKind; at: string; raw_label?: string | null }[] = []
  // Kept on the events (no new columns): the Delivery Order ID on 'imported', the Seller SKU
  // lines on 'insufficient_stock'. Also filled in on older events that have none yet.
  const labels: Partial<Record<'imported' | 'insufficient_stock', string>> = {}
  if (row?.deliveryOrderId) labels.imported = `Delivery Order ${row.deliveryOrderId}`
  if (row?.skus?.length) labels.insufficient_stock = fmtSkus(row.skus)
  if (!row) return { patch, events, labels } // not in Flexship (yet): read, nothing to change
  if (!row.status) {
    // A status text we do not know: do not guess, keep the last good status.
    return { patch: {}, events, labels: {}, error: `order list: unknown status "${row.statusText.slice(0, 40)}"` }
  }
  if (!o.flexship_status) events.push({ kind: 'imported', at: row.dateAdded && row.dateAdded < nowIso ? row.dateAdded : nowIso, raw_label: labels.imported ?? null })
  patch.flexship_status = row.status
  if (row.status === 'Insufficient Stock' && sentByHand({ ...o, flexship_status: row.status })) {
    // Sent by hand (Office) with the Shopify tracking number: not a stock problem.
    if (o.flexship_stock_issue) patch.flexship_stock_issue = false
  } else if (row.status === 'Insufficient Stock') {
    if (!o.flexship_stock_issue) events.push({ kind: 'insufficient_stock', at: nowIso, raw_label: labels.insufficient_stock ?? null })
    patch.flexship_stock_issue = true
  } else if (o.flexship_stock_issue && flexshipRank(row.status) > 0) {
    patch.flexship_stock_issue = false
  }
  if (row.trackingNo && !o.tracking_no) {
    patch.tracking_no = row.trackingNo
    const at = row.stockOutDate && row.stockOutDate < nowIso ? row.stockOutDate : nowIso
    patch.label_at = o.label_at ?? at
    patch.courier = courierFor(row.trackingNo) === 'GDEX' ? 'GDEX' : row.courier || o.courier || 'J&T Express'
    events.push({ kind: 'label', at: patch.label_at })
  }
  if (row.deliveredDate && !o.delivered_at) {
    // Flexship's delivered date lags J&T; used only when J&T has not said "delivered".
    patch.delivered_at = row.deliveredDate
    events.push({ kind: 'delivered', at: row.deliveredDate })
  }
  // Only events written before this read need filling in (new ones carry their label).
  const older: typeof labels = {}
  if (o.flexship_status && labels.imported) older.imported = labels.imported
  if (o.flexship_stock_issue && labels.insufficient_stock) older.insufficient_stock = labels.insufficient_stock
  return { patch, events, labels: older }
}

/** Fill in the Delivery Order ID / SKU lines on this order's Flexship events that have none. */
async function labelFlexshipEvents(db: Db, orderId: string, labels: Partial<Record<'imported' | 'insufficient_stock', string>>) {
  for (const [kind, raw_label] of Object.entries(labels)) {
    if (!raw_label) continue
    await db.from('order_tracking_events').update({ raw_label })
      .eq('order_tracking_id', orderId).eq('source', 'flexship').eq('kind', kind).is('raw_label', null)
  }
}

/** Fields to write from a parcel's J&T scans. */
export function applyScans(o: OrderRow, scans: Scan[]): { patch: Partial<OrderRow>; events: { kind: EventKind; at: string; place: string | null; raw_label: string }[] } {
  const known = scans.filter((s) => s.kind)
  if (!scans.length) return { patch: {}, events: [] }
  const first = (k: EventKind) => known.find((s) => s.kind === k)?.at ?? null
  const latest = scans[scans.length - 1]
  const pickedUp = first('picked_up') ?? scans[0].at
  const patch: Partial<OrderRow> = {
    picked_up_at: o.picked_up_at && o.picked_up_at < pickedUp ? o.picked_up_at : pickedUp,
    last_scan_at: latest.at,
    last_scan_place: latest.place,
    out_for_delivery_at: first('out_for_delivery') ?? o.out_for_delivery_at,
    problem_scan_at: latest.kind === 'problem' ? latest.at : null,
  }
  const delivered = first('delivered')
  if (delivered) patch.delivered_at = delivered
  return { patch, events: known.map((s) => ({ kind: s.kind!, at: s.at, place: s.place, raw_label: s.label })) }
}

/** Most orders one run picks to read (it reads as many as its time allows, in this order). */
const FLEXSHIP_PICK_BY_DUE = 30
const FLEXSHIP_PICK_STALEST = 60
/** TikTok / Shopee orders one run picks (their own share, after web orders). */
const FLEXSHIP_PICK_MARKET_BY_DUE = 15
const FLEXSHIP_PICK_MARKET_STALEST = 30

/**
 * The orders to read this run, in order: the most overdue and the longest unread, taken in turn.
 * By due time alone, the same ~30 urgent orders were re-read every run while hundreds of others
 * (e.g. 298 "label" orders on 18 Dec) were never read at all; the stalest-first half rotates
 * through every open order, never-read ones first.
 */
async function pickDue(db: Db, cutoff: string): Promise<OrderRow[]> {
  const base = (web: boolean) => {
    const q = db
      .from('order_tracking')
      .select('*')
      .not('stage', 'in', `(${NO_FLEXSHIP_READ.join(',')})`)
      .eq('is_test', false)
      .eq('shopify_cancelled', false)
      .or(`flexship_read_at.is.null,flexship_read_at.lt.${cutoff}`)
    return web ? q.eq('channel', 'web') : q.in('channel', ['tiktok', 'shopee'])
  }
  const [byDue, stalest, mByDue, mStalest] = await Promise.all([
    base(true).order('due_at', { ascending: true, nullsFirst: false }).order('paid_at', { ascending: true }).limit(FLEXSHIP_PICK_BY_DUE),
    base(true).order('flexship_read_at', { ascending: true, nullsFirst: true }).order('paid_at', { ascending: true }).limit(FLEXSHIP_PICK_STALEST),
    base(false).order('due_at', { ascending: true, nullsFirst: false }).order('paid_at', { ascending: true }).limit(FLEXSHIP_PICK_MARKET_BY_DUE),
    base(false).order('flexship_read_at', { ascending: true, nullsFirst: true }).order('paid_at', { ascending: true }).limit(FLEXSHIP_PICK_MARKET_STALEST),
  ])
  const seen = new Set<string>()
  const interleave = (a: OrderRow[], b: OrderRow[]) => {
    const out: OrderRow[] = []
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      for (const o of [a[i], b[i]]) if (o && !seen.has(o.id)) { seen.add(o.id); out.push(o) }
    }
    return out
  }
  const web = interleave((byDue.data ?? []) as OrderRow[], (stalest.data ?? []) as OrderRow[])
  const market = interleave((mByDue.data ?? []) as OrderRow[], (mStalest.data ?? []) as OrderRow[])
  // Two web orders, then one TikTok/Shopee order: marketplace reads never starve web orders.
  const out: OrderRow[] = []
  let w = 0, m = 0
  while (w < web.length || m < market.length) {
    for (let k = 0; k < 2 && w < web.length; k++) out.push(web[w++])
    if (m < market.length) out.push(market[m++])
  }
  return out
}

async function flexshipPass(db: Db, reader: FlexshipReader, now: Date, deadline: number, minAgeMs: number, s: SyncSummary['flexship'], concurrency = 1) {
  // Errors keep the order they would have had one-at-a-time (by pick order).
  const errors: { at: number; msg: string }[] = []
  const fail = (at: number, msg: string) => errors.push({ at, msg })
  reader.setDeadline?.(deadline)
  const signInStarted = Date.now()
  try {
    await reader.signIn()
  } catch (e) {
    s.signInMs = Date.now() - signInStarted
    if (isOutOfTime(e)) {
      // Not an error: the time budget ran out (Shopify took most of it). Next run reads on.
      s.outOfTime = true
      s.requests = reader.requests
      timing(reader, s)
      return
    }
    s.requests = reader.requests
    s.error = redactSecrets(e instanceof Error ? e.message : String(e))
    s.ok = false
    timing(reader, s)
    return
  }
  s.signInMs = Date.now() - signInStarted
  let stop = false
  const stopOn = (at: number, e: unknown) => {
    // Out of time: a clean stop (fewer orders read), not an error.
    if (isOutOfTime(e)) s.outOfTime = true
    // A Flexship request that failed outright (HTTP error, timeout, signed out): a Flexship error,
    // filed under flexship, never under Shopify. The last good data is kept.
    else fail(at, e instanceof Error ? e.message : String(e))
    stop = true
  }

  // (a) + (c) One order: its Delivery Order row, then its tracking page. 'stop' = stop the run.
  const readOne = async (o: OrderRow, at: number): Promise<'next' | 'stop'> => {
    const ref = o.order_name.replace(/^#/, '')
    // TikTok / Shopee orders: found in Flexship by their marketplace order ID.
    const market = marketplaceOrder(o) && !!o.marketplace_order_id
    let patch: Partial<OrderRow> = {}
    let labels: Partial<Record<'imported' | 'insufficient_stock', string>> = {}
    let markRead = false
    const events: Parameters<typeof insertEvents>[1] = []
    // Sent by hand (Office): Flexship never ships it, so only its Shopify tracking number is read.
    const byHand = sentByHand(o)
    const shipped = byHand || (o.tracking_no && flexshipRank(o.flexship_status) >= flexshipRank('Stock Out'))
    if (!shipped) {
      const found = market
        ? (reader.findMarketplaceOrder ? await reader.findMarketplaceOrder(o.marketplace_order_id!) : { ok: true as const, data: null })
        : await reader.findOrder(ref)
      if (!found.ok) {
        fail(at, found.reason)
        // Only this order is unclear: skip it, keep its last good data, read the others.
        // (An order with no row is not here at all: that is found.data === null, "not in Flexship yet".)
        if (found.perOrder) return 'next'
        return 'stop' // page not as expected: stop, keep last good data
      }
      const a = applyFlexshipRow(o, found.data, now)
      if (a.error) { fail(at, a.error); return 'next' }
      patch = a.patch
      events.push(...a.events.map((e) => ({ order_tracking_id: o.id, at: e.at, source: 'flexship' as const, kind: e.kind, raw_label: e.raw_label ?? null })))
      labels = a.labels
      // (b) Not in Flexship (no Delivery Order) and not known refused yet: this order's own rows
      // of the Marketplace Order Error Log (the whole log is mostly POS sales; 21 Dec 2026).
      const numericId = market ? o.marketplace_order_id : shopifyNumericId(o.shopify_order_id)
      if (!found.data && !o.flexship_refused_reason && numericId) {
        const log = await reader.readOrderErrorLog(numericId)
        s.errorLogReads = (s.errorLogReads ?? 0) + 1
        if (!log.ok) {
          fail(at, `${o.order_name} ${log.reason}`)
          if (!log.perOrder) {
            await db.from('order_tracking').update({ ...patch, updated_at: now.toISOString() }).eq('id', o.id)
            return 'stop'
          }
        } else {
          if (log.data.noTable) s.errorLogNoTable = (s.errorLogNoTable ?? 0) + 1
          const v = errorLogVerdict(log.data.rows)
          if (v.posIgnored) s.posIgnored = (s.posIgnored ?? 0) + v.posIgnored
          if (v.reason) {
            patch.flexship_refused_reason = v.reason
            const nowIso = now.toISOString()
            events.push({ order_tracking_id: o.id, at: v.at && v.at < nowIso ? v.at : nowIso, source: 'flexship', kind: 'refused', raw_label: v.reason.slice(0, 300) })
            s.refused++
          }
        }
      }
    } else {
      patch.flexship_read_at = now.toISOString()
    }
    // (Also when this read is what showed it: Flexship says Insufficient Stock, Shopify has the number.)
    let trackingNo = byHand || sentByHand({ ...o, ...patch }) ? o.shopify_tracking_no : patch.tracking_no ?? o.tracking_no
    // TikTok / Shopee: the platform's own tracking is read in the marketplace pass. The J&T page
    // only when the platform gave a J&T number and no tracking events of its own.
    if (market && trackingNo) {
      const { data: own } = await db.from('order_tracking_events').select('id').eq('order_tracking_id', o.id).eq('source', o.channel)
        .in('kind', ['picked_up', 'departed', 'arrived', 'out_for_delivery', 'delivered', 'problem']).limit(1)
      if (own?.length || courierFor(trackingNo) !== 'J&T Express') trackingNo = null
    }
    if (trackingNo) {
      const tr = await reader.readTracking(trackingNo)
      if (!tr.ok) {
        // Recorded (flexship_ok false, cases held), but one bad tracking page never stops the
        // run: keep what the order list told us, keep the last good scans, read the others.
        fail(at, `${o.order_name} ${tr.reason}`)
        s.trackingFailed = (s.trackingFailed ?? 0) + 1
        if (!tr.perOrder) {
          // Not this parcel's page (e.g. signed out): save what we have, then stop.
          await db.from('order_tracking').update({ ...patch, updated_at: now.toISOString() }).eq('id', o.id)
          await insertEvents(db, events)
          s.ordersRead++
          return 'stop'
        }
      } else {
        const merged = { ...o, ...patch } as OrderRow
        const sc = applyScans(merged, tr.data.scans)
        // Flexship's delivered date is only a fallback: J&T's scan wins when present.
        patch = { ...patch, ...sc.patch }
        events.push(...sc.events.map((e) => ({ order_tracking_id: o.id, at: e.at, source: 'courier' as const, kind: e.kind, place: e.place, raw_label: e.raw_label })))
        // Read, but no scans yet: remember the page was read (not_picked_up / stuck /
        // late_delivery wait for a first courier read: no false cases on unread orders).
        if (!tr.data.scans.length && !o.last_scan_at && !o.picked_up_at) markRead = true
      }
    }
    await db.from('order_tracking').update({ ...patch, updated_at: now.toISOString() }).eq('id', o.id)
    await insertEvents(db, events)
    await labelFlexshipEvents(db, o.id, labels)
    if (markRead) {
      const { data: seen } = await db.from('order_tracking_events').select('id').eq('order_tracking_id', o.id).eq('source', 'courier').limit(1)
      if (!seen?.length) await insertEvents(db, [{ order_tracking_id: o.id, at: now.toISOString(), source: 'courier', kind: 'label', raw_label: COURIER_READ_MARKER }])
    }
    s.ordersRead++
    return 'next'
  }

  try {
    const due = await pickDue(db, new Date(now.getTime() - minAgeMs).toISOString())
    s.due = due.length
    // A few workers take the next order in pick order; request starts stay spaced by the client.
    let next = 0
    const worker = async () => {
      while (!stop && next < due.length) {
        if (Date.now() > deadline) { s.outOfTime = true; stop = true; break }
        const at = next++
        try {
          if ((await readOne(due[at], at)) === 'stop') stop = true
        } catch (e) {
          stopOn(at, e)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
  } catch (e) {
    stopOn(Infinity, e) // the due query itself
  } finally {
    // Keep the session for the next run (no sign-out) when the reader can; otherwise sign out.
    if (reader.keepSession) await reader.keepSession()
    else await reader.signOut()
    s.requests = reader.requests
    const retries = (reader as { retries?: number }).retries
    if (retries) s.retries = retries
    timing(reader, s)
  }
  if (errors.length) {
    errors.sort((x, y) => x.at - y.at)
    s.ok = false
    s.error = redactSecrets(errors[0].msg) + (errors.length > 1 ? ` (+${errors.length - 1} more)` : '')
  }
}

/** Copy the reader's timing into the summary (only what is worth a look). */
function timing(reader: FlexshipReader, s: SyncSummary['flexship']) {
  if (reader.sessionReused !== undefined) s.sessionReused = reader.sessionReused
  if (reader.signIns !== undefined) s.signIns = reader.signIns
  // With a saved session the sign-in may happen mid-run (first page that bounced): count that time.
  const lazy = (reader as { signInMs?: number }).signInMs
  if (typeof lazy === 'number' && reader.sessionReused) s.signInMs = lazy
  if (reader.timeouts) s.timeouts = reader.timeouts
  if (reader.slowest) s.slowest = { route: reader.slowest.route, ms: reader.slowest.ms }
}

// ── 3. Stage, due time, cases ───────────────────────────────────────────────────────────────

/** Run async jobs a few at a time. */
async function inBatches<T>(items: T[], size: number, fn: (x: T) => PromiseLike<unknown>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn))
}

async function openCase(db: Db, o: OrderRow, type: TrackerCaseType | 'flexship_link_down', summary: string, now: Date): Promise<CaseRow | null> {
  const res = await insertWithSequenceCode<CaseRow>({
    supabase: db as never,
    table: 'cases',
    column: 'case_no',
    prefix: 'C-',
    padLength: 4,
    insertFn: (code) =>
      db.from('cases').insert({
        case_no: code,
        order_tracking_id: o.id,
        order_name: o.order_name,
        channel: o.channel,
        type,
        status: 'open',
        source: 'tracker',
        customer_name: o.customer_name,
        email: o.email,
        phone: o.phone,
        summary,
        opened_at: now.toISOString(),
        updated_at: now.toISOString(),
      }).select('*').single(),
  })
  if (res.error || !res.data) {
    // 23505 on cases_one_open_per_order_type: another run opened it first. Fine.
    if (res.error?.code !== '23505') console.error('[order-tracker] open case failed:', res.error?.message)
    return null
  }
  await db.from('case_events').insert({ case_id: res.data.id, at: now.toISOString(), actor: 'system', kind: 'opened', body: summary })
  return res.data
}

/**
 * holdCases: Flexship was not read cleanly this run (not connected, sign-in failed, a page not as
 * expected). Then no case opens and none auto-resolves (the facts may be stale, so a "not
 * shipped" style case would be a false alarm); stages and due times are still updated. Cases of
 * cancelled orders still close.
 */
export async function recomputeOrders(db: Db, now: Date, t: Targets, s: SyncSummary['recompute'], onlyIds?: string[], opts: { holdCases?: boolean } = {}) {
  if (opts.holdCases) s.casesHeld = true
  // Unfinished orders, plus any order that still has an open case.
  const { data: openCases } = await db.from('cases').select('*').in('status', OPEN_CASE_STATUSES).not('order_tracking_id', 'is', null)
  const casesByOrder = new Map<string, CaseRow[]>()
  for (const c of (openCases ?? []) as CaseRow[]) casesByOrder.set(c.order_tracking_id!, [...(casesByOrder.get(c.order_tracking_id!) ?? []), c])

  const orders: OrderRow[] = []
  if (onlyIds) {
    const { data } = await db.from('order_tracking').select('*').in('id', onlyIds)
    orders.push(...((data ?? []) as OrderRow[]))
  } else {
    for (let from = 0; ; from += 1000) {
      const { data } = await db.from('order_tracking').select('*').not('stage', 'in', `(${FINISHED.join(',')})`).order('paid_at').range(from, from + 999)
      orders.push(...((data ?? []) as OrderRow[]))
      if (!data || data.length < 1000) break
    }
    const missing = [...casesByOrder.keys()].filter((id) => !orders.some((o) => o.id === id))
    if (missing.length) {
      const { data } = await db.from('order_tracking').select('*').in('id', missing)
      orders.push(...((data ?? []) as OrderRow[]))
    }
  }

  // Cases a person resolved: not reopened while the same problem lasts (see handbook).
  const ids = orders.map((o) => o.id)
  const personResolved = new Map<string, CaseRow[]>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('cases').select('*').in('order_tracking_id', ids.slice(i, i + 200)).eq('status', 'resolved')
    for (const c of (data ?? []) as CaseRow[]) personResolved.set(c.order_tracking_id!, [...(personResolved.get(c.order_tracking_id!) ?? []), c])
  }

  const facts = await loadOrderFacts(db, ids)
  // TikTok / Shopee channels still backfilling: stages only, no case opens (quiet backfill).
  const backfilling = await backfillingChannels(db)
  const summaryUpdates: { id: string; summary: string }[] = []

  for (const raw of orders) {
    s.orders++
    const o = { ...raw }
    const patch: Partial<OrderRow> = {}
    // Shopify tracking number when Flexship has not given one (Flexship pushes it to Shopify).
    // Sent by hand (Office): tracked from the Shopify tracking number only, never a stock issue.
    const byHand = sentByHand(o)
    if (o.shopify_tracking_no && !o.shopify_cancelled && (!o.tracking_no || (byHand && o.tracking_no !== o.shopify_tracking_no))) {
      const first = !o.tracking_no
      patch.tracking_no = o.shopify_tracking_no
      patch.label_at = o.label_at ?? o.shopify_fulfilled_at ?? now.toISOString()
      patch.courier = courierFor(o.shopify_tracking_no) === 'GDEX' ? 'GDEX' : o.courier ?? 'J&T Express'
      Object.assign(o, patch)
      if (first) await insertEvents(db, [{ order_tracking_id: o.id, at: patch.label_at!, source: 'shopify', kind: 'label' }])
    }
    if (byHand && o.flexship_stock_issue) { patch.flexship_stock_issue = false; o.flexship_stock_issue = false }
    if (o.tracking_no && courierFor(o.tracking_no) === 'GDEX' && o.courier !== 'GDEX') { patch.courier = 'GDEX'; o.courier = 'GDEX' }
    const stage = computeStage(o, now, t)
    const due = dueForStage(o, stage, t)?.toISOString() ?? null
    if (stage !== raw.stage || due !== (raw.due_at ? new Date(raw.due_at).toISOString() : null) || Object.keys(patch).length) {
      if (stage !== raw.stage) s.stageChanges++
      await db.from('order_tracking').update({ ...patch, stage, due_at: due, updated_at: now.toISOString() }).eq('id', o.id)
    }
    o.stage = stage

    const f = facts.get(o.id) ?? NO_FACTS
    const courierRead = f.courierMarker || !!(o.last_scan_at || o.picked_up_at || o.delivered_at)
    // TikTok / Shopee: the platform read (status or tracking), or it says shipped/delivered.
    const platformRead = f.platformMarker || f.platformShipped || !!(o.last_scan_at || o.picked_up_at || o.delivered_at)
    // Every case says where the parcel is stuck, since when, and who to chase.
    const expected = expectedCases({ ...o, courier_read: courierRead, platform_read: platformRead, skus: f.skus, shopify_skus: f.shopifySkus }, now, t)
      .map((e) => ({ ...e, summary: caseSummary(e.summary, caseStuckAt(e.type, o, { importedAt: f.importedAt }), now) }))
    const open = casesByOrder.get(o.id) ?? []
    for (const c of open) {
      const e = expected.find((x) => x.type === c.type)
      if (e && c.source === 'tracker' && c.summary !== e.summary) summaryUpdates.push({ id: c.id, summary: e.summary })
    }
    const hold = !!opts.holdCases && !o.shopify_cancelled
    // Quiet backfill: no new case (so no alert, email or chase); open ones still auto-resolve.
    const quiet = quietBackfill(o, backfilling)
    if (quiet && !hold && expected.some((e) => !open.some((c) => c.type === e.type))) s.quietBackfill = (s.quietBackfill ?? 0) + 1
    for (const e of hold || quiet ? [] : expected) {
      if (open.some((c) => c.type === e.type)) continue
      const resolvedByPerson = (personResolved.get(o.id) ?? []).filter((c) => c.type === e.type)
      const suppressed = resolvedByPerson.some((c) =>
        e.type === 'problem_scan' ? !!c.resolved_at && !!o.problem_scan_at && o.problem_scan_at <= c.resolved_at : true)
      if (suppressed) continue
      const c = await openCase(db, o, e.type, e.summary, now)
      if (!c) continue
      s.casesOpened++
      if ((INSTANT_ALERT_TYPES as string[]).includes(e.type)) {
        const ok = await notifyCaseInApp(db, {
          id: c.id,
          case_no: c.case_no,
          order_name: o.order_name,
          title: `${CASE_TYPE_LABELS[e.type]}: ${o.order_name}`,
          message: `${c.case_no} · ${e.summary}`,
        }, now)
        if (ok) s.alerts++
      }
    }
    for (const c of hold ? [] : open) {
      // (flexship_link_down is not in TRACKER_CASE_TYPES: the link check closes it.)
      if (c.source !== 'tracker' || !(TRACKER_CASE_TYPES as readonly string[]).includes(c.type)) continue
      if (expected.some((e) => e.type === c.type)) continue
      const body = `Order moved on: ${STAGE_LABELS[stage]}`
      const { error } = await db.from('cases')
        .update({ status: 'auto_resolved', resolved_at: now.toISOString(), resolved_by: 'system', updated_at: now.toISOString() })
        .eq('id', c.id).in('status', OPEN_CASE_STATUSES)
      if (error) { console.error('[order-tracker] auto-resolve failed:', error.message); continue }
      await db.from('case_events').insert({ case_id: c.id, at: now.toISOString(), actor: 'system', kind: 'auto_resolved', body })
      s.casesAutoResolved++
    }
  }
  // Open cases keep their "stuck at … (stuck 1 d 6 h)" line current.
  await inBatches(summaryUpdates, 10, (u) => db.from('cases').update({ summary: u.summary }).eq('id', u.id).in('status', OPEN_CASE_STATUSES))
}

// ── 3b. Flexship stopped pulling Shopify orders ─────────────────────────────────────────────

/** Working hours (Mon–Sat) a missing order waits, and without any new import, before "link down". */
export const LINK_DOWN_HOURS = 3
/** At most one "link down" alert this often. */
export const LINK_ALERT_EVERY_H = 6
/** Only orders paid in the last 48 h count as "missing" (older ones are that order's own case). */
export const LINK_RECENT_HOURS = 48
/** Link down needs at least this many missing orders… */
export const LINK_MIN_MISSING = 2
/** …or one order missing this many dispatch hours (Mon–Sat 09:00–19:00 MYT). */
export const LINK_SINGLE_DISPATCH_HOURS = 6
/** Cases that already cover one missing order. One older than LINK_RECENT_HOURS keeps it out. */
const OWN_CASE_TYPES = ['not_shipped', 'refused_by_flexship']

/**
 * The orders that count as "missing" for the link check, and whether that is enough for "down"
 * (pure, pinned by scripts/test-order-tracker.ts). A candidate counts when it was paid in the
 * last 48 h, more than 3 working hours ago, is not sent/placed by hand, and has no own
 * not_shipped / refused_by_flexship case older than 48 h. Enough: at least 2 such orders, or 1
 * missing for 6 dispatch hours or more. 18 Dec 2026: case C-0052 stayed open on old November
 * orders after the link had worked again since ~15:25.
 */
export function linkMissing(cands: OrderRow[], now: Date, oldCaseOrderIds: Set<string> = new Set()): { missing: OrderRow[]; enough: boolean } {
  const nowMs = now.getTime()
  const missing = cands.filter((o) => {
    const paid = o.paid_at ?? o.placed_at
    if (!paid || sentByHand(o) || oldCaseOrderIds.has(o.id)) return false
    if (nowMs - new Date(paid).getTime() > LINK_RECENT_HOURS * 3600_000) return false
    return addHoursSkippingSundays(new Date(paid), LINK_DOWN_HOURS).getTime() < nowMs
  })
  const enough = missing.length >= LINK_MIN_MISSING ||
    missing.some((o) => dispatchHoursBetween(o.paid_at ?? o.placed_at!, now) >= LINK_SINGLE_DISPATCH_HOURS)
  return { missing, enough }
}

/**
 * Link down: Shopify has recent paid web orders that are not in Flexship (see linkMissing), AND
 * no Shopify order has newly appeared in Flexship for 3 h. One shop-wide case
 * ('flexship_link_down') on the oldest missing order; one team alert, again at most every 6 h,
 * and an alert when it recovers. Recomputed every sync: an open case auto-resolves as soon as
 * the rule no longer holds. Seen 17 Dec 2026 from about 13:15.
 */
export async function checkFlexshipLink(db: Db, now: Date, s: NonNullable<SyncSummary['link']>) {
  const nowMs = now.getTime()
  const recentFrom = new Date(nowMs - LINK_RECENT_HOURS * 3600_000).toISOString()
  const { data: cand } = await db.from('order_tracking').select('*').eq('channel', 'web')
    .is('flexship_status', null).not('flexship_read_at', 'is', null).is('flexship_refused_reason', null)
    .eq('shopify_cancelled', false).eq('is_test', false).not('stage', 'in', `(${FINISHED.join(',')})`)
    .gte('paid_at', recentFrom)
    // order_name breaks a paid_at tie, so the case always lands on the same order.
    .order('paid_at', { ascending: true }).order('order_name', { ascending: true }).limit(500)
  const cands = (cand ?? []) as OrderRow[]
  const oldCaseOrderIds = new Set<string>()
  if (cands.length) {
    const { data: own } = await db.from('cases').select('order_tracking_id')
      .in('order_tracking_id', cands.map((o) => o.id)).in('type', OWN_CASE_TYPES).lt('opened_at', recentFrom)
    for (const c of (own ?? []) as { order_tracking_id: string | null }[]) if (c.order_tracking_id) oldCaseOrderIds.add(c.order_tracking_id)
  }
  const { missing, enough } = linkMissing(cands, now, oldCaseOrderIds)
  // The last Shopify (web) order Flexship pulled in: TikTok / Shopee imports say nothing about the Shopify link.
  const { data: last } = await db.from('order_tracking_events').select('at, order_tracking_id').eq('source', 'flexship').eq('kind', 'imported')
    .lte('at', now.toISOString()).order('at', { ascending: false }).limit(50)
  const lastRows = (last ?? []) as { at: string; order_tracking_id: string }[]
  const { data: webIds } = lastRows.length
    ? await db.from('order_tracking').select('id').eq('channel', 'web').in('id', [...new Set(lastRows.map((e) => e.order_tracking_id))])
    : { data: [] }
  const web = new Set(((webIds ?? []) as { id: string }[]).map((r) => r.id))
  const lastImportAt = lastRows.find((e) => web.has(e.order_tracking_id))?.at ?? null
  const quiet = !lastImportAt || addHoursSkippingSundays(new Date(lastImportAt), LINK_DOWN_HOURS).getTime() < nowMs
  s.down = enough && quiet
  s.missing = missing.length
  s.lastImportAt = lastImportAt

  const { data: openRows } = await db.from('cases').select('*').eq('type', 'flexship_link_down').in('status', OPEN_CASE_STATUSES).limit(1)
  let open: CaseRow | undefined = ((openRows ?? []) as CaseRow[])[0]

  // The case's order turned out refused (its own error-log rows): never a link problem. Close it
  // with that note; its refused_by_flexship case carries it from here (#28083 / C-0069, 21 Dec 2026).
  if (open?.order_tracking_id) {
    const { data: ord } = await db.from('order_tracking').select('flexship_refused_reason, flexship_status').eq('id', open.order_tracking_id).maybeSingle()
    const r = ord as { flexship_refused_reason: string | null; flexship_status: string | null } | null
    if (r?.flexship_refused_reason && !r.flexship_status) {
      const body = 'Was refused by Flexship, not a link problem'
      const { error } = await db.from('cases')
        .update({ status: 'auto_resolved', resolved_at: now.toISOString(), resolved_by: 'system', updated_at: now.toISOString() })
        .eq('id', open.id).in('status', OPEN_CASE_STATUSES)
      if (!error) {
        await db.from('case_events').insert({ case_id: open.id, at: now.toISOString(), actor: 'system', kind: 'auto_resolved', body })
        s.refusedNotLink = true
        open = undefined
      }
    }
  }

  if (!s.down) {
    if (!open) return
    const body = `Flexship is pulling Shopify orders again${lastImportAt ? ` (last import ${fmtDayTime(lastImportAt)})` : ''}`
    const { error } = await db.from('cases')
      .update({ status: 'auto_resolved', resolved_at: now.toISOString(), resolved_by: 'system', updated_at: now.toISOString() })
      .eq('id', open.id).in('status', OPEN_CASE_STATUSES)
    if (error) return
    await db.from('case_events').insert({ case_id: open.id, at: now.toISOString(), actor: 'system', kind: 'auto_resolved', body })
    await notifyCaseInApp(db, { id: open.id, case_no: open.case_no, order_name: open.order_name, title: 'Flexship link recovered', message: `${open.case_no} · ${body}` }, now)
    s.recovered = true
    return
  }

  const oldest = missing[0]
  const names = missing.map((o) => o.order_name)
  const listed = names.slice(0, 30).join(', ') + (names.length > 30 ? ` (+${names.length - 30} more)` : '')
  const since = lastImportAt ? fmtDayTime(lastImportAt) : 'no import seen yet'
  const base = `Flexship has stopped pulling Shopify orders since ${since}; ${missing.length} order${missing.length === 1 ? '' : 's'} missing: ${listed}`
  const summary = caseSummary(base, caseStuckAt('flexship_link_down', oldest), now)
  const title = 'Flexship stopped pulling Shopify orders'

  if (!open) {
    const c = await openCase(db, oldest, 'flexship_link_down', summary, now)
    if (!c) return
    s.caseOpened = true
    s.alerted = await notifyCaseInApp(db, { id: c.id, case_no: c.case_no, order_name: oldest.order_name, title, message: `${c.case_no} · ${base}` }, now)
    return
  }
  if (open.summary !== summary) await db.from('cases').update({ summary, updated_at: now.toISOString() }).eq('id', open.id)
  const { data: lastAlert } = await db.from('case_events').select('at').eq('case_id', open.id).eq('kind', 'alert_sent')
    .order('at', { ascending: false }).limit(1)
  const lastAt = ((lastAlert ?? []) as { at: string }[])[0]?.at
  if (!lastAt || nowMs - new Date(lastAt).getTime() >= LINK_ALERT_EVERY_H * 3600_000) {
    s.alerted = await notifyCaseInApp(db, { id: open.id, case_no: open.case_no, order_name: open.order_name, title: `${title} (still)`, message: `${open.case_no} · ${base}` }, now)
  }
}

// ── 3c. Shopify SKUs for orders not in Flexship ────────────────────────────────────────────

/** Most not-in-Flexship orders whose Shopify SKUs one run reads. */
const SKU_BACKFILL_MAX = 20

/**
 * Orders not in Flexship (refused, or no Delivery Order yet: stage placed_paid / refused, no
 * Flexship status) whose Shopify 'placed' event has no SKUs yet: read their line items by id
 * and keep them on that event, so the refused case names the SKUs and every Flexship message
 * says what to pack (21 Dec 2026: #28083 was tracked before SKUs were kept).
 */
export async function backfillRefusedSkus(db: Db, fetchSkus: FetchShopifySkus): Promise<number> {
  const { data: refused } = await db.from('order_tracking').select('id, shopify_order_id').eq('channel', 'web')
    .is('flexship_status', null).eq('shopify_cancelled', false).eq('is_test', false)
    .in('stage', ['placed_paid', 'refused']).order('paid_at', { ascending: true }).limit(200)
  const rows = (refused ?? []) as { id: string; shopify_order_id: string }[]
  if (!rows.length) return 0
  const { data: ev } = await db.from('order_tracking_events').select('order_tracking_id, raw_label')
    .in('order_tracking_id', rows.map((r) => r.id)).eq('source', 'shopify').eq('kind', 'placed')
  const labelled = new Set(((ev ?? []) as { order_tracking_id: string; raw_label: string | null }[])
    .filter((e) => e.raw_label?.startsWith(SHOPIFY_SKUS_PREFIX)).map((e) => e.order_tracking_id))
  const todo = rows.filter((r) => !labelled.has(r.id)).slice(0, SKU_BACKFILL_MAX)
  if (!todo.length) return 0
  const skus = await fetchSkus(todo.map((r) => r.shopify_order_id))
  let n = 0
  for (const r of todo) {
    const sku = skus.get(r.shopify_order_id)
    if (!sku) continue
    await db.from('order_tracking_events').update({ raw_label: SHOPIFY_SKUS_PREFIX + sku })
      .eq('order_tracking_id', r.id).eq('source', 'shopify').eq('kind', 'placed')
    n++
  }
  return n
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────

/** How long before the function limit Flexship stops reading new orders: 30 s at 300 s (10 s at the old 50 s). */
export function flexshipReserveMs(budgetMs: number): number {
  return Math.round(Math.min(30_000, Math.max(10_000, budgetMs * 0.2)))
}

/** Each marketplace channel's slice of the run: 15 s at 300 s (5 s at the old 50 s). */
export function marketSliceMs(budgetMs: number): number {
  return Math.round(Math.min(15_000, Math.max(5_000, budgetMs * 0.1)))
}

export async function runOrderTracker(kind: RunKind, deps: SyncDeps = {}): Promise<SyncSummary> {
  const db = deps.db ?? createAdminClient()
  const clock = deps.now ?? (() => new Date())
  const started = Date.now()
  const budget = deps.budgetMs ?? 50_000
  const now = clock()

  const summary: SyncSummary = {
    runId: null,
    region: process.env.VERCEL_REGION || null,
    shopify: { read: false, pages: 0, tracked: 0, skipped: {}, ended: 0 },
    flexship: { connected: false, ok: true, ordersRead: 0, requests: 0, refused: 0 },
    recompute: { orders: 0, stageChanges: 0, casesOpened: 0, casesAutoResolved: 0, alerts: 0 },
  }

  // One run at a time (cron + a button press can overlap).
  const { data: running } = await db.from('order_tracker_runs').select('id')
    .in('kind', ['sync', 'refresh']).is('finished_at', null)
    .gte('started_at', new Date(now.getTime() - (budget + 10_000)).toISOString()).limit(1)
  if (running?.length) return { ...summary, skipped: 'already_running' }

  const { data: run } = await db.from('order_tracker_runs').insert({ kind, started_at: now.toISOString() }).select('id').single()
  summary.runId = (run as { id: string } | null)?.id ?? null

  let ok = true
  let phase: 'shopify' | 'flexship' | 'recompute' = 'shopify'
  try {
    const fetchPage = deps.fetchShopifyPage === undefined ? (shopifyConfigured() ? fetchShopifyPage : null) : deps.fetchShopifyPage
    if (fetchPage) {
      summary.shopify.read = true
      try {
        await shopifyPass(db, fetchPage, now, started + Math.min(20_000, budget * 0.4), summary.shopify)
      } catch (e) {
        ok = false
        summary.shopify.error = (e instanceof Error ? e.message : String(e)).slice(0, 300)
        console.error('[order-tracker] Shopify read failed:', summary.shopify.error)
      }
    }

    // TikTok Shop, then Shopee: each its own slice of the run (never the web orders' time).
    for (const c of ['tiktok', 'shopee'] as const) {
      const s: MarketSummary = { read: false, pages: 0, tracked: 0, ended: 0, skipped: {}, trackingReads: 0 }
      let reader: MarketReader | null = null
      try {
        reader = deps[c] === undefined ? await (c === 'tiktok' ? defaultTikTokReader(db) : defaultShopeeReader(db)) : deps[c]!
      } catch { reader = null }
      if (!reader) continue
      summary[c] = s
      s.read = true
      const slice = marketSliceMs(budget)
      const deadline = Math.min(Date.now() + slice, started + budget * 0.6)
      try {
        await marketplacePass(db, reader, now, deadline, s)
      } catch (e) {
        s.error = redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 300)
        console.error(`[order-tracker] ${c} read failed:`, s.error)
      }
      console.info(`[order-tracker] ${c}: ${s.pages} pages, ${s.tracked} orders, ${s.ended} cancelled, ${s.statusReads ?? 0} status reads, ${s.trackingReads} tracking reads${s.backfill ? ' (backfilling)' : ''}${s.outOfTime ? ' (out of time, continues next run)' : ''}`)
    }

    const makeReader = deps.flexship === undefined
      ? (flexshipConfigured() ? () => new FlexshipClient(undefined, undefined, { session: dbSessionStore(db) }) : null)
      : deps.flexship
    phase = 'flexship'
    if (makeReader) {
      summary.flexship.connected = true
      const flexStarted = Date.now()
      try {
        await flexshipPass(db, makeReader(), now, started + budget - flexshipReserveMs(budget), kind === 'refresh' ? 2 * 60_000 : 25 * 60_000, summary.flexship, deps.flexshipConcurrency ?? flexshipConcurrency())
      } finally {
        summary.flexship.totalMs = Date.now() - flexStarted
      }
      if (summary.flexship.error) console.error('[order-tracker] Flexship read failed:', summary.flexship.error)
    } else {
      summary.flexship.ok = false
    }

    // Not-in-Flexship orders tracked before the Shopify SKUs were kept: read their SKUs (a few a run).
    const fetchSkus = deps.fetchShopifySkus === undefined ? (shopifyConfigured() ? fetchShopifySkus : null) : deps.fetchShopifySkus
    if (fetchSkus) {
      try {
        await backfillRefusedSkus(db, fetchSkus)
      } catch (e) {
        console.error('[order-tracker] Shopify SKU read failed:', redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 300))
      }
    }

    phase = 'recompute'
    const targets = await loadTargets(db)
    // Never open "not shipped" style cases while Flexship reads are failing (or not connected).
    await recomputeOrders(db, clock(), targets, summary.recompute, undefined, { holdCases: !summary.flexship.ok })
    // Only on a clean Flexship read: otherwise "not in Flexship" may just be "not read".
    if (summary.flexship.ok) {
      summary.link = { down: false, missing: 0, lastImportAt: null }
      await checkFlexshipLink(db, clock(), summary.link)
    }
    // Chase Flexship (drafts in test mode). Every 30-min sync; DB only, quick.
    if (kind === 'sync') {
      try {
        summary.chase = await runFlexshipChase(db, clock(), { sendWa: deps.sendWa, fetchShipTo: deps.fetchShipTo })
      } catch (e) {
        summary.chase = { error: redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 300) } as ChaseSummary
        console.error('[order-tracker] Flexship chase failed:', summary.chase.error)
      }
    }
    // GDEX return pickups: refresh open pickups (read-only status calls; arrival → in-app alert).
    if (kind === 'sync' && deps.gdex !== null) {
      try {
        // Leave room for one more 20 s GDEX call before the route's time runs out.
        summary.gdex = await runGdexSync(deps.gdex ?? realGdexDeps(db, clock()), { deadline: started + budget - 25_000, max: 20 })
      } catch (e) {
        summary.gdex = { error: redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 300) }
        console.error('[order-tracker] GDEX refresh failed:', summary.gdex.error)
      }
    }
  } catch (e) {
    ok = false
    const msg = redactSecrets(e instanceof Error ? e.message : String(e))
    console.error(`[order-tracker] run failed (${phase}):`, msg)
    // File the error under the part that failed.
    if (phase === 'flexship') {
      summary.flexship.ok = false
      summary.flexship.error ??= msg
    } else if (phase === 'recompute') summary.recompute.error = msg
    else summary.shopify.error ??= msg
  } finally {
    if (summary.runId) {
      await db.from('order_tracker_runs').update({
        finished_at: new Date(now.getTime() + (Date.now() - started)).toISOString(),
        ok,
        flexship_connected: summary.flexship.connected,
        flexship_ok: summary.flexship.connected ? summary.flexship.ok : null,
        flexship_error: summary.flexship.error ?? null,
        summary: { region: summary.region, shopify: summary.shopify, tiktok: summary.tiktok, shopee: summary.shopee, flexship: summary.flexship, recompute: summary.recompute, link: summary.link, chase: summary.chase, gdex: summary.gdex },
      }).eq('id', summary.runId)
    }
  }
  return summary
}
