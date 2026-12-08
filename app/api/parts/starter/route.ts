import { NextResponse } from 'next/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { loadStarterParts, PartsError } from '@/lib/layout/parts-server'

// "Load starter parts": adds the starter list with 0 owned. Parts that already exist are skipped.
export async function POST() {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const svc = await createServiceClient()
  try {
    return NextResponse.json(await loadStarterParts(svc, auth.user.id))
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
