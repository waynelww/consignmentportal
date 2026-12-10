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
  const { id, name: nextName, ...rest } = parsed.data

  // Read the row first: a rename logs old → new, and an unchanged name is not a change.
  const { data: before, error: readError } = await auth.db.from('crm_stores').select('id, name, type, active, sort').eq('id', id).maybeSingle()
  if (readError) return json({ error: readError.message }, 500)
  if (!before) return json({ error: 'That location was not found.' }, 404)

  const renamed = nextName !== undefined && nextName !== before.name
  if (renamed) {
    // Exact match, same rule as the table's unique name. The unique index still has the final say on a race.
    const { data: clash, error: clashError } = await auth.db.from('crm_stores').select('id').eq('name', nextName).neq('id', id).maybeSingle()
    if (clashError) return json({ error: clashError.message }, 500)
    if (clash) return json({ error: 'Another location already has that name.' }, 400)
  }

  const update = { ...rest, ...(renamed ? { name: nextName } : {}) }
  let store = before
  if (Object.keys(update).length > 0) {
    const { data, error } = await auth.db.from('crm_stores').update(update).eq('id', id).select('id, name, type, active, sort').single()
    if (error) return json({ error: error.code === '23505' ? 'Another location already has that name.' : error.message }, 400)
    store = data
  }

  // The same row keeps its id, so members, vouchers and history stay linked to it after a rename.
  if (renamed) await logAdmin(auth.db, auth.user.id, 'store.rename', 'store', id, `name: "${before.name}" → "${nextName}"`)
  const otherFields = Object.keys(rest)
  if (otherFields.length > 0) await logAdmin(auth.db, auth.user.id, 'store.update', 'store', id, `fields: ${otherFields.join(', ')}`)
  return json({ store })
}
