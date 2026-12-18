/**
 * PATCH /api/admin/orders/targets  { labelHours?, pickupHours?, …, dispatchBatches?, emails? }
 * Saves the tracker targets (settings table) and logs every change with who and when.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { defaultSettingValue, validateTargetEdit } from '@/lib/orders/targets'

export async function PATCH(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return json({ error: 'Bad request' }, 400)
  const v = validateTargetEdit(body)
  if (!v.ok) return json({ error: v.error }, 400)
  if (!v.rows.length) return json({ ok: true, changed: 0 })

  const keys = v.rows.map((r) => r.key)
  const { data: current } = await auth.db.from('settings').select('key, value').in('key', keys)
  const old = new Map(((current ?? []) as { key: string; value: string | null }[]).map((r) => [r.key, r.value]))
  // No row = the default applies (e.g. order_checkin_window_days): saving the default is no change.
  const changed = v.rows.filter((r) => (old.has(r.key) ? old.get(r.key) ?? null : defaultSettingValue(r.key)) !== r.value)
  if (!changed.length) return json({ ok: true, changed: 0 })
  const now = new Date().toISOString()
  const { error } = await auth.db.from('settings').upsert(changed.map((r) => ({ key: r.key, value: r.value, updated_at: now })), { onConflict: 'key' })
  if (error) return json({ error: error.message }, 500)
  await auth.db.from('order_tracker_settings_log').insert(changed.map((r) => ({
    key: r.key, old_value: old.get(r.key) ?? null, new_value: r.value, changed_by: auth.user.id, changed_by_name: auth.name, changed_at: now,
  })))
  return json({ ok: true, changed: changed.length })
}
