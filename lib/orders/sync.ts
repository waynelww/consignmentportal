// The order tracker run: read Shopify, read Flexship, then recompute every open order's stage,
// due time and cases. Used by the 30-minute cron job and the "Refresh now" button.
//
// READ-ONLY towards Shopify and Flexship. Writes only to the tracker tables (service role),
// the settings watermark, and team notifications. Fits Vercel's 60 s limit: Shopify gets up to
// ~20 s, Flexship reads stop at the time budget, oldest-due orders first.
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { insertWithSequenceCode } from '@/lib/sequence-code'
import { FlexshipClient, isOutOfTime, type FlexshipReader } from '@/lib/flexship/client'
import { flexshipConcurrency, flexshipConfigured, redactSecrets } from '@/lib/flexship/config'
import type { FlexshipOrderRow, Scan } from '@/lib/flexship/parse'
import { notifyCaseInApp } from '@/lib/notify'
import { BACKFILL_DAYS, SHOPIFY_CURSOR_KEY, decideShopifyOrder, fetchShopifyPage, type FetchShopifyPage } from './shopify'
import { computeStage, courierFor, dueForStage, expectedCases, flexshipRank, sentByHand } from './stages'
import { loadTargets } from './targets'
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
  /** Total time budget in ms (default 50 s). */
  budgetMs?: number
  /** Orders read side by side (default FLEXSHIP_CONCURRENCY, 3). The client spaces request starts. */
  flexshipConcurrency?: number
}

