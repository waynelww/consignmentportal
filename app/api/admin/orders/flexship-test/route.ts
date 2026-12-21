/**
 * POST /api/admin/orders/flexship-test (super_admin only)
 * Signs in to Flexship (and proves the session is kept), looks up one known order on the Delivery
 * Order page, reads the error log of the newest order not in Flexship and one tracking page, signs out, and reports what it found:
 * counts, column names and statuses only. No customer details, no password.
 *
 * It also saves a REDACTED structure snapshot of that order's Delivery Order page to
 * order_tracker_runs.summary.snapshot (header texts, cell class names, link addresses with numbers
 * replaced by N; no customer text), plus summary.sign_in (routes and yes/no only), so the reader
 * can be tuned from it. Read-only: sign-in, GET pages, sign-out.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { FlexshipClient } from '@/lib/flexship/client'
import { flexshipConfigured, redactSecrets, scrubSecrets, shopifyNumericId } from '@/lib/flexship/config'
import { errorLogVerdict, pageSnapshot, parseOrderList, pickOrderRow, type PageSnapshot } from '@/lib/flexship/parse'

export const maxDuration = 60

/** The order to look up: the newest one Flexship has known, else the newest real paid order. */
async function knownOrder(db: SupabaseClient): Promise<string | null> {
  const pick = async (inFlexship: boolean) => {
    let q = db.from('order_tracking').select('order_name').eq('is_test', false).eq('shopify_cancelled', false)
    if (inFlexship) q = q.not('flexship_status', 'is', null)
    const { data } = await q.order('paid_at', { ascending: false }).limit(1)
    return ((data ?? []) as { order_name: string }[])[0]?.order_name ?? null
  }
  return (await pick(true)) ?? (await pick(false))
}

export async function POST() {
  const auth = await requireOrdersAdmin({ superAdminOnly: true })
  if ('error' in auth) return auth.error
  const started = new Date()
  const { data: run } = await auth.db.from('order_tracker_runs').insert({ kind: 'flexship_test', started_at: started.toISOString() }).select('id').single()
  const steps: { step: string; ok: boolean; detail: string }[] = []
  let ok = false
  let snapshot: PageSnapshot | null = null
  let signIn: Record<string, unknown> | null = null
  if (!flexshipConfigured()) {
    steps.push({ step: 'Sign in', ok: false, detail: 'Flexship not connected: FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD are not set in Vercel' })
  } else {
    // Same 60 s function limit as the run: stop reading at 50 s so the result is still saved.
    const client = new FlexshipClient(undefined, undefined, { deadline: started.getTime() + 50_000 })
    try {
      try {
        await client.signIn()
        steps.push({ step: 'Sign in', ok: true, detail: 'Signed in (account page opened without going back to sign-in)' })
      } finally {
        signIn = { ...client.signInTrace }
      }

      const orderName = await knownOrder(auth.db)
      if (!orderName) steps.push({ step: 'Order list', ok: false, detail: 'No tracked order to look up yet (run Refresh now first)' })
      else {
        const page = await client.readOrderPage(orderName)
        snapshot = pageSnapshot(page.html, page.url)
        const parsed = parseOrderList(page.html)
        if (!parsed.ok) steps.push({ step: 'Order list', ok: false, detail: `${orderName}: ${parsed.reason}` })
        else {
          const row = pickOrderRow(parsed.data.rows, orderName)
          if (!row.ok) steps.push({ step: 'Order list', ok: false, detail: `${orderName}: ${row.reason}` })
          else if (!row.data) steps.push({ step: 'Order list', ok: true, detail: `${orderName}: not in Flexship yet (${parsed.data.columnsFound.length ? `columns found: ${parsed.data.columnsFound.join(', ')}` : 'no results table; the page says there are no orders'})` })
          else {
            const r = row.data
            steps.push({
              step: 'Order list', ok: !!r.status,
              detail: `${orderName}: ${parsed.data.rows.length} row(s); status ${r.status ?? `not recognised ("${r.statusText.slice(0, 30)}")`}; tracking no ${r.trackingNo ? 'found' : 'none'}; columns found: ${parsed.data.columnsFound.join(', ')}`,
            })
            if (r.trackingNo) {
              const tr = await client.readTracking(r.trackingNo)
              if (!tr.ok) steps.push({ step: 'Tracking page', ok: false, detail: tr.reason })
              else {
                const kinds = [...new Set(tr.data.scans.map((s) => s.kind).filter(Boolean))]
                steps.push({ step: 'Tracking page', ok: true, detail: `${tr.data.scans.length} scans (${kinds.join(', ') || 'none recognised'}); ${tr.data.unrecognised} label(s) not recognised` })
              }
            }
          }
        }
      }

      // The error log is read per order (filter_marketplace_order_id): the newest order not in Flexship.
      const { data: nf } = await auth.db.from('order_tracking').select('order_name, shopify_order_id').eq('is_test', false)
        .eq('shopify_cancelled', false).is('flexship_status', null).order('paid_at', { ascending: false }).limit(1)
      const target = ((nf ?? []) as { order_name: string; shopify_order_id: string }[])[0]
      const numericId = shopifyNumericId(target?.shopify_order_id)
      if (!target || !numericId) steps.push({ step: 'Error log', ok: true, detail: 'no order outside Flexship to look up' })
      else {
        const log = await client.readOrderErrorLog(numericId).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : String(e) }))
        if (!log.ok) steps.push({ step: 'Error log', ok: false, detail: `${target.order_name}: ${log.reason}` })
        else {
          const v = errorLogVerdict(log.data.rows)
          steps.push({ step: 'Error log', ok: true, detail: `${target.order_name}: ${log.data.rows.length} row(s)${v.posIgnored ? `, ${v.posIgnored} POS ignored` : ''}; ${v.reason ? `refused (${v.skus.length} SKU(s) not found)` : 'nothing refused'}; columns found: ${log.data.columnsFound.join(', ') || (log.data.noTable ? 'no table' : 'none (empty)')}` })
        }
      }
      ok = steps.every((s) => s.ok)
    } catch (e) {
      steps.push({ step: steps.length ? 'Read' : 'Sign in', ok: false, detail: redactSecrets(e instanceof Error ? e.message : String(e)) })
    } finally {
      await client.signOut()
      steps.push({ step: 'Sign out', ok: true, detail: `${client.requests} request(s) in total` })
    }
  }
  const firstFail = steps.find((s) => !s.ok)
  if (run) {
    // The snapshot holds no page text, but scrub the credentials anyway before storing it.
    const summary = JSON.parse(scrubSecrets(JSON.stringify({ steps, sign_in: signIn, snapshot })))
    await auth.db.from('order_tracker_runs').update({
      finished_at: new Date().toISOString(), ok, flexship_connected: flexshipConfigured(), flexship_ok: ok,
      flexship_error: firstFail ? redactSecrets(`${firstFail.step}: ${firstFail.detail}`) : null, summary,
    }).eq('id', (run as { id: string }).id)
  }
  return json({ ok, steps, snapshot_saved: !!snapshot })
}
