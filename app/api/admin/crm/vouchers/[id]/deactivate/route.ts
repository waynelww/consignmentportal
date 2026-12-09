import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { deactivateCardVoucher } from '@/lib/crm/deactivate'

export const dynamic = 'force-dynamic'

// POST /api/admin/crm/vouchers/[id]/deactivate — admin retry for a Shopify code that could not be switched off.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Bad id' }, 400)
  const { data: v } = await auth.db.from('crm_vouchers').select('redeemed_channel, deactivate_status').eq('id', id).maybeSingle()
  if (!v) return json({ error: 'Voucher not found' }, 404)
  if (v.redeemed_channel !== 'cm') return json({ error: 'Only a voucher used at the Central Market till needs this.' }, 400)
  if (v.deactivate_status === 'done') return json({ status: 'done' })
  const status = await deactivateCardVoucher(auth.db, id)
  return json({ status })
}
