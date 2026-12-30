import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { apiError, json, readBody } from '@/lib/cm/admin-http'
import { dayKind, isDay, mytDay, weekDays, weekStartOf } from '@/lib/cm/pt-pay'
import { kioskSourceFor, shiftTimeLabel, type PtShift } from '@/lib/cm/pt-pay-config'
import { loadRoster, loadStaff, loadWeek, rosterSuggestions, saveRosterSlot } from '@/lib/cm/pt-pay-db'
import { ptPayError } from '@/lib/cm/pt-pay-http'

/** One kiosk's roster (?kiosk=, default cm) for one pay week (Thu–Wed). PT names only: no pay, no bank details. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth
  const sourceFor = kioskSourceFor(kiosk)
  const q = request.nextUrl.searchParams.get('week')
  const any = q && isDay(q) ? q : mytDay(new Date())
  const weekStart = weekStartOf(any)
  try {
    const [roster, staff, week] = await Promise.all([loadRoster(db, weekStart, kiosk.id), loadStaff(db), loadWeek(db, weekStart)])
    const byKey = new Map(roster.map((r) => [`${r.business_day}|${r.shift}`, r]))
    // Till days: who was signed in during the shift. Only a suggestion for the admin to confirm.
    const names = new Map(staff.map((s) => [s.id, s.name]))
    const sugg = await rosterSuggestions(db, weekStart, kiosk, new Set(staff.filter((s) => s.is_test).map((s) => s.id)))
    const suggBy = new Map(sugg.map((x) => [`${x.business_day}|${x.shift}`, x]))
    const days = weekDays(weekStart).map((d) => ({
      business_day: d,
      kind: dayKind(d),
      source: sourceFor(d),
      slots: (['morning', 'evening'] as PtShift[]).map((shift) => ({
        shift,
        time: shiftTimeLabel(dayKind(d), shift),
        staff_id: byKey.get(`${d}|${shift}`)?.staff_id ?? null,
        note: byKey.get(`${d}|${shift}`)?.note ?? '',
        suggestion: (() => {
          const x = suggBy.get(`${d}|${shift}`)
          return x ? { staff_id: x.staff_id, name: names.get(x.staff_id) ?? 'PT', minutes: x.minutes, others: x.others.map((o) => names.get(o.staff_id) ?? 'PT') } : null
        })(),
      })),
    }))
    return json({
      kiosk: { code: kiosk.code, name: kiosk.name },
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
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, user, kiosk } = auth
  const body = await readBody(request, Slot)
  if ('error' in body) return body.error
  try {
    if (body.data.staff_id) {
      const { data } = await db.from('cm_staff').select('id, is_test').eq('id', body.data.staff_id).maybeSingle()
      if (!data) return apiError('PT not found', 404)
      if (data.is_test) return apiError('A test PT cannot be rostered for pay.', 400)
    }
    await saveRosterSlot(db, kiosk.id, body.data, user.id)
    return json({ ok: true })
  } catch (e) {
    return ptPayError(e, 'roster save')
  }
}
