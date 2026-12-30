// Server side of the till opening count. Reads one kiosk's list (real or sandbox) and its draft.
// `kiosk` is always cm_kiosks.id.
// The PT view is built here and carries no XCMS quantity (see lib/cm/opening.ts).
import type { SupabaseClient } from '@supabase/supabase-js'
import { isCmEligible } from './eligibility'
import { cmWhenLabel } from './day'
import { countedOf, openingDetailOf, openingGroupOf, sortOpeningLines, typedOf, type OpeningPtLine, type OpeningPtView } from './opening'

interface ZoneRow { product_id: string; active: boolean; products: { sku: string; name: string; category: string | null; is_active: boolean } | null }
interface DraftRow {
  product_id: string; display: number | null; back: number | null
  counted_by_staff: string | null; counted_by_user?: string | null; counted_at: string | null; updated_at: string
}

export interface OpeningStatus {
  baseline_at: string | null
  by_name: string | null
  test_baseline_at: string | null
  test_by_name: string | null
}

/** Who confirmed (real and test). Names only; no figures. */
export async function loadOpeningStatus(db: SupabaseClient, kiosk: string): Promise<OpeningStatus> {
  const { data, error } = await db.from('cm_kiosks')
    .select('baseline_at, baseline_by_staff, baseline_by_user, test_baseline_at, test_baseline_by_staff').eq('id', kiosk).single()
  if (error) throw new Error(error.message)
  const s = data as { baseline_at: string | null; baseline_by_staff: string | null; baseline_by_user: string | null; test_baseline_at: string | null; test_baseline_by_staff: string | null }
  const staffIds = [s.baseline_by_staff, s.test_baseline_by_staff].filter((x): x is string => Boolean(x))
  const names = await staffNames(db, staffIds)
  let adminName: string | null = null
  if (s.baseline_by_user) {
    const { data: p } = await db.from('profiles').select('full_name').eq('id', s.baseline_by_user).maybeSingle()
    adminName = ((p as { full_name: string | null } | null)?.full_name ?? null) || 'an admin'
  }
  return {
    baseline_at: s.baseline_at,
    by_name: s.baseline_at ? (s.baseline_by_staff ? names.get(s.baseline_by_staff) ?? 'a PT' : adminName ?? 'an admin') : null,
    test_baseline_at: s.test_baseline_at,
    test_by_name: s.test_baseline_at ? (s.test_baseline_by_staff ? names.get(s.test_baseline_by_staff) ?? 'a PT' : 'a PT') : null,
  }
}

async function staffNames(db: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const uniq = [...new Set(ids)]
  if (uniq.length === 0) return out
  const { data } = await db.from('cm_staff').select('id, name').in('id', uniq)
  for (const r of (data ?? []) as { id: string; name: string }[]) out.set(r.id, r.name)
  return out
}

/** The SKUs on the list (active, eligible), with name/group. No quantities are selected. */
export async function loadOpeningList(db: SupabaseClient, test: boolean, kiosk: string) {
  const { data, error } = await db.from(test ? 'cm_test_stock_zones' : 'cm_stock_zones')
    .select('product_id, active, products(sku, name, category, is_active)')
    .eq('kiosk_id', kiosk)
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as ZoneRow[])
    .filter((z) => z.products && z.active && z.products.is_active && isCmEligible(z.products.name, z.products.sku))
    .map((z) => ({
      product_id: z.product_id,
      sku: z.products!.sku,
      name: z.products!.name,
      category: z.products!.category ?? '',
    }))
}

export async function loadOpeningDraft(db: SupabaseClient, test: boolean, kiosk: string): Promise<DraftRow[]> {
  const { data, error } = await db.from(test ? 'cm_test_opening_draft_lines' : 'cm_opening_draft_lines')
    .select('product_id, display, back, counted_by_staff, counted_at, updated_at')
    .eq('kiosk_id', kiosk)
  if (error) throw new Error(error.message)
  return (data ?? []) as DraftRow[]
}

/** Everything the till's count screen needs, blind. */
export async function loadOpeningPtView(db: SupabaseClient, test: boolean, kiosk: string): Promise<OpeningPtView> {
  const [list, draft, status] = await Promise.all([loadOpeningList(db, test, kiosk), loadOpeningDraft(db, test, kiosk), loadOpeningStatus(db, kiosk)])
  const byId = new Map(draft.map((d) => [d.product_id, d]))
  const names = await staffNames(db, draft.map((d) => d.counted_by_staff).filter((x): x is string => Boolean(x)))
  const lines: OpeningPtLine[] = sortOpeningLines(list.map((p) => {
    const d = byId.get(p.product_id)
    return {
      product_id: p.product_id,
      sku: p.sku,
      name: p.name,
      detail: openingDetailOf(p.name),
      group: openingGroupOf(p.name, p.category),
      typed_display: d?.display ?? null,
      typed_back: d?.back ?? null,
      counted_by_name: d?.counted_by_staff ? names.get(d.counted_by_staff) ?? null : null,
      counted_at: d?.counted_at ?? null,
    }
  }))
  const savedAt = draft.reduce<string | null>((m, d) => (!m || d.updated_at > m ? d.updated_at : m), null)
  const at = test ? status.test_baseline_at : status.baseline_at
  const by = test ? status.test_by_name : status.by_name
  return {
    mode: test ? 'test' : 'real',
    confirmed: at ? { at, by_name: by ?? 'someone' } : null,
    lines,
    total_skus: lines.length,
    counted_skus: countedOf(lines.map(typedOf)),
    saved_at: savedAt,
  }
}

export function openingWhenLabel(at: string): string {
  return cmWhenLabel(new Date(at))
}
