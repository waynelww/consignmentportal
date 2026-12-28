import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { loadCmZones } from '@/lib/cm/catalog'
import { isCmEligible } from '@/lib/cm/eligibility'
import { fetchAll } from '@/lib/cm/fetch-all'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'
import { loadOpeningStatus } from '@/lib/cm/opening-db'
import { isLineCounted, openingGroupOf } from '@/lib/cm/opening'

interface DraftLine {
  product_id: string; display: number | null; back: number | null
  counted_by_staff: string | null; counted_by_user: string | null; counted_at: string | null; updated_at: string
  confirmed_at: string | null; prev_display: number | null; prev_back: number | null; prev_total: number | null
}

/**
 * Go-live opening count (admins only; PTs never see this): every eligible zone row (listed or
 * not), the PT draft in progress on the till (who, how many), and after the confirm who did it and
 * the opening count against the XCMS quantity it replaced (the 'opening' adjustments), with a CSV.
 */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  try {
    const [settings, allZones] = await Promise.all([
      db.from('cm_settings').select('location_id, baseline_at').eq('id', 1).single(),
      loadCmZones(db),
    ])
    const zones = allZones.filter((z) => isCmEligible(z.name, z.sku))
    if (settings.error) return dbError(settings.error)

    const levels = await fetchAll<{ product_id: string; quantity: number }>((a, b) =>
      db.from('location_stock')
        .select('product_id, quantity')
        .eq('location_id', settings.data.location_id)
        .order('product_id')
        .range(a, b))
    const total = new Map(levels.map((l) => [l.product_id, Number(l.quantity)]))

    // The draft lines PTs typed on the till (kept after the confirm as the record).
    const [draftRes, status] = await Promise.all([
      db.from('cm_opening_draft_lines')
        .select('product_id, display, back, counted_by_staff, counted_by_user, counted_at, updated_at, confirmed_at, prev_display, prev_back, prev_total'),
      loadOpeningStatus(db),
    ])
    if (draftRes.error) return dbError(draftRes.error)
    const draft = (draftRes.data ?? []) as DraftLine[]
    const byId = new Map(draft.map((d) => [d.product_id, d]))
    const staffIds = [...new Set(draft.map((d) => d.counted_by_staff).filter((x): x is string => Boolean(x)))]
    const userIds = [...new Set(draft.map((d) => d.counted_by_user).filter((x): x is string => Boolean(x)))]
    const [staffRes, userRes] = await Promise.all([
      staffIds.length ? db.from('cm_staff').select('id, name').in('id', staffIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
      userIds.length ? db.from('profiles').select('id, full_name').in('id', userIds) : Promise.resolve({ data: [] as { id: string; full_name: string | null }[] }),
    ])
    const who = new Map<string, string>()
    for (const r of (staffRes.data ?? []) as { id: string; name: string }[]) who.set(r.id, r.name)
    for (const r of (userRes.data ?? []) as { id: string; full_name: string | null }[]) who.set(r.id, r.full_name || 'Admin')
    const counter = (d: DraftLine | undefined) => (d ? who.get(d.counted_by_staff ?? '') ?? who.get(d.counted_by_user ?? '') ?? null : null)

    const live = settings.data.baseline_at != null
    const rows = zones.map((z) => {
      const d = byId.get(z.product_id)
      return {
        product_id: z.product_id,
        sku: z.sku,
        name: z.name,
        category: z.category,
        group: openingGroupOf(z.name, z.category),
        on_list: z.active,
        xcms_qty: total.get(z.product_id) ?? 0,
        display: z.display,
        back: z.back,
        // What PTs typed on the till (before the confirm), or what was confirmed (after).
        pt_display: d?.display ?? null,
        pt_back: d?.back ?? null,
        counted_by: counter(d),
        counted_at: d?.counted_at ?? null,
        // After the confirm: XCMS's figures it replaced (the 'opening' adjustment).
        prev_display: d?.confirmed_at ? d.prev_display : null,
        prev_back: d?.confirmed_at ? d.prev_back : null,
        prev_total: d?.confirmed_at ? d.prev_total : null,
        difference: d?.confirmed_at && d.prev_total != null && d.display != null && d.back != null ? d.display + d.back - d.prev_total : null,
      }
    })

    // The PT draft in progress: how many listed SKUs are counted, and by whom.
    const listed = rows.filter((r) => r.on_list)
    const countedRows = listed.filter((r) => isLineCounted({ display: r.pt_display, back: r.pt_back }))
    const byWho = new Map<string, number>()
    for (const r of countedRows) if (r.counted_by) byWho.set(r.counted_by, (byWho.get(r.counted_by) ?? 0) + 1)
    const lastAt = draft.reduce<string | null>((m, d) => (!m || d.updated_at > m ? d.updated_at : m), null)
    const draftSummary = {
      counted: countedRows.length,
      total: listed.length,
      started: draft.length > 0,
      last_saved_at: lastAt,
      by: [...byWho.entries()].map(([name, skus]) => ({ name, skus })).sort((a, b) => b.skus - a.skus),
    }

    const params = request.nextUrl.searchParams
    if (wantsCsv(params)) {
      if (live) {
        const confirmedRows = rows.filter((r) => r.prev_total != null)
        return csvDownload('cm-opening-vs-previous',
          ['sku', 'name', 'group', 'previous_xcms_display', 'previous_xcms_back', 'previous_xcms_total',
            'opening_display', 'opening_back', 'opening_total', 'difference', 'counted_by', 'counted_at', 'confirmed_by', 'confirmed_at'],
          confirmedRows.map((r) => [r.sku, r.name, r.group, r.prev_display, r.prev_back, r.prev_total,
            r.pt_display, r.pt_back, (r.pt_display ?? 0) + (r.pt_back ?? 0), r.difference, r.counted_by, r.counted_at,
            status.by_name, status.baseline_at]))
      }
      return csvDownload('cm-opening-count',
        ['sku', 'name', 'category', 'on_list', 'xcms_qty', 'display', 'back', 'pt_display', 'pt_back', 'counted_by', 'counted_at'],
        rows.map((r) => [r.sku, r.name, r.category, r.on_list, r.xcms_qty, r.display, r.back, r.pt_display, r.pt_back, r.counted_by, r.counted_at]))
    }
    return json({
      live,
      baseline_at: settings.data.baseline_at,
      confirmed: live ? { at: settings.data.baseline_at, by_name: status.by_name } : null,
      draft: draftSummary,
      rows,
    })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}

const OpeningSchema = z.object({
  rows: z.array(z.object({
    product_id: z.uuid(),
    display: z.number().int().min(0).max(999_999),
    back: z.number().int().min(0).max(999_999),
  })).min(1, 'Count every SKU on the list'),
})

/** Confirms the go-live opening count. The SQL refuses it once baseline_at is set. */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth

  const body = await readBody(request, OpeningSchema)
  if ('error' in body) return body.error
  const rows = body.data.rows

  if (new Set(rows.map((r) => r.product_id)).size !== rows.length) {
    return apiError('Each SKU can appear only once in the count', 400)
  }

  try {
    // Already confirmed: say so before the coverage check, so the message is the real reason.
    const settings = await db.from('cm_settings').select('baseline_at').eq('id', 1).single()
    if (settings.error) return dbError(settings.error)
    if (settings.data.baseline_at) return apiError('The go-live opening count is already confirmed.', 409)

    const onList = (await loadCmZones(db)).filter((z) => z.active).map((z) => z.product_id)
    const counted = new Set(rows.map((r) => r.product_id))
    const missing = onList.filter((id) => !counted.has(id)).length
    if (missing > 0) return apiError(`${missing} SKU${missing === 1 ? '' : 's'} on the list ${missing === 1 ? 'has' : 'have'} no count yet`, 400)

    const { data, error } = await db.rpc('cm_confirm_opening', { p_actor: user.id, p_rows: rows })
    if (error) return dbError(error)
    return json(data ?? { ok: true })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
