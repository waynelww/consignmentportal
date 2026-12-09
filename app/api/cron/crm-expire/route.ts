import { type NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { markExpiredVouchers } from '@/lib/crm/expiry'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET /api/cron/crm-expire — driven by .github/workflows/crm-expire.yml, daily. Stamps expired_at on
// unused vouchers past valid_until. Idempotent. Online use is already stopped by Shopify's endsAt; the
// Central Market check refuses past valid_until anyway. This job makes the admin lists correct.
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization')
  const keyParam = request.nextUrl.searchParams.get('key')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}` && keyParam !== process.env.CRON_SECRET) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const expired = await markExpiredVouchers(createAdminClient())
    return Response.json({ ok: true, expired })
  } catch (err) {
    console.error('[crm-expire]', err)
    return Response.json({ ok: false, error: 'expiry run failed' }, { status: 500 })
  }
}
