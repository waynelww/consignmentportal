import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { checkRateLimit, recordAttempt } from '@/lib/rate-limit'
import { normalizePhone } from '@/lib/gang/phone'
import { currentDrawMonth } from '@/lib/gang/tickets'
import { ensureBuy5Code } from '@/lib/gang/first-timer'

const Schema = z.object({ phone: z.string().min(6) })

// POST /api/gang/tickets
// Public. Returns a member's lucky-draw tickets for the CURRENT draw month
// only — last month's tickets expire from view automatically the moment a
// new month starts (they stay in the DB for the team's records).
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const parsed = Schema.safeParse(body)
  if (!parsed.success) {
    return Response.json({ error: 'Enter a valid phone number.' }, { status: 400 })
  }

  const phone = normalizePhone(parsed.data.phone)
  if (!phone) {
    return Response.json({ error: 'Enter a valid phone number.' }, { status: 400 })
  }

  const limit = await checkRateLimit(request, {
    endpoint: 'gang-tickets',
    maxFailures: 20,
    windowSeconds: 3600,
  })
  if (!limit.ok) {
    return Response.json({ error: limit.reason }, { status: 429 })
  }

  const supabase = createAdminClient()

  // buy5_code fallback: until the 20261203 migration runs, the column may
  // not exist yet — the wallet still works, just without the coupon.
  let { data: member, error: memberErr } = await supabase
    .from('gang_members')
    .select('id, name, lifetime_code, buy5_code, created_at')
    .eq('phone', phone)
    .maybeSingle()
  let hasBuy5Column = true
  if (memberErr && /buy5_code/.test(memberErr.message)) {
    hasBuy5Column = false
    ;({ data: member, error: memberErr } = await supabase
      .from('gang_members')
      .select('id, name, lifetime_code, created_at')
      .eq('phone', phone)
      .maybeSingle())
  }

  if (memberErr) {
    await recordAttempt(request, { endpoint: 'gang-tickets', succeeded: false })
    return Response.json({ error: 'Could not look up your tickets. Try again.' }, { status: 500 })
  }
  if (!member) {
    await recordAttempt(request, { endpoint: 'gang-tickets', succeeded: false })
    return Response.json({ error: "We couldn't find a membership for this number." }, { status: 404 })
  }

  const drawMonth = currentDrawMonth()

  const [{ data: tickets }, { count: pendingCount }, { count: verifiedCount }] = await Promise.all([
    supabase
      .from('gang_order_submissions')
      .select('ticket_no, order_number, platform')
      .eq('member_id', member.id)
      .eq('status', 'valid')
      .eq('draw_month', drawMonth)
      .not('ticket_no', 'is', null)
      .order('ticket_no'),
    supabase
      .from('gang_order_submissions')
      .select('id', { count: 'exact', head: true })
      .eq('member_id', member.id)
      .eq('status', 'pending'),
    supabase
      .from('gang_order_submissions')
      .select('id', { count: 'exact', head: true })
      .eq('member_id', member.id)
      .eq('status', 'valid'),
  ])

  // Standing Buy 5 Free 1 deal — members who verified before the deal
  // existed get their personal code created the first time they open the
  // wallet. Shopify hiccups are non-fatal; the next view retries.
  let buy5Code = (hasBuy5Column ? ((member as { buy5_code?: string | null }).buy5_code ?? null) : null)
  if (hasBuy5Column && !buy5Code && (verifiedCount ?? 0) > 0) {
    try {
      buy5Code = await ensureBuy5Code(supabase, member.id)
    } catch {
      buy5Code = null
    }
  }

  await recordAttempt(request, { endpoint: 'gang-tickets', succeeded: true })

  return Response.json({
    member: {
      name: member.name,
      lifetime_code: member.lifetime_code ?? null,
      buy5_code: buy5Code,
      member_since: member.created_at ?? null,
    },
    draw_month: drawMonth,
    tickets: tickets ?? [],
    pending_count: pendingCount ?? 0,
    verified_count: verifiedCount ?? 0,
  })
}
