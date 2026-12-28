// Order tracker types (docs/OPERATOR_HANDBOOK.md, "Order tracker").

export const STAGES = [
  'placed_paid', 'in_flexship', 'label', 'picked_up', 'in_transit', 'out_for_delivery',
  'delivered', 'check_in_due', 'done', 'refused', 'cancelled',
] as const
export type Stage = (typeof STAGES)[number]

export const STAGE_LABELS: Record<Stage, string> = {
  placed_paid: 'Paid',
  in_flexship: 'In Flexship',
  label: 'Label made',
  picked_up: 'Picked up',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  check_in_due: 'Check-in due',
  done: 'Done',
  refused: 'Refused by Flexship',
  cancelled: 'Cancelled',
}

/** Stages still on the way to the customer (time targets apply). */
export const BEFORE_DELIVERY: Stage[] = ['placed_paid', 'in_flexship', 'label', 'picked_up', 'in_transit', 'out_for_delivery', 'refused']

/** Tracker case types. 'escalation' is reserved for the customer service AI. */
export const TRACKER_CASE_TYPES = [
  'refused_by_flexship', 'insufficient_stock', 'fulfilled_not_shipped', 'not_shipped',
  'not_picked_up', 'stuck', 'problem_scan', 'late_delivery', 'tracking_not_in_shopify',
  'missed_ship_by',
] as const
export type TrackerCaseType = (typeof TRACKER_CASE_TYPES)[number]
/**
 * 'flexship_link_down' is one case for the whole shop (Flexship stopped pulling Shopify orders),
 * attached to the oldest missing order; it is opened and closed by the link check in sync.ts,
 * never by expectedCases.
 */
export type CaseType = TrackerCaseType | 'flexship_link_down' | 'escalation'

export const CASE_TYPE_LABELS: Record<CaseType, string> = {
  refused_by_flexship: 'Refused by Flexship',
  insufficient_stock: 'Insufficient stock',
  fulfilled_not_shipped: 'Fulfilled in Shopify, not shipped',
  not_shipped: 'No label yet',
  not_picked_up: 'Not picked up by J&T',
  stuck: 'No J&T scan for 48 h',
  problem_scan: 'J&T problem scan',
  late_delivery: 'Late delivery',
  tracking_not_in_shopify: 'Shipped, tracking not in Shopify',
  missed_ship_by: 'Missed ship-by',
  flexship_link_down: 'Flexship stopped pulling orders',
  escalation: 'Escalation',
}

/** Case types that send an instant in-app notification when they open. */
export const INSTANT_ALERT_TYPES: TrackerCaseType[] = ['refused_by_flexship', 'insufficient_stock', 'fulfilled_not_shipped', 'problem_scan', 'tracking_not_in_shopify', 'missed_ship_by']

/** Where a parcel is stuck (said in every open case's summary). */
export const STUCK_AT = [
  'Shopify → Flexship',
  'TikTok → Flexship',
  'Shopee → Flexship',
  'Flexship (not packed)',
  'Flexship (packed, not handed to courier)',
  'Flexship → Shopify (tracking not updated)',
  'Courier (not picked up)',
  'Courier (in transit, no scan)',
  'Courier (problem scan)',
  'Office (sent by hand)',
] as const
export type StuckAt = (typeof STUCK_AT)[number]
/** Who to chase about it. */
export type ChaseWho = 'Flexship' | 'Courier' | 'Office'

export type CaseStatus = 'open' | 'acknowledged' | 'resolved' | 'auto_resolved'
export const OPEN_CASE_STATUSES: CaseStatus[] = ['open', 'acknowledged']

export type EventSource = 'shopify' | 'flexship' | 'courier' | 'tiktok' | 'shopee'

/** Sales channels the tracker follows. Web = Shopify. */
export const CHANNELS = ['web', 'tiktok', 'shopee'] as const
export type Channel = (typeof CHANNELS)[number]
export const CHANNEL_LABELS: Record<Channel, string> = { web: 'Web', tiktok: 'TikTok', shopee: 'Shopee' }
export const isMarketplace = (c: string | null | undefined): c is 'tiktok' | 'shopee' => c === 'tiktok' || c === 'shopee'
export const channelOf = (c: string | null | undefined): Channel => (c === 'tiktok' || c === 'shopee' ? c : 'web')
export type EventKind =
  | 'placed' | 'paid' | 'imported' | 'refused' | 'insufficient_stock' | 'label' | 'picked_up'
  | 'departed' | 'arrived' | 'out_for_delivery' | 'delivered' | 'problem' | 'fulfilled_in_shopify'
  | 'cancelled'

export type Region = 'peninsula' | 'east'

/** A row of public.order_tracking. */
export interface OrderRow {
  id: string
  /** null for TikTok / Shopee rows (they carry marketplace_order_id). */
  shopify_order_id: string | null
  /** TikTok order id / Shopee order SN (null for web rows). */
  marketplace_order_id?: string | null
  /** The platform's ship-by time (TikTok / Shopee). */
  ship_by_at?: string | null
  order_name: string
  channel: string
  placed_at: string | null
  paid_at: string | null
  customer_name: string | null
  email: string | null
  phone: string | null
  ship_state: string | null
  region: Region | null
  shopify_fulfilled_at: string | null
  shopify_tracking_no: string | null
  shopify_cancelled: boolean
  flexship_status: string | null
  flexship_refused_reason: string | null
  flexship_stock_issue: boolean
  flexship_read_at: string | null
  label_at: string | null
  tracking_no: string | null
  courier: string | null
  picked_up_at: string | null
  last_scan_at: string | null
  last_scan_place: string | null
  out_for_delivery_at: string | null
  delivered_at: string | null
  problem_scan_at: string | null
  checked_in_at: string | null
  stage: Stage
  due_at: string | null
  is_test: boolean
  created_at: string
  updated_at: string
}

export interface EventRow {
  id?: string
  order_tracking_id: string
  at: string
  source: EventSource
  kind: EventKind
  place: string | null
  raw_label: string | null
}

export interface CaseRow {
  id: string
  case_no: string
  order_tracking_id: string | null
  order_name: string | null
  channel: string | null
  type: CaseType
  status: CaseStatus
  source: 'tracker' | 'customer'
  customer_name: string | null
  email: string | null
  phone: string | null
  summary: string
  opened_at: string
  acknowledged_at: string | null
  resolved_at: string | null
  resolved_by: string | null
  promised_update_at: string | null
  customer_words: string | null
  ai_tried: string | null
  compensation: string | null
  updated_at: string
}

export interface CaseEventRow {
  id: string
  case_id: string
  at: string
  actor: string
  kind: 'opened' | 'note' | 'status_change' | 'alert_sent' | 'auto_resolved'
  body: string | null
}

export interface Targets {
  labelHours: number
  pickupHours: number
  scanGapHours: number
  deliveryDaysPeninsula: number
  deliveryDaysEast: number
  /**
   * Customer check-ins (setting order_checkin_enabled, default off since 18 Dec 2026: they
   * belong to the later CS build). Off: a delivered order is done, with no check-in stage, case
   * or line.
   */
  checkinEnabled: boolean
  checkinDays: number
  /** A check-in is only due for an order delivered within this many days; older deliveries go straight to done. */
  checkinWindowDays: number
  /** "HH:MM" MYT, sorted. */
  dispatchBatches: string[]
}
