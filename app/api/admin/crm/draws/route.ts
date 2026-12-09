import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { DrawError, drawEntrants, loadDrawSettings, runDraw, MONTH_PATTERN } from '@/lib/crm/draw'
import { mytMonth } from '@/lib/crm/rules'

export const dynamic = 'force-dynamic'

// GET /api/admin/crm/draws?month=YYYY-MM — entrants for the month, its active draw with winners, and every attempt kept on record.
export async function GET(request: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const month = request.nextUrl.searchParams.get('month') || mytMonth(new Date())
  if (!MONTH_PATTERN.test(month)) return json({ error: 'Pick a month like 2026-12.' }, 400)
  try {
    const [entrants, settings, attempts, recent] = await Promise.all([
      drawEntrants(db, month),
      loadDrawSettings(db),
      db.from('crm_draws').select('id, draw_month, attempt, entrant_count, winners_requested, pairs_per_winner, reason, ran_by, ran_at, superseded_at, crm_draw_winners(id, position, contacted_at, contacted_note, gift_handed_at, gift_note, crm_members(first_name, whatsapp, email, anonymised_at))')
        .eq('draw_month', month).order('attempt', { ascending: false }),
      db.from('crm_draws').select('draw_month, attempt, entrant_count, ran_at, superseded_at').is('superseded_at', null).order('draw_month', { ascending: false }).limit(24),
    ])
    if (attempts.error) return json({ error: attempts.error.message }, 500)
    return json({
      month,
      entrants: entrants.length,
      settings,
      attempts: attempts.data ?? [],
      recent: recent.data ?? [],
      has_active: (attempts.data ?? []).some((d) => !d.superseded_at),
    })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not load' }, 500)
  }
}

const Run = z.object({ month: z.string(), reason: z.string().trim().max(300).nullable().optional() })

// POST /api/admin/crm/draws { month, reason? } — runs the draw. A second run for the same month needs a reason and supersedes the old result.
export async function POST(req: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const parsed = Run.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return json({ error: 'Send the month to draw.' }, 400)
  try {
    const result = await runDraw(auth.db, { month: parsed.data.month, reason: parsed.data.reason ?? null, actorId: auth.user.id })
    return json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof DrawError) {
      const status = err.code === 'exists' ? 409 : 400
      return json({ error: err.message, code: err.code }, status)
    }
    return json({ error: err instanceof Error ? err.message : 'Draw failed' }, 500)
  }
}
