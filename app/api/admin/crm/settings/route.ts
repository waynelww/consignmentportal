import { type NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { CARD_SETTING_KEYS, DRAW_SETTING_KEYS, parseCardSettings, parseDrawSettings } from '@/lib/crm/config'
import { logAdmin } from '@/lib/crm/admin-log'

export const dynamic = 'force-dynamic'

// Allowed values. Card values apply to NEW vouchers only (each voucher stores its own percent, minimum and end date).
const RULES: Record<string, { min: number; max: number; int: boolean; label: string }> = {
  crm_offer_percent: { min: 1, max: 100, int: false, label: 'Offer percent (new vouchers)' },
  crm_min_spend: { min: 0, max: 10000, int: false, label: 'Minimum spend RM (new vouchers)' },
  crm_valid_days: { min: 1, max: 365, int: true, label: 'Valid days (new vouchers)' },
  crm_draw_winners: { min: 1, max: 50, int: true, label: 'Lucky draw winners per month' },
  crm_draw_pairs: { min: 0, max: 20, int: true, label: 'Pairs per winner (plain socks)' },
}

async function current(db: SupabaseClient) {
  const { data } = await db.from('settings').select('key, value').in('key', [...CARD_SETTING_KEYS, ...DRAW_SETTING_KEYS])
  const rows = (data ?? []) as { key: string; value: string | null }[]
  return { ...parseCardSettings(rows), ...parseDrawSettings(rows) }
}

// GET — current values.
export async function GET() {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  return json({ values: await current(auth.db), rules: RULES })
}

// PATCH { key: value, ... } — validated, then saved. Logged.
export async function PATCH(req: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return json({ error: 'Send the settings to change.' }, 400)
  const entries = Object.entries(body as Record<string, unknown>)
  if (!entries.length) return json({ error: 'Nothing to change.' }, 400)

  const rows: { key: string; value: string; description: string; updated_at: string }[] = []
  for (const [key, raw] of entries) {
    const rule = RULES[key]
    if (!rule) return json({ error: `Unknown setting ${key}` }, 400)
    const n = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(n) || n < rule.min || n > rule.max || (rule.int && !Number.isInteger(n))) {
      return json({ error: `${rule.label}: enter a number from ${rule.min} to ${rule.max}${rule.int ? ' (whole number)' : ''}.` }, 400)
    }
    rows.push({ key, value: String(n), description: `Xocks Card: ${rule.label}`, updated_at: new Date().toISOString() })
  }
  const { error } = await auth.db.from('settings').upsert(rows, { onConflict: 'key' })
  if (error) return json({ error: error.message }, 400)
  await logAdmin(auth.db, auth.user.id, 'settings.update', 'settings', null, rows.map((r) => `${r.key}=${r.value}`).join(', '))
  return json({ values: await current(auth.db) })
}
