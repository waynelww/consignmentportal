import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { loadCurrentPartsList } from '@/lib/layout/server'
import { confirmLosses } from '@/lib/layout/pack-server'
import { PartsError } from '@/lib/layout/parts-server'

type Ctx = { params: Promise<{ eventId: string }> }

// Confirm losses: owned quantity of each part is reduced by the outstanding loss
// (needed − returned − already confirmed), with the reason. Super admin only.
export async function POST(request: NextRequest, { params }: Ctx) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (profile?.role !== 'super_admin') return NextResponse.json({ error: 'Only the super admin can confirm losses' }, { status: 403 })

  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })
  const body = z.object({ reason: z.string().trim().min(3, 'Say why (at least 3 letters)').max(200) }).safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: body.error.issues[0]?.message ?? 'Say why' }, { status: 400 })

  const svc = await createServiceClient()
  try {
    const current = await loadCurrentPartsList(svc, eventId)
    const lines = current.partsList.lines.map((l) => ({ part_id: l.part_id, needed: l.needed }))
    const confirmed = await confirmLosses(svc, { eventId, userId: user.id, reason: body.data.reason, lines })
    return NextResponse.json({ ok: true, confirmed })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
