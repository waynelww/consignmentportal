// Xocks Card settings. Live values come from public.settings (keys crm_*). The code defaults
// below are used when a row is missing, so the page works before the migration's seed rows exist.
export interface CardSettings {
  offer_percent: number  // crm_offer_percent
  min_spend: number      // crm_min_spend (RM)
  valid_days: number     // crm_valid_days
}

export const CARD_SETTING_DEFAULTS: CardSettings = { offer_percent: 10, min_spend: 25, valid_days: 90 }

export const CARD_SETTING_KEYS = ['crm_offer_percent', 'crm_min_spend', 'crm_valid_days'] as const

/** Pure: turns the raw settings rows into the numbers used, falling back to the defaults. */
export function parseCardSettings(rows: { key: string; value: string | null }[]): CardSettings {
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const num = (key: string, fallback: number) => {
    const n = Number(map.get(key))
    return map.has(key) && Number.isFinite(n) && n > 0 ? n : fallback
  }
  return {
    offer_percent: num('crm_offer_percent', CARD_SETTING_DEFAULTS.offer_percent),
    min_spend: num('crm_min_spend', CARD_SETTING_DEFAULTS.min_spend),
    valid_days: num('crm_valid_days', CARD_SETTING_DEFAULTS.valid_days),
  }
}
