// Shift variance classification. Pure; no database.
// A variance is counted - expected for one SKU in one zone at the blind count.
// Same-type pairing: a SKU at -N and another SKU of the SAME type (category) at +N
// in the SAME shift are "likely rung wrong" (a sale rung up as the wrong SKU), and
// are shown apart from missing stock. Everything else negative is "missing";
// positive and unpaired is "over".

export type VarianceClass = 'ok' | 'missing' | 'likely_rung_wrong' | 'over'

export interface VarianceInput {
  product_id: string
  sku: string
  category: string
  variance: number
}

export interface ClassifiedVariance extends VarianceInput {
  classification: VarianceClass
  /** For likely_rung_wrong: the SKU it pairs with. */
  paired_with: string | null
}

export function classifyVariances(rows: VarianceInput[]): ClassifiedVariance[] {
  const out = new Map<string, ClassifiedVariance>()
  for (const r of rows) {
    out.set(r.product_id, { ...r, classification: r.variance === 0 ? 'ok' : r.variance < 0 ? 'missing' : 'over', paired_with: null })
  }

  const byType = new Map<string, VarianceInput[]>()
  for (const r of rows) {
    if (r.variance === 0) continue
    const list = byType.get(r.category) ?? []
    list.push(r)
    byType.set(r.category, list)
  }

  for (const list of byType.values()) {
    const shorts = list.filter((r) => r.variance < 0).sort((a, b) => a.sku.localeCompare(b.sku))
    const overs = list.filter((r) => r.variance > 0).sort((a, b) => a.sku.localeCompare(b.sku))
    for (const s of shorts) {
      const idx = overs.findIndex((o) => o.variance === -s.variance)
      if (idx === -1) continue
      const o = overs[idx]
      overs.splice(idx, 1)
      out.set(s.product_id, { ...out.get(s.product_id)!, classification: 'likely_rung_wrong', paired_with: o.sku })
      out.set(o.product_id, { ...out.get(o.product_id)!, classification: 'likely_rung_wrong', paired_with: s.sku })
    }
  }

  return [...out.values()].sort((a, b) => a.sku.localeCompare(b.sku))
}

/** "All tally" when nothing is off, otherwise the SKUs that are off, e.g. "A18 −1". */
export function tallySummary(rows: { sku: string; variance: number }[]): { allTally: boolean; off: string[] } {
  const off = rows.filter((r) => r.variance !== 0).map((r) => `${r.sku} ${r.variance > 0 ? '+' : '−'}${Math.abs(r.variance)}`)
  return { allTally: off.length === 0, off }
}
