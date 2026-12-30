// Central Market phone (client) types. Shared by the offline queue, the sync
// loop and the /cm screens. Pure types only: safe to import in the browser.
import type { PosDiscount } from '@/lib/pos/discounts'
import type { PosProduct } from '@/lib/pos/catalog'
import type { GiftSetConfig, GiftSetInput } from './pricing'
import type { CashBreakdown } from './cash-count'
import type { ParkCode } from './errors'

export type CmPayment = 'cash' | 'card' | 'qr'
export type CmScreen = 'home' | 'sell' | 'refill' | 'end' | 'start' | 'handover' | 'void' | 'result' | 'writeoff' | 'exchange' | 'restock' | 'opening'

export interface CmStaff { id: string; name: string; is_test?: boolean }

/** A tile on the till: the server sends `in_stock` in place of a quantity. */
export type PtTile = Omit<PosProduct, 'left'> & { in_stock: boolean }

/** A SKU on the list, for the count screens. No quantities. */
export interface PtZone {
  product_id: string
  sku: string
  name: string
  category: string
  price: number
  image_url: string | null
  barcode: string | null
  active: boolean
  /** The fixed hanger target. Pre-fills the DISPLAY count; never a stock figure. */
  par: number
}

/** A SKU below par on DISPLAY. `par` is the top-up target, not the stock on hand. */
export interface PtBelowPar {
  product_id: string
  sku: string
  name: string
  image_url: string | null
  par: number
}

/** Any active sock product, for the "Returned" side of an online exchange. No quantities. */
export interface PtReturnable { product_id: string; sku: string; name: string; image_url: string | null; category: string }

export interface CmCatalog {
  tiles: PtTile[]
  zones: PtZone[]
  below_par: PtBelowPar[]
  discounts: PosDiscount[]
  /** Missing in a catalogue cached before write-offs / exchanges shipped. */
  returnable?: PtReturnable[]
  /** This kiosk's gift set (on/off, price, 3-set price; the patch is automatic). Null / missing = no gift set tile. */
  gift_set?: GiftSetConfig | null
}

export interface CmState {
  staff: CmStaff
  test_mode: boolean
  live: boolean
  /**
   * Go-live opening count. `needed`: a real PT must do it before the first shift (the till is
   * not live). In test mode it is never needed; `practice_done` says the practice was confirmed.
   * Missing in a state cached before this shipped.
   */
  opening?: { needed: boolean; practice_done: boolean; counted_skus: number; total_skus: number }
  default_float: number
  first_of_day: boolean
  device_pts: { id: string; name: string }[]
  open_shift: { id: string; staff_id: string; staff_name: string; opening_float: number; started_at: string; mine: boolean; helpers: { staff_id: string; staff_name: string }[] } | null
  handover: { shift_id: string; ended_at: string } | null
  today: { business_day: string; sales_count: number; total: number; cash: number; card: number; qr: number; voided_count: number }
  /** The kiosk this state is for. Missing in a state cached before kiosks: Central Market. */
  kiosk?: { code: string; name: string }
  /** PTs on this phone who are on an open shift at another kiosk (they cannot open one here). */
  open_elsewhere?: { staff_id: string; kiosk_name: string }[]
}

export interface DisplayRow {
  product_id: string
  sku: string
  category: string
  variance: number
  classification: 'ok' | 'missing' | 'likely_rung_wrong' | 'over'
  paired_with: string | null
}

export interface BackRow { product_id: string; sku: string; name: string; expected: number; counted: number; variance: number }

export interface EndResponse {
  shift_id: string
  duplicate?: boolean
  cash_expected: number
  cash_counted: number
  card_expected: number
  card_terminal_total: number
  qr_total: number
  when_label: string
  pt_name: string
  display: DisplayRow[]
  back: BackRow[]
  all_tally: boolean
  is_test?: boolean
  /** The cash breakdown the server stored (the PT's own count, echoed back). */
  cash_breakdown?: CashBreakdown
  /** The shift's business day, YYYY-MM-DD (Malaysia time). */
  business_day?: string
  /** True when the day closed (no incoming PT). */
  closed_day?: boolean
  /** Gift sets sold (closing: the day; handover: the shift). Only at a kiosk that sells them. */
  gift_sets?: number
}