export interface SyncSummary {
  skipped?: 'already_running'
  runId: string | null
  shopify: { read: boolean; pages: number; tracked: number; skipped: Record<string, number>; ended: number; error?: string }
  flexship: {
    connected: boolean; ok: boolean; ordersRead: number; requests: number; refused: number; error?: string
    /** The run's time ran out: Flexship reads stopped cleanly (not an error); `due` orders were waiting. */
    outOfTime?: boolean; due?: number; retries?: number
    /** Orders whose J&T tracking page could not be read this run (the run read on). */
    trackingFailed?: number
    /** How long sign-in took (ms); requests that timed out; the slowest request (page name, ms). */
    signInMs?: number; timeouts?: number; slowest?: { route: string; ms: number }
  }
  recompute: { orders: number; stageChanges: number; casesOpened: number; casesAutoResolved: number; alerts: number; casesHeld?: boolean; error?: string }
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
      await insertEvents(db, d.events.map((e) => ({ order_tracking_id: (up as { id: string }).id, at: e.at, source: 'shopify' as const, kind: e.kind })))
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

// ── 2. Flexship ─────────────────────────────────────────────────────────────────────────────

/** Fields to write from one Flexship order-list row, and the timeline events it adds. */
export function applyFlexshipRow(o: OrderRow, row: FlexshipOrderRow | null, now: Date): { patch: Partial<OrderRow>; events: { kind: EventKind; at: string }[]; error?: string } {
  const nowIso = now.toISOString()
  const patch: Partial<OrderRow> = { flexship_read_at: nowIso }
  const events: { kind: EventKind; at: string }[] = []
  if (!row) return { patch, events } // not in Flexship (yet): read, nothing to change
  if (!row.status) {
    // A status text we do not know: do not guess, keep the last good status.
    return { patch: {}, events, error: `order list: unknown status "${row.statusText.slice(0, 40)}"` }
  }
  if (!o.flexship_status) events.push({ kind: 'imported', at: row.dateAdded && row.dateAdded < nowIso ? row.dateAdded : nowIso })
  patch.flexship_status = row.status
  if (row.status === 'Insufficient Stock' && sentByHand({ ...o, flexship_status: row.status })) {
    // Sent by hand (Office) with the Shopify tracking number: not a stock problem.
    if (o.flexship_stock_issue) patch.flexship_stock_issue = false
  } else if (row.status === 'Insufficient Stock') {
    if (!o.flexship_stock_issue) events.push({ kind: 'insufficient_stock', at: nowIso })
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
  return { patch, events }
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

/**
 * The orders to read this run, in order: the most overdue and the longest unread, taken in turn.
 * By due time alone, the same ~30 urgent orders were re-read every run while hundreds of others
 * (e.g. 298 "label" orders on 18 Dec) were never read at all; the stalest-first half rotates
 * through every open order, never-read ones first.
 */
async function pickDue(db: Db, cutoff: string): Promise<OrderRow[]> {
  const base = () => db
    .from('order_tracking')
    .select('*')
    .not('stage', 'in', `(${NO_FLEXSHIP_READ.join(',')})`)
    .eq('is_test', false)
    .eq('shopify_cancelled', false)
    .or(`flexship_read_at.is.null,flexship_read_at.lt.${cutoff}`)
  const [byDue, stalest] = await Promise.all([
    base().order('due_at', { ascending: true, nullsFirst: false }).order('paid_at', { ascending: true }).limit(FLEXSHIP_PICK_BY_DUE),
    base().order('flexship_read_at', { ascending: true, nullsFirst: true }).order('paid_at', { ascending: true }).limit(FLEXSHIP_PICK_STALEST),
  ])
  const a = (byDue.data ?? []) as OrderRow[]
  const b = (stalest.data ?? []) as OrderRow[]
  const seen = new Set<string>()
  const out: OrderRow[] = []
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    for (const o of [a[i], b[i]]) if (o && !seen.has(o.id)) { seen.add(o.id); out.push(o) }
  }
  return out
}

async function flexshipPass(db: Db, reader: FlexshipReader, now: Date, deadline: number, minAgeMs: number, s: SyncSummary['flexship'], concurrency = 1) {
  // Errors keep the order they would have had one-at-a-time (error log first, then by pick order).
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

  // (b) Error log: orders Flexship refused. Read alongside the orders, so a slow log page does
  // not hold them up.
  const errorLog = async () => {
    try {
      const log = await reader.readErrorLog().catch((e: unknown) => {
        if (isOutOfTime(e)) throw e
        return { ok: false as const, reason: e instanceof Error ? e.message : String(e) }
      })
      if (!log.ok) { fail(-1, log.reason); return }
      if (!log.data.rows.length) return
      const names = [...new Set(log.data.rows.map((r) => `#${r.referenceNo}`))]
      const { data: refusedOrders } = await db.from('order_tracking').select('id, order_name, flexship_status, flexship_refused_reason').in('order_name', names)
      for (const o of (refusedOrders ?? []) as Pick<OrderRow, 'id' | 'order_name' | 'flexship_status' | 'flexship_refused_reason'>[]) {
        const r = log.data.rows.find((x) => `#${x.referenceNo}` === o.order_name)!
        if (o.flexship_status || o.flexship_refused_reason === r.reason) continue
        await db.from('order_tracking').update({ flexship_refused_reason: r.reason, flexship_read_at: now.toISOString(), updated_at: now.toISOString() }).eq('id', o.id)
        await insertEvents(db, [{ order_tracking_id: o.id, at: r.at && r.at < now.toISOString() ? r.at : now.toISOString(), source: 'flexship', kind: 'refused', raw_label: r.reason }])
        s.refused++
      }
    } catch (e) {
      stopOn(-1, e)
    }
  }

  // (a) + (c) One order: its Delivery Order row, then its tracking page. 'stop' = stop the run.
  const readOne = async (o: OrderRow, at: number): Promise<'next' | 'stop'> => {
    const ref = o.order_name.replace(/^#/, '')
    let patch: Partial<OrderRow> = {}
    const events: Parameters<typeof insertEvents>[1] = []
    // Sent by hand (Office): Flexship never ships it, so only its Shopify tracking number is read.
    const byHand = sentByHand(o)
    const shipped = byHand || (o.tracking_no && flexshipRank(o.flexship_status) >= flexshipRank('Stock Out'))
    if (!shipped) {
      const found = await reader.findOrder(ref)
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
      events.push(...a.events.map((e) => ({ order_tracking_id: o.id, at: e.at, source: 'flexship' as const, kind: e.kind })))
    } else {
      patch.flexship_read_at = now.toISOString()
    }
    // (Also when this read is what showed it: Flexship says Insufficient Stock, Shopify has the number.)
    const trackingNo = byHand || sentByHand({ ...o, ...patch }) ? o.shopify_tracking_no : patch.tracking_no ?? o.tracking_no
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
      }
    }
    await db.from('order_tracking').update({ ...patch, updated_at: now.toISOString() }).eq('id', o.id)
    await insertEvents(db, events)
    s.ordersRead++
    return 'next'
  }

  const logRead = errorLog()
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
    await Promise.all([logRead, ...Array.from({ length: Math.max(1, concurrency) }, worker)])
  } catch (e) {
    stopOn(Infinity, e) // the due query itself
    await logRead
  } finally {
    await reader.signOut()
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
  if (reader.timeouts) s.timeouts = reader.timeouts
  if (reader.slowest) s.slowest = { route: reader.slowest.route, ms: reader.slowest.ms }
}

// ── 3. Stage, due time, cases ───────────────────────────────────────────────────────────────

async function openCase(db: Db, o: OrderRow, type: TrackerCaseType, summary: string, now: Date): Promise<CaseRow | null> {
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

    const expected = expectedCases(o, now, t)
    const open = casesByOrder.get(o.id) ?? []
    const hold = !!opts.holdCases && !o.shopify_cancelled
    for (const e of hold ? [] : expected) {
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
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────

function shopifyConfigured() {
  return !!(process.env.SHOPIFY_STORE_DOMAIN && process.env.SHOPIFY_ADMIN_TOKEN)
}

export async function runOrderTracker(kind: RunKind, deps: SyncDeps = {}): Promise<SyncSummary> {
  const db = deps.db ?? createAdminClient()
  const clock = deps.now ?? (() => new Date())
  const started = Date.now()
  const budget = deps.budgetMs ?? 50_000
  const now = clock()

  const summary: SyncSummary = {
    runId: null,
    shopify: { read: false, pages: 0, tracked: 0, skipped: {}, ended: 0 },
    flexship: { connected: false, ok: true, ordersRead: 0, requests: 0, refused: 0 },
    recompute: { orders: 0, stageChanges: 0, casesOpened: 0, casesAutoResolved: 0, alerts: 0 },
  }

  // One run at a time (cron + a button press can overlap).
  const { data: running } = await db.from('order_tracker_runs').select('id')
    .in('kind', ['sync', 'refresh']).is('finished_at', null)
    .gte('started_at', new Date(now.getTime() - 70_000).toISOString()).limit(1)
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

    const makeReader = deps.flexship === undefined ? (flexshipConfigured() ? () => new FlexshipClient() : null) : deps.flexship
    phase = 'flexship'
    if (makeReader) {
      summary.flexship.connected = true
      await flexshipPass(db, makeReader(), now, started + budget - 10_000, kind === 'refresh' ? 2 * 60_000 : 25 * 60_000, summary.flexship, deps.flexshipConcurrency ?? flexshipConcurrency())
      if (summary.flexship.error) console.error('[order-tracker] Flexship read failed:', summary.flexship.error)
    } else {
      summary.flexship.ok = false
    }

    phase = 'recompute'
    const targets = await loadTargets(db)
    // Never open "not shipped" style cases while Flexship reads are failing (or not connected).
    await recomputeOrders(db, clock(), targets, summary.recompute, undefined, { holdCases: !summary.flexship.ok })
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
        summary: { shopify: summary.shopify, flexship: summary.flexship, recompute: summary.recompute },
      }).eq('id', summary.runId)
    }
  }
  return summary
}
