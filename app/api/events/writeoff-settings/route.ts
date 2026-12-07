import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { POS_WRITEOFF_FLAG_KEY } from '@/lib/pos/writeoffs'

// PUT { threshold } — flag a part-timer with MORE than this many write-offs in one event day.
// Stored in public.settings (pos_writeoff_flag_threshold); applies to every event.
export async function PUT(request: NextRequest) {
  const ctx = await requireEventsAccess()
  if (ctx.error) return ctx.error
  const parsed = z.object({ threshold: z.number().int().min(0).max(99) }).safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Enter a whole number 0–99' }, { status: 400 })
  const db = await createServiceClient()
  const { error } = await db.from('settings').upsert({
    key: POS_WRITEOFF_FLAG_KEY,
    value: String(parsed.data.threshold),
    description: 'Event POS: flag a part-timer with more than this many damaged-sock write-offs in one event day',
  }, { onConflict: 'key' })
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ ok: true, threshold: parsed.data.threshold })
}
