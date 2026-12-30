import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmDevicePts } from '@/lib/cm/session'

export const dynamic = 'force-dynamic'

// GET — recent events for the Restock count "Past event" list, newest first.
// Names and dates only: a label on the record. No event stock, sales or targets are read.
// Test events (events.is_test) are left out.
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const pts = await cmDevicePts(req, db)
  if (pts.length === 0) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })

  const { data, error } = await db.from('events')
    .select('id, name, start_date')
    .eq('is_test', false)
    .order('start_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(8)
  if (error) return Response.json({ error: 'Could not load the events. Try again.' }, { status: 500 })
  return Response.json(
    { events: (data ?? []).map((e) => ({ id: e.id as string, name: e.name as string, start_date: e.start_date as string })) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
