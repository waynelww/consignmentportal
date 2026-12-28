// How a CS reply draft carries the GDEX consignment note: a draft fact (label GDEX_CN_FACT, value =
// the CN). The checker reads it to allow GDEX's name + the CN + the pickup date; Approve reads it to
// attach the PDF to the Gmail draft. No cs_drafts column is needed.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DraftFact } from '@/lib/cs/types'
import type { MailAttachment } from '@/lib/cs/mime'
import { fmtDay, mytDow } from '@/lib/orders/time'
import { pdfBytes, pdfFileName, type GdexPickup } from './pickups'

export const GDEX_CN_FACT = 'GDEX consignment note (attached)'
export const GDEX_DATE_FACT = 'GDEX pickup date'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** "2026-12-30" → "Wed, 30 Dec" (Malaysia time). */
export function pickupDayText(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00+08:00`)
  return `${WEEKDAYS[mytDow(d)]}, ${fmtDay(d)}`
}

export const gdexCnFromFacts = (facts: DraftFact[] | null | undefined): string | null =>
  (facts ?? []).find((f) => f.label === GDEX_CN_FACT)?.value?.trim() || null

async function pickupByCn(db: SupabaseClient, cn: string): Promise<GdexPickup | null> {
  const { data } = await db.from('gdex_pickups').select('*').eq('consignment_no', cn).maybeSingle()
  return (data as GdexPickup | null) ?? null
}

export interface GdexCheckExtras { carrier: string; trackingNo: string; facts: string[]; promises: string[]; text: string }

/** What the checker must allow for a GDEX reply draft (null when the draft has no consignment note). */
export async function gdexCheckExtras(db: SupabaseClient, facts: DraftFact[] | null | undefined): Promise<GdexCheckExtras | null> {
  const cn = gdexCnFromFacts(facts)
  if (!cn) return null
  const p = await pickupByCn(db, cn)
  if (!p || p.status === 'cancelled') return null
  const day = p.pickup_date ? pickupDayText(p.pickup_date) : null
  return {
    carrier: 'GDEX',
    trackingNo: cn,
    facts: [
      `GDEX return pickup booked${day ? ` for ${day}` : ''}; consignment note ${cn} is attached to this email`,
      'The customer packs the socks unused in the original packaging and sticks the consignment note on the parcel or hands it to the GDEX rider',
    ],
    promises: ['GDEX pickup booked: the rider collects the parcel on the pickup date'],
    text: day ? `GDEX pickup date ${day}` : '',
  }
}

/** The PDF to attach on Approve. Throws when the draft names a CN whose PDF is missing. */
export async function gdexAttachments(db: SupabaseClient, facts: DraftFact[] | null | undefined): Promise<MailAttachment[]> {
  const cn = gdexCnFromFacts(facts)
  if (!cn) return []
  const p = await pickupByCn(db, cn)
  if (!p) throw new Error(`GDEX pickup ${cn} not found`)
  if (p.status === 'cancelled') throw new Error(`GDEX pickup ${cn} was cancelled: make a new reply`)
  const data = await pdfBytes(db, p)
  if (!data) throw new Error(`the consignment note PDF for ${cn} is missing: press "Get consignment note" on the GDEX card`)
  return [{ filename: pdfFileName(cn), mimeType: 'application/pdf', data }]
}
