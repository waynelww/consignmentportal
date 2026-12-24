import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, json, readBody } from '@/lib/cm/admin-http'
import { dayKind, isDay, mytDay, weekDays, weekStartOf } from '@/lib/cm/pt-pay'
import { shiftTimeLabel, type PtShift } from '@/lib/cm/pt-pay-config'
import { loadRoster, loadStaff, loadWeek, saveRosterSlot } from '@/lib/cm/pt-pay-db'
import { ptPayError } from '@/lib/cm/pt-pay-http'

/** The roster for one pay week (Thu–Wed). PT names only: no pay, no bank details. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const q = request.nextUrl.searchParams.get('week')
  const any = q && isDay(q) ? q : mytDay(new Date())
  const weekStart = weekStartOf(any)
  try {
    const [roster, staff, week] = await Promise.all([loadRoster(db, weekStart), loadStaff(db), loadWeek(db, weekStart)])
    const byKey = new Map(roster.map((r) => [`${r.business_day}|${r.shift}`, r]))
    const days = weekDays(weekStart).map((d) => ({
      business_day: d,
      kind: dayKind(d),
      slots: (['morning', 'evening'] as PtShift[]).map((shift) => ({
        shift,
        time: shiftTimeLabel(dayKind(d), shift),
        staff_id: byKey.get(`${d}|${shift}`)?.staff_id ?? null,
        note: byKey.get(`${d}|${shift}`)?.note ?? '',
      })),
    }))
    return json({
      week_start: weekStart,
      week_status: week?.status ?? null,
      days,
      staff: staff.filter((s) => !s.is_test).map((s) => ({ id: s.id, name: s.name, active: s.active !== false })),
    })
  } catch (e) {
    return ptPayError(e, 'roster')
  }
}

const Slot = z.object({
  business_day: z.string().refine(isDay, 'Pick a date'),
  shift: z.enum(['morning', 'evening']),
  staff_id: z.uuid().nullable(),
  note: z.string().trim().max(200).default(''),
})

export async function PUT(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth
  const body = await readBody(request, Slot)
  if ('error' in body) return body.error
  try {
    if (body.data.staff_id) {
      const { data } = await db.from('cm_staff').select('id, is_test').eq('id', body.data.staff_id).maybeSingle()
      if (!data) return apiError('PT not found', 404)
      if (data.is_test) return apiError('A test PT cannot be rostered for pay.', 400)
    }
    await saveRosterSlot(db, body.data, user.id)
    return json({ ok: true })
  } catch (e) {
    return ptPayError(e, 'roster save')
  }
}
