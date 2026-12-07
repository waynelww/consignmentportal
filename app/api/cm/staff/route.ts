import { createServiceClient } from '@/lib/supabase/server'

// Public: the PT tiles on /cm. Names only, never PINs.
export const dynamic = 'force-dynamic'

export async function GET() {
  const db = await createServiceClient()
  const { data, error } = await db.from('cm_staff').select('id, name').eq('active', true).order('name')
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ staff: data ?? [] })
}
