import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { normalizeCardPhone } from '@/lib/crm/phone'
import { logAdmin } from '@/lib/crm/admin-log'
import { maskCardCode } from '@/lib/crm/codes'

export const dynamic = 'force-dynamic'

const Edit = z.object({
  first_name: z.string().trim().min(1, 'Enter a first name').max(40).optional(),
  whatsapp: z.string().trim().min(6).max(30).optional(),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(120).optional(),
  birthday_month: z.number().int().min(1).max(12).nullable().optional(),
  store_id: z.string().uuid().nullable().optional(),
})

type Params = { params: Promise<{ id: string }> }
const badId = (id: string) => !/^[0-9a-f-]{36}$/i.test(id)

// GET /api/admin/crm/members/[id] — one member: contact, card, consents, draw history.
export async function GET(_req: NextRequest, { params }: Params) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (badId(id)) return json({ error: 'Bad id' }, 400)
  const { db } = auth
  const [member, consents, winners] = await Promise.all([
    db.from('crm_members').select('id, first_name, whatsapp, email, birthday_month, source_store_id, signup_src, lucky_draw_opt_in, lucky_draw_consented_at, privacy_notice_version, privacy_consented_at, created_at, anonymised_at, crm_stores(name), crm_vouchers(code, percent, min_spend, valid_until, redeemed_at, redeemed_channel, redeemed_order_number, cm_total, shopify_status, expired_at)').eq('id', id).maybeSingle(),
    db.from('crm_consents').select('kind, granted, notice_version, lang, recorded_at').eq('member_id', id).order('recorded_at'),
    db.from('crm_draw_winners').select('id, position, contacted_at, contacted_note, gift_handed_at, gift_note, crm_draws(draw_month, attempt, superseded_at)').eq('member_id', id),
  ])
  if (member.error || !member.data) return json({ error: 'Member not found' }, 404)
  const v = Array.isArray(member.data.crm_vouchers) ? member.data.crm_vouchers[0] : member.data.crm_vouchers
  return json({
    member: { ...member.data, crm_vouchers: undefined, store: (Array.isArray(member.data.crm_stores) ? member.data.crm_stores[0]?.name : (member.data.crm_stores as { name: string } | null)?.name) ?? '', crm_stores: undefined },
    voucher: v ? { ...v, code_masked: maskCardCode(v.code), code: v.code } : null,
    consents: consents.data ?? [],
    draws: winners.data ?? [],
  })
}

// PATCH /api/admin/crm/members/[id] — edit. Same WhatsApp and email rules as registration. Anonymised members cannot be edited.
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (badId(id)) return json({ error: 'Bad id' }, 400)
  const parsed = Edit.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? 'Check the details' }, 400)
  const body = parsed.data
  const { db, user } = auth

  const { data: current } = await db.from('crm_members').select('id, anonymised_at').eq('id', id).maybeSingle()
  if (!current) return json({ error: 'Member not found' }, 404)
  if (current.anonymised_at) return json({ error: 'This member has been anonymised and cannot be edited.' }, 409)

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (body.first_name !== undefined) patch.first_name = body.first_name
  if (body.whatsapp !== undefined) {
    const wa = normalizeCardPhone(body.whatsapp)
    if (!wa) return json({ error: 'Enter a Malaysian mobile number, for example 012-345 6789.' }, 400)
    patch.whatsapp = wa
  }
  if (body.email !== undefined) patch.email = body.email
  if (body.birthday_month !== undefined) patch.birthday_month = body.birthday_month
  if (body.store_id !== undefined) {
    if (body.store_id) {
      const { data: store } = await db.from('crm_stores').select('id').eq('id', body.store_id).maybeSingle()
      if (!store) return json({ error: 'Choose a place from the list.' }, 400)
    }
    patch.source_store_id = body.store_id
  }

  const { error } = await db.from('crm_members').update(patch).eq('id', id)
  if (error) {
    if (error.code === '23505') return json({ error: 'That WhatsApp number or email is already on another card.' }, 409)
    return json({ error: error.message }, 400)
  }
  // Log which fields changed, never the values.
  await logAdmin(db, user.id, 'member.edit', 'member', id, `fields: ${Object.keys(patch).filter((k) => k !== 'updated_at').join(', ')}`)
  return json({ ok: true })
}
