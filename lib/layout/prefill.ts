// Hand-off from the layout page to the event's Add stock flow. The layout page
// writes the stock list here and opens the event page; the event page reads it
// once, fills the Add list and waits for ops to press Add. Nothing is written to stock here.
export interface EventStockPrefillLine {
  product_id: string
  quantity: number
}

export const eventStockPrefillKey = (eventId: string) => `xcms:event-stock-prefill:${eventId}`

export function parsePrefill(raw: string | null): EventStockPrefillLine[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v
      .filter((l) => l && typeof l.product_id === 'string' && Number.isInteger(l.quantity) && l.quantity > 0)
      .map((l) => ({ product_id: l.product_id, quantity: l.quantity }))
  } catch {
    return []
  }
}
