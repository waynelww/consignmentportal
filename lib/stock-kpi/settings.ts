// Stock KPI settings, stored as rows in the `settings` table so the targets
// can be tuned without a deploy. Missing rows fall back to the defaults.
//   stock_kpi_target_pct        share of SKU-days that must be in stock (95)
//   stock_kpi_max_days_out      longest allowed out-of-stock run, days (3)
//   stock_kpi_retail_min_pairs  kiosk SKU is low under this many pairs (2)
//   stock_kpi_report_email      To: (falls back to monthly_report_email)
//   stock_kpi_cc_email          Cc: (falls back to low_stock_alert_email)

import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_KPI_SETTINGS, type KpiSettings } from './evaluate'

const KEYS = [
  'stock_kpi_target_pct', 'stock_kpi_max_days_out', 'stock_kpi_retail_min_pairs',
  'stock_kpi_report_email', 'stock_kpi_cc_email', 'monthly_report_email', 'low_stock_alert_email',
] as const

export function parseKpiSettings(rows: { key: string; value: string | null }[]): KpiSettings {
  const by = new Map(rows.map((r) => [r.key, (r.value ?? '').trim()]))
  const num = (key: string, fallback: number, max = Infinity) => {
    const v = Number(by.get(key))
    return by.get(key) && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : fallback
  }
  const reportEmail = by.get('stock_kpi_report_email') || by.get('monthly_report_email') || DEFAULT_KPI_SETTINGS.reportEmail
  const cc = by.get('stock_kpi_cc_email') || by.get('low_stock_alert_email') || null
  return {
    targetPct: num('stock_kpi_target_pct', DEFAULT_KPI_SETTINGS.targetPct, 100),
    maxDaysOut: num('stock_kpi_max_days_out', DEFAULT_KPI_SETTINGS.maxDaysOut),
    retailMinPairs: num('stock_kpi_retail_min_pairs', DEFAULT_KPI_SETTINGS.retailMinPairs),
    reportEmail,
    ccEmail: cc && cc.toLowerCase() !== reportEmail.toLowerCase() ? cc : null,
  }
}

export async function loadKpiSettings(db: SupabaseClient): Promise<KpiSettings> {
  const { data } = await db.from('settings').select('key, value').in('key', [...KEYS])
  return parseKpiSettings(data ?? [])
}
