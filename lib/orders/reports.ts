// Daily 9am digest and Monday 9am weekly report (team only), plus the dashboard data.
import { csDigestSection } from '@/lib/cs/digest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { emailTeam, type SendEmail } from '@/lib/notify'
import { sendTeamEmail } from '@/lib/email/send-email'
import { computeMetrics, type TrackerMetrics } from './metrics'
import { computeStage, expectedCases } from './stages'
import { loadTargets } from './targets'
import { fmtDay, fmtDayTime, fmtDuration, mytDayStart, mytDow } from './time'
import { loadNotResolving } from './chase'
import { loadOrderFacts } from './facts'
import { parseSkuText } from '@/lib/flexship/parse'
import { CASE_TYPE_LABELS, CHANNEL_LABELS, CHANNELS, channelOf, OPEN_CASE_STATUSES } from './types'
import type { CaseRow, Channel, OrderRow, Stage, Targets } from './types'

export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/+$/, '')

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export interface NeedsActionItem {
  case: CaseRow
  stage: Stage | null
  lateMs: number
  promisedOverdue: boolean
  /** The order's sales channel: web / tiktok / shopee (web when the case has no order). */
  channel: string
}

/** How late an open case's order is right now (0 when the case is not about time). */
export function caseLateMs(c: CaseRow, o: OrderRow | undefined, now: Date, t: Targets): number {
  if (!o) return 0
  // The case is open already: the courier-read gate is only for opening.
  const e = expectedCases({ ...o, courier_read: true }, now, t).find((x) => x.type === c.type)
  return e?.lateMs ?? 0
}

export async function loadOpenCases(db: SupabaseClient, now: Date, t: Targets): Promise<NeedsActionItem[]> {
  const { data: cases } = await db.from('cases').select('*').in('status', OPEN_CASE_STATUSES).order('opened_at', { ascending: true }).limit(500)
  const list = (cases ?? []) as CaseRow[]
  const ids = [...new Set(list.map((c) => c.order_tracking_id).filter(Boolean))] as string[]
  const orders = new Map<string, OrderRow>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('order_tracking').select('*').in('id', ids.slice(i, i + 200))
    for (const o of (data ?? []) as OrderRow[]) orders.set(o.id, o)
  }
  return list.map((c) => {
    const o = c.order_tracking_id ? orders.get(c.order_tracking_id) : undefined
    return {
      case: c,
      stage: o ? computeStage(o, now, t) : null,
      lateMs: caseLateMs(c, o, now, t),
      promisedOverdue: !!c.promised_update_at && new Date(c.promised_update_at).getTime() < now.getTime(),
      channel: o?.channel ?? 'web',
    }
  })
}

async function loadWindow(db: SupabaseClient, from: Date) {
  const orders: OrderRow[] = []
  for (let i = 0; ; i += 1000) {
    const { data } = await db.from('order_tracking').select('*').gte('paid_at', from.toISOString()).order('paid_at').range(i, i + 999)
    orders.push(...((data ?? []) as OrderRow[]))
    if (!data || data.length < 1000) break
  }
  const { data: cases } = await db.from('cases').select('*').or(`opened_at.gte.${from.toISOString()},resolved_at.gte.${from.toISOString()},status.in.(open,acknowledged)`).limit(5000)
  return { orders, cases: (cases ?? []) as CaseRow[] }
}

export async function loadMetrics(db: SupabaseClient, from: Date, to: Date, now: Date, t: Targets): Promise<TrackerMetrics> {
  const { orders, cases } = await loadWindow(db, from)
  return computeMetrics(orders, cases, from, to, now, t)
}

const pctText = (n: number | null) => (n === null ? '–' : `${n}%`)
const durText = (ms: number | null) => (ms === null ? '–' : fmtDuration(ms))

/** Monday 00:00 MYT of the week before `now`, and of `now`'s week. */
export function lastWeekRange(now: Date): { from: Date; to: Date } {
  const dow = mytDow(now) // 0 Sunday … 6 Saturday
  const thisMonday = mytDayStart(now) - ((dow + 6) % 7) * 86400_000
  return { from: new Date(thisMonday - 7 * 86400_000), to: new Date(thisMonday) }
}

/**
 * "Stuck on stock": open Insufficient Stock cases by Seller SKU (from the Delivery Order row),
 * most orders first, with the oldest order date per SKU. Orders whose SKUs were not read yet
 * count under "SKU not read".
 */
