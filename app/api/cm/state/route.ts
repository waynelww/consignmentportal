import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmDevicePts } from '@/lib/cm/session'
import { cmBusinessDay } from '@/lib/cm/day'
import { sumRm } from '@/lib/cm/money'
import { loadOpeningDraft, loadOpeningList } from '@/lib/cm/opening-db'
import { countedOf } from '@/lib/cm/opening'

export const dynamic = 'force-dynamic'

// GET — everything the till home screen (/cm, /sunway) needs for its kiosk: who is signed in, the open shift,
// whether it is the first shift of the day, the last handover count (for the
// "I agree" check) and today's totals. No expected stock figures (blind counts).
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const devicePts = await cmDevicePts(req, db)
  if (devicePts.length === 0) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  const staff = devicePts[0]
  // The device's PTs are all one mode (login refuses a mix): test PTs see the sandbox only.
  const testMode = devicePts.some((p) => p.is_test)

  const today = cmBusinessDay()
  const [{ data: openRows }, { data: lastClosed }, { data: todayShifts }, { data: todaySales }, { data: elsewhere }] = await Promise.all([
    db.from('cm_shifts').select('id, staff_id, opening_float, started_at, business_day, cm_staff!staff_id(name)').eq('kiosk_id', kiosk.id).eq('status', 'open').eq('is_test', testMode),
    db.from('cm_shifts').select('id, ended_at, cash_counted').eq('kiosk_id', kiosk.id).eq('status', 'closed').eq('is_test', testMode).order('ended_at', { ascending: false }).limit(1),
    db.from('cm_shifts').select('id').eq('kiosk_id', kiosk.id).eq('business_day', today).eq('is_test', testMode).limit(1),
    db.from('cm_sales').select('payment_method, total, voided_at, shift_id').eq('kiosk_id', kiosk.id).eq('business_day', today).eq('is_test', testMode),
    // A PT on this device who is on an open shift at ANOTHER kiosk (owner or helper): the till says so.
    db.from('cm_shift_staff').select('staff_id, cm_shifts!inner(kiosk_id, status, cm_kiosks(name))')
      .in('staff_id', devicePts.map((p) => p.id)).is('left_at', null)
      .eq('cm_shifts.status', 'open').neq('cm_shifts.kiosk_id', kiosk.id),
  ])

  const open = (openRows ?? [])[0] as unknown as
    { id: string; staff_id: string; opening_float: number; started_at: string; business_day: string; cm_staff: { name: string } | null } | undefined

  // The last handover: when it closed. Its counts are not sent to a PT (blind counts).
  let handover: { shift_id: string; ended_at: string } | null = null
  const last = (lastClosed ?? [])[0]
  if (last) handover = { shift_id: last.id, ended_at: last.ended_at }

  // Everyone on the open shift: the owner plus any helpers who have not logged out.
  let helpers: { staff_id: string; staff_name: string }[] = []
  if (open) {
    const { data: members } = await db.from('cm_shift_staff')
      .select('staff_id, role, left_at, cm_staff(name)')
      .eq('shift_id', open.id).is('left_at', null).eq('role', 'helper')
    helpers = ((members ?? []) as unknown as { staff_id: string; cm_staff: { name: string } | null }[])
      .map((m) => ({ staff_id: m.staff_id, staff_name: m.cm_staff?.name ?? 'Unknown' }))
  }

  // Opening count progress (counts of SKUs only, no stock figures). Only while it is not done.
  const baselineAt = testMode ? kiosk.test_baseline_at : kiosk.baseline_at
  let opening = { needed: !testMode && !kiosk.baseline_at, practice_done: testMode && Boolean(baselineAt), counted_skus: 0, total_skus: 0 }
  if (!baselineAt) {
    const [list, draft] = await Promise.all([loadOpeningList(db, testMode, kiosk.id), loadOpeningDraft(db, testMode, kiosk.id)])
    const onList = new Set(list.map((p) => p.product_id))
    opening = { ...opening, total_skus: list.length, counted_skus: countedOf(draft.filter((d) => onList.has(d.product_id))) }
  }

  const sales = todaySales ?? []
  const live = sales.filter((s) => s.voided_at === null)
  const sumBy = (m: string) => sumRm(live.filter((s) => s.payment_method === m).map((s) => s.total))
  const voidedSales = sales.filter((s) => s.voided_at !== null)

  const otherKiosk = ((elsewhere ?? []) as unknown as { staff_id: string; cm_shifts: { cm_kiosks: { name: string } | null } | null }[])
    .map((r) => ({ staff_id: r.staff_id, kiosk_name: r.cm_shifts?.cm_kiosks?.name ?? 'another kiosk' }))

  return Response.json({
    kiosk: { code: kiosk.code, name: kiosk.name },
    staff,
    device_pts: devicePts,
    open_elsewhere: otherKiosk,
    test_mode: testMode,
    // Test mode needs no go-live baseline (the SQL does not check it for is_test shifts).
    live: testMode || Boolean(kiosk.baseline_at),
    opening,
    default_float: kiosk.default_float,
    first_of_day: (todayShifts ?? []).length === 0,
    open_shift: open
      ? {
          id: open.id,
          staff_id: open.staff_id,
          staff_name: open.cm_staff?.name ?? 'Unknown',
          opening_float: Number(open.opening_float),
          started_at: open.started_at,
          mine: devicePts.some((p) => p.id === open.staff_id),
          helpers,
        }
      : null,
    handover,
    today: {
      business_day: today,
      sales_count: live.length,
      total: sumRm(live.map((s) => s.total)),
      cash: sumBy('cash'),
      card: sumBy('card'),
      qr: sumBy('qr'),
      voided_count: voidedSales.length,
    },
  })
}
