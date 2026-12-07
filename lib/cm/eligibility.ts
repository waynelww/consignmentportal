// Which products may be Central Market stock. Mirrors public.cm_is_eligible in
// supabase/migrations/20261208_central_market.sql: collab products (Luwis / We Want
// Jam / WWJ), Special Patches Series and the Patches SKU are never sold on CM.
import { seriesOf } from '@/lib/pos/catalog'
import { isCollabProductTitle } from '@/lib/shopify/catalogue-source'

export function isCmEligible(name: string | null | undefined, sku: string | null | undefined): boolean {
  if (isCollabProductTitle(name)) return false
  if (/^special patches series$/i.test(seriesOf(name ?? ''))) return false
  if ((sku ?? '').trim().toUpperCase() === 'PATCHES') return false
  return true
}