export async function loadStuckOnStock(db: SupabaseClient): Promise<{ sku: string; orders: number; qty: number; oldest: string | null }[]> {
  const { data: cases } = await db.from('cases').select('order_tracking_id').eq('type', 'insufficient_stock').in('status', OPEN_CASE_STATUSES).not('order_tracking_id', 'is', null)
  const ids = [...new Set(((cases ?? []) as { order_tracking_id: string }[]).map((c) => c.order_tracking_id))]
  if (!ids.length) return []
  const facts = await loadOrderFacts(db, ids)
  const paid = new Map<string, string | null>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('order_tracking').select('id, paid_at, placed_at').in('id', ids.slice(i, i + 200))
    for (const o of (data ?? []) as { id: string; paid_at: string | null; placed_at: string | null }[]) paid.set(o.id, o.paid_at ?? o.placed_at)
  }
  const by = new Map<string, { sku: string; orders: number; qty: number; oldest: string | null }>()
  for (const id of ids) {
    const lines = parseSkuText(facts.get(id)?.skus)
    for (const l of lines.length ? lines : [{ sku: 'SKU not read', qty: 0 }]) {
      const r = by.get(l.sku) ?? { sku: l.sku, orders: 0, qty: 0, oldest: null }
      r.orders++
      r.qty += l.qty
      const p = paid.get(id) ?? null
      if (p && (!r.oldest || p < r.oldest)) r.oldest = p
      by.set(l.sku, r)
    }
  }
  return [...by.values()].sort((a, b) => b.orders - a.orders || (a.oldest ?? '').localeCompare(b.oldest ?? ''))
}

// ── Email bodies ────────────────────────────────────────────────────────────────────────────

export type NotResolving = Awaited<ReturnType<typeof loadNotResolving>>

/** Open cases per sales channel: "Web 3 · TikTok 1 · Shopee 0". */
export function openByChannel(items: NeedsActionItem[]): Record<Channel, number> {
  const out: Record<Channel, number> = { web: 0, tiktok: 0, shopee: 0 }
  for (const it of items) out[channelOf(it.channel)]++
  return out
}
const channelCounts = (c: Record<Channel, number>) => CHANNELS.map((k) => `${CHANNEL_LABELS[k]} ${c[k]}`).join(' · ')

export function digestEmail(items: NeedsActionItem[], now: Date, notResolving: NotResolving = [], csHtml = ''): { subject: string; bodyHtml: string; caseIds: string[] } {
  // Top of the digest: Flexship chased (and followed up) and still stuck 24 h on.
  const stuckCs = notResolving.length ? `
    <h3 style="margin:0 0 6px;font-size:16px;color:#b91c1c;">Flexship not resolving (${notResolving.length})</h3>
    <p style="margin:0 0 6px;font-size:13px;color:#666;">Chased, followed up, still stuck 24 h after the first chase. Still stuck: CS.</p>
    <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
      ${notResolving.map((r) => `
      <tr>
        <td style="padding:6px 0;border-top:1px solid #eee;font-size:14px;"><a href="${APP_URL}/admin/orders/${encodeURIComponent(r.orderName.replace(/^#/, ''))}" style="color:#111;font-weight:600;">${esc(r.orderName)}</a> <span style="color:#888;">${esc(r.caseNo)} · ${esc(r.stuckAt)}</span></td>
        <td style="padding:6px 0;border-top:1px solid #eee;font-size:14px;color:#b91c1c;text-align:right;">chased ${r.times}× since ${esc(fmtDayTime(r.firstChaseAt))}${r.followedUp ? ', followed up' : ''}</td>
      </tr>`).join('')}
    </table>` : ''
  const groups = new Map<string, NeedsActionItem[]>()
  for (const it of items) groups.set(it.case.type, [...(groups.get(it.case.type) ?? []), it])
  const sections = [...groups.entries()].map(([type, list]) => `
    <h3 style="margin:20px 0 6px;font-size:16px;color:#111;">${esc(CASE_TYPE_LABELS[type as keyof typeof CASE_TYPE_LABELS] ?? type)} (${list.length})</h3>
    <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
      ${list.map((it) => `
      <tr>
        <td style="padding:6px 0;border-top:1px solid #eee;font-size:14px;"><a href="${APP_URL}/admin/orders/${encodeURIComponent((it.case.order_name ?? '').replace(/^#/, ''))}" style="color:#111;font-weight:600;">${esc(it.case.order_name ?? it.case.case_no)}</a> <span style="color:#888;">${esc(it.case.case_no)}</span></td>
        <td style="padding:6px 0;border-top:1px solid #eee;font-size:14px;color:${it.lateMs > 0 ? '#b91c1c' : '#666'};text-align:right;">${it.lateMs > 0 ? `${esc(fmtDuration(it.lateMs))} late` : `open ${esc(fmtDuration(now.getTime() - new Date(it.case.opened_at).getTime()))}`}</td>
      </tr>`).join('')}
    </table>`).join('')
  const bodyHtml = `
    <h2 style="margin:0 0 6px;font-size:20px;color:#111;">Order tracker: ${items.length} open case${items.length === 1 ? '' : 's'}</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#666;" data-channels="1">By channel: ${esc(channelCounts(openByChannel(items)))}</p>
    ${stuckCs}
    <p style="margin:${stuckCs ? '20px' : '0'} 0 12px;font-size:15px;color:#333;">${items.length ? 'Oldest first, grouped by type.' : 'Nothing needs action today.'}</p>
    ${sections}
    <a href="${APP_URL}/admin/orders" style="display:inline-block;margin-top:20px;padding:12px 28px;background:#000;color:#D4AC3A;font-size:14px;font-weight:bold;text-decoration:none;border-radius:4px;">Open Orders</a>
    ${csHtml}`
  return { subject: `Orders: ${items.length} open case${items.length === 1 ? '' : 's'} · ${fmtDay(now)}`, bodyHtml, caseIds: items.map((i) => i.case.id) }
}

