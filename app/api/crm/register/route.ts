import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { checkRateLimit, recordAttempt, getClientIp } from '@/lib/rate-limit'
import { underCap } from '@/lib/crm/rules'
import { normalizeCardPhone } from '@/lib/crm/phone'
import { registerCard } from '@/lib/crm/register'

export const dynamic = 'force-dynamic'

const Body = z.object({
  first_name: z.string().trim().min(1, 'Enter your first name').max(40),
  whatsapp: z.string().min(6, 'Enter your WhatsApp number').max(30),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(120),
  birthday_month: z.number().int().min(1, 'Pick your birthday month').max(12),
  store_id: z.string().uuid('Choose where you got this card'),
  src: z.string().max(60).nullable().optional(),
  lucky_draw_opt_in: z.boolean(),
  privacy_accepted: z.literal(true, { message: 'Please agree to the privacy notice to register' }),
  lang: z.enum(['en', 'ms']).default('en'),
})

const RATE = { endpoint: 'crm-register', maxFailures: 30, windowSeconds: 3600 }
// New cards per IP: one device cannot farm codes. Counts successful NEW registrations only (endpoint crm-created).
const NEW_CARDS_PER_HOUR = 5

// POST /api/crm/register — public. Creates (or shows the existing) Xocks Card. Never returns a
// second code for the same WhatsApp number or email.
export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(request, RATE)
  if (!limit.ok) {
    return Response.json({ error: 'Too many attempts. Please try again later.' }, { status: 429 })
  }

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    await recordAttempt(request, { endpoint: RATE.endpoint, succeeded: false })
    return Response.json({ error: parsed.error.issues[0]?.message ?? 'Check the form and try again.' }, { status: 400 })
  }
  const body = parsed.data

  const whatsapp = normalizeCardPhone(body.whatsapp)
  if (!whatsapp) {
    await recordAttempt(request, { endpoint: RATE.endpoint, succeeded: false })
    return Response.json({ error: 'Enter a Malaysian mobile number, for example 012-345 6789.' }, { status: 400 })
  }

  const db = createAdminClient()
  const since = new Date(Date.now() - 3600_000).toISOString()
  const { count: recent } = await db.from('rate_limit_attempts').select('id', { count: 'exact', head: true })
    .eq('ip', getClientIp(request)).eq('endpoint', 'crm-created').eq('succeeded', true).gte('created_at', since)
  if (!underCap(recent ?? 0, NEW_CARDS_PER_HOUR)) {
    return Response.json({ error: 'Too many new cards from this device. Please try again later.' }, { status: 429 })
  }

  const { data: store } = await db.from('crm_stores').select('id').eq('id', body.store_id).eq('active', true).maybeSingle()
  if (!store) {
    await recordAttempt(request, { endpoint: RATE.endpoint, succeeded: false })
    return Response.json({ error: 'Choose where you got this card from the list.' }, { status: 400 })
  }

  const result = await registerCard(db, {
    first_name: body.first_name,
    whatsapp,
    email: body.email,
    birthday_month: body.birthday_month,
    store_id: body.store_id,
    src: body.src ?? null,
    lucky_draw_opt_in: body.lucky_draw_opt_in,
    lang: body.lang,
    user_agent: request.headers.get('user-agent'),
  })

  if (result.status === 'error') {
    await recordAttempt(request, { endpoint: RATE.endpoint, email: body.email, succeeded: false })
    return Response.json({ error: result.error }, { status: 503 })
  }
  if (result.status === 'created') await recordAttempt(request, { endpoint: 'crm-created', email: body.email, succeeded: true })
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
}
