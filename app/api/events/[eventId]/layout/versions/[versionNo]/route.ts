import { NextResponse, type NextRequest } from 'next/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { loadVersion } from '@/lib/layout/server'

// One saved version, for viewing (read-only canvas + restore button).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ eventId: string; versionNo: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId, versionNo } = await params
  const n = Number(versionNo)
  if (!Number.isInteger(n) || n < 1) return NextResponse.json({ error: 'Bad version' }, { status: 400 })
  const svc = await createServiceClient()
  try {
    const v = await loadVersion(svc, eventId, n)
    if (!v) return NextResponse.json({ error: 'That version does not exist' }, { status: 404 })
    return NextResponse.json({ version: v })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