export function weeklyEmail(m: TrackerMetrics, from: Date, to: Date, openNow?: Record<Channel, number>): { subject: string; bodyHtml: string } {
  const row = (l: string, v: string) => `<tr><td style="padding:6px 0;font-size:14px;color:#666;">${l}</td><td style="padding:6px 0;font-size:14px;color:#111;font-weight:600;text-align:right;">${v}</td></tr>`
  const range = `${fmtDay(from)} – ${fmtDay(new Date(to.getTime() - 1))}`
  const bodyHtml = `
    <h2 style="margin:0 0 16px;font-size:20px;color:#111;">Orders last week (${esc(range)})</h2>
    <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
      ${row('Orders paid', String(m.orders))}
      ${row('… by channel', esc(channelCounts(m.ordersByChannel)))}
      ${row('Shipped on time (label within target)', `${pctText(m.shippedOnTimePct)} of ${m.shippedCounted}`)}
      ${row('Average order → label', durText(m.avgOrderToLabelMs))}
      ${row('Delivered on time', `${pctText(m.deliveredOnTimePct)} of ${m.deliveredCounted}`)}
      ${row('Average order → delivered', durText(m.avgOrderToDeliveredMs))}
      ${row('Cases opened', String(m.casesOpened))}
      ${row('Cases resolved', String(m.casesResolved))}
      ${row('Average time to resolve', durText(m.avgResolveMs))}
      ${row('Open now', String(m.openCases))}
      ${openNow ? row('… open by channel', esc(channelCounts(openNow))) : ''}
    </table>
    <a href="${APP_URL}/admin/orders" style="display:inline-block;margin-top:20px;padding:12px 28px;background:#000;color:#D4AC3A;font-size:14px;font-weight:bold;text-decoration:none;border-radius:4px;">Open Orders</a>`
  return { subject: `Orders weekly report · ${range}`, bodyHtml }
}

/** Sends the daily digest or the weekly report, and logs it in order_tracker_runs. */
export async function runReport(
  kind: 'daily' | 'weekly',
  deps: { db?: SupabaseClient; now?: Date; send?: SendEmail } = {},
): Promise<{ ok: boolean; sentTo: number; cases?: number; error?: string }> {
  const db = deps.db ?? createAdminClient()
  const now = deps.now ?? new Date()
  const send = deps.send ?? sendTeamEmail
  const t = await loadTargets(db)
  const { data: run } = await db.from('order_tracker_runs').insert({ kind: kind === 'daily' ? 'daily_digest' : 'weekly_report', started_at: now.toISOString() }).select('id').single()
  let result: { ok: boolean; sentTo: number; cases?: number; error?: string }
  if (kind === 'daily') {
    const items = await loadOpenCases(db, now, t)
    const notResolving = await loadNotResolving(db).catch(() => [] as NotResolving)
    // Customer service (email): needs a person / overdue / auto-sent (order no + topic only).
    const csHtml = await csDigestSection(db, now).catch(() => '')
    const mail = digestEmail(items, now, notResolving, csHtml)
    const r = await emailTeam(db, mail, send, now)
    result = { ...r, cases: items.length }
  } else {
    const { from, to } = lastWeekRange(now)
    const m = await loadMetrics(db, from, to, now, t)
    const open = await loadOpenCases(db, now, t).catch(() => null)
    const mail = weeklyEmail(m, from, to, open ? openByChannel(open) : undefined)
    result = await emailTeam(db, { ...mail, caseIds: [] }, send, now)
  }
  if (run) {
    await db.from('order_tracker_runs').update({ finished_at: new Date().toISOString(), ok: result.ok, summary: result }).eq('id', (run as { id: string }).id)
  }
  return result
}
