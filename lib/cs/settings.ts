// Customer service settings (settings table rows cs_*), plus the company bank details the
// replies may quote (Settings → Company Info, lib/pdf/bank-details.ts). The AI never types bank
// details: it writes {{BANK_DETAILS}} and the code fills in these values.
import type { SupabaseClient } from '@supabase/supabase-js'
import { BANK_DEFAULTS, BANK_SETTING_KEYS } from '@/lib/pdf/bank-details'
import { parseEmails } from '@/lib/orders/targets'
import { CS_SETTING_KEYS, DEFAULT_CS_MODEL, type CsSettings } from './types'

export const BANK_PLACEHOLDER = '{{BANK_DETAILS}}'

export function csSettingsFromRows(rows: { key: string; value: string | null }[]): CsSettings {
  const m = new Map(rows.map((r) => [r.key, (r.value ?? '').trim()]))
  const bool = (k: string, d: boolean) => {
    const v = m.get(k)
    return v === 'true' ? true : v === 'false' ? false : d
  }
  const hours = Number(m.get(CS_SETTING_KEYS.firstReplyHours))
  return {
    enabled: bool(CS_SETTING_KEYS.enabled, true),
    sendMode: m.get(CS_SETTING_KEYS.sendMode) === 'send' ? 'send' : 'gmail_draft',
    paused: bool(CS_SETTING_KEYS.paused, false),
    escalationEmails: parseEmails(m.get(CS_SETTING_KEYS.escalationEmails)),
    model: m.get(CS_SETTING_KEYS.model) || DEFAULT_CS_MODEL,
    firstReplyHours: Number.isFinite(hours) && hours >= 1 && hours <= 72 ? hours : 4,
    bank: {
      bankName: m.get(BANK_SETTING_KEYS.bankName) || BANK_DEFAULTS.bankName,
      accountName: m.get(BANK_SETTING_KEYS.accountName) || BANK_DEFAULTS.accountName,
      accountNo: m.get(BANK_SETTING_KEYS.accountNo) || BANK_DEFAULTS.accountNo,
    },
    // No company phone is quoted to customers yet (Flexship's WhatsApp is never one).
    companyPhones: [],
  }
}

export async function loadCsSettings(db: SupabaseClient): Promise<CsSettings> {
  const keys = [...Object.values(CS_SETTING_KEYS), ...Object.values(BANK_SETTING_KEYS)]
  const { data } = await db.from('settings').select('key, value').in('key', keys)
  return csSettingsFromRows((data ?? []) as { key: string; value: string | null }[])
}

/** The bank block a reply shows (from settings only). */
export function bankBlock(s: CsSettings): string {
  return `${s.bank.bankName}\nAccount name: ${s.bank.accountName}\nAccount no: ${s.bank.accountNo}`
}

/** Save cs_* settings (admin only, validated by the route). */
export async function saveCsSetting(db: SupabaseClient, key: string, value: string): Promise<void> {
  const { data, error } = await db.from('settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }).select('key')
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error(`Setting ${key} was not saved`)
}
