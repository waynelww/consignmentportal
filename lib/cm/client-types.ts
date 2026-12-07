// Central Market phone (client) types. Shared by the offline queue, the sync
// loop and the /cm screens. Pure types only: safe to import in the browser.
import type { PosDiscount } from '@/lib/pos/discounts'
import type { PosProduct } from '@/lib/pos/catalog'

export type CmPayment = 'cash' | 'card' | 'qr'
export type CmScreen = 'home' | 'sell' | 'refill' | 'end' | 'start' | 'void' | 'result'

export interface CmStaff { id: string; name: string }

export interface CmZone {
  product_id: string
  sku: string
  name: string
  category: string
  price: number
  image_url: string | null
  barcode: string | null
  active: boolean
  // The server sends the expected figures here too. The blind count must never show them.
  display: number
  back: number
  par: number
}

export interface CmCatalog {
  tiles: PosProduct[]
  zones: CmZone[]
  discounts: PosDiscount[]
}

export interface CmHandoverRow { product_id: string; sku: string; name: string; counted: number }

export interface CmState {
  staff: CmStaff
  live: boolean
  default_float: number
  first_of_day: boolean
  open_shift: { id: string; staff_id: string; staff_name: string; opening_float: number; started_at: string; mine: boolean } | null
  handover: { shift_id: string; ended_at: string; display: CmHandoverRow[] } | null
  today: { business_day: string; sales_count: number; total: number; cash: number; card: number; qr: number; voided_count: number }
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
}

export interface CmCartLine { key: string; qty: number }

export interface SalePayload {
  client_id: string
  shift_id: string
  payment: CmPayment
  lines: CmCartLine[]
  discount_id: string | null
  cash_received?: number | null
  offline: boolean
}
export interface VoidPayload { client_id: string; shift_id: string; sale_id: string; reason: string }
export interface RefillPayload { client_id: string; shift_id: string; items: { product_id: string; qty: number }[] }
export interface EndPayload {
  client_id: string
  shift_id: string
  display: { product_id: string; counted: number }[]
  back: { product_id: string; counted: number }[] | null
  closing: boolean
  cash_counted: number
  card_terminal_total: number
}
export type QueuePayload = SalePayload | VoidPayload | RefillPayload | EndPayload
export type QueueKind = 'sale' | 'void' | 'refill' | 'end_shift'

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
}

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
