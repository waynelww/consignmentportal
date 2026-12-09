import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { logAdmin } from '@/lib/crm/admin-log'

export const dynamic = 'force-dynamic'

const TYPES = ['official', 'consignment', 'pop_up', 'gym'] as const
const Create = z.object({ name: z.string().trim().min(1).max(60), type: z.enum(TYPES).default('consignment'), sort: z.number().int().min(0).max(9999).default(0) })
const Update = z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(60).optional(), type: z.enum(TYPES).optional(), active: z.boolean().optional(), sort: z.number().int().min(0).max(9999).optional() })

// Where the card was picked up. Retiring a store (active = false) hides it from the picker; history is kept.
export async function GET() {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { data, error } = await auth.db.from('crm_stores').select('id, name, type, active, sort').order('sort').order('name')
  if (error) return json({ error: error.message }, 500)
  return json({ stores: data ?? [] })
}

export async function POST(req: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const parsed = Create.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return json({ error: 'Enter a name for the store.' }, 400)
  const { data, error } = await auth.db.from('crm_stores').insert(parsed.data).select('id, name, type, active, sort').single()
  if (error) return json({ error: error.code === '23505' ? 'That store is already in the list.' : error.message }, 400)
  await logAdmin(auth.db, auth.user.id, 'store.create', 'store', data?.id ?? null, `type: ${parsed.data.type}`)
  return json({ store: data }, 201)
}

export async function PATCH(req: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const parsed = Update.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return json({ error: 'Check the store details.' }, 400)
  const { id, ...patch } = parsed.data
  const { data, error } = await auth.db.from('crm_stores').update(patch).eq('id', id).select('id, name, type, active, sort').single()
  if (error) return json({ error: error.message }, 400)
  await logAdmin(auth.db, auth.user.id, 'store.update', 'store', id, `fields: ${Object.keys(patch).join(', ')}`)
  return json({ store: data })
}