export interface CmCartLine { key: string; qty: number }

export interface SalePayload {
  client_id: string
  shift_id: string
  staff_id: string // the PT ringing the sale (stamped on the sale)
  payment: CmPayment
  lines: CmCartLine[]
  /** Gift sets: the pair's tile id (the server adds the patch). Missing on sales queued before gift sets. */
  gift_sets?: GiftSetInput[]
  discount_id: string | null
  /** Xocks Card code (one discount per sale: never with discount_id). */
  voucher_code?: string | null
  cash_received?: number | null
  offline: boolean
}
export interface VoidPayload { client_id: string; shift_id: string; staff_id: string; sale_id: string; reason: string }
export interface RefillPayload { client_id: string; shift_id: string; staff_id: string; items: { product_id: string; qty: number }[] }
/** The handover: the outgoing PT's blind count closes the shift; the incoming PT agrees or flags. */
export interface EndPayload {
  client_id: string
  shift_id: string
  outgoing_staff_id: string
  incoming_staff_id: string | null // null = last shift of the day (back counted)
  display: { product_id: string; counted: number }[]
  back: { product_id: string; counted: number }[] | null
  cash_counted: number
  /** Cash by denomination. Must add up to cash_counted to the sen (CM:CASH_MISMATCH). */
  cash_breakdown: CashBreakdown
  card_terminal_total: number
  flags: string[]
  recounts: { product_id: string; count_a: number; count_b: number }[]
  keep_helper: boolean
}
/** A damaged sock taken off sale (not a sale: no money). `photo` is a compressed JPEG data URL. */
export interface WriteoffPayload {
  client_id: string
  shift_id: string
  staff_id: string
  product_id: string
  qty: number
  zone: 'display' | 'back'
  reason: 'failed_patch' | 'damaged' | 'other'
  note: string | null
  photo: string
  offline: boolean
}
/** An online customer's swap (not a sale: no money). Pairs given = pairs returned. */
export interface ExchangePayload {
  client_id: string
  shift_id: string
  staff_id: string
  customer_name: string
  customer_phone: string | null
  note: string | null
  returned: { product_id: string; qty: number }[]
  given: { product_id: string; qty: number; zone: 'display' | 'back' }[]
  photo: string
  offline: boolean
}
export type QueuePayload = SalePayload | VoidPayload | RefillPayload | EndPayload | WriteoffPayload | ExchangePayload
export type QueueKind = 'sale' | 'void' | 'refill' | 'end_shift' | 'writeoff' | 'exchange'

export interface QueueItem {
  id: string // = payload.client_id (the idempotency key)
  kind: QueueKind
  payload: QueuePayload
  shiftId: string | null
  createdAt: number
  attempts: number
  status: 'pending' | 'needs_attention'
  message?: string
  summary: string
  total?: number // sales: the total at the till, for the "today" figures
  payment?: CmPayment
  /**
   * Set once the server refused the item for good (its shift closed, or its PT / mode no
   * longer fits): the next sync sends it to the admin's parked list instead of the shift.
   * It stays on this phone until the server confirms the parked copy is saved.
   */
  park?: { code: ParkCode; message: string }
  /** The kiosk it was made at (cm_kiosks.code). Missing on items queued before kiosks: Central Market. */
  kiosk?: string
}

/** An item this phone handed to the admin (kept briefly so the Sync list can say so). No figures. */
export interface ParkedNote { id: string; kind: QueueKind; summary: string; madeAt: number; parkedAt: number }

export interface SaleRecord {
  client_id: string
  shiftId: string
  saleId: string | null
  saleNo: number | null
  total: number
  payment: CmPayment
  lines: { key: string; name: string; qty: number }[]
  createdAt: number
  voided?: boolean
}

export interface LastResult { shiftId: string; at: number; response: EndResponse }
