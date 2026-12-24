// The order page's Paid → Packed → Shipped → Delivered line, from the order's facts (pure, no
// clock: pinned by scripts/test-order-tracker.ts).
//   Paid       Shopify paid time.
//   Packed     label made: the Flexship label / Delivery Order time (label_at).
//   Shipped    ONLY when the courier has the parcel: the first courier pickup / scan, or Flexship
//              says Stock Out / Delivered. A label (or a Shopify fulfillment) alone is NOT shipped
//              (#28121, 24 Dec 2026: label made 21 Dec 9:16am, no J&T scan, was shown as shipped).
//              Sent by hand with no tracking number: shipped when Shopify was fulfilled.
//   Delivered  courier / Flexship delivered time.
// A later step done means the earlier ones are done too (their time may be unknown).
// The red "due <time>" is shown on the current step only, from the order's late list (the same
// due times as the open problems), by each item's step.
import { flexshipHandedOver } from './stages'

export type StepKey = 'paid' | 'packed' | 'shipped' | 'delivered'
export const STEP_KEYS: StepKey[] = ['paid', 'packed', 'shipped', 'delivered']
export const STEP_LABELS: Record<StepKey, string> = { paid: 'Paid', packed: 'Packed', shipped: 'Shipped', delivered: 'Delivered' }

export interface ProgressFacts {
  stage: string
  paid_at: string | null
  label_at?: string | null
  picked_up_at?: string | null
  delivered_at: string | null
  sent_at: string | null
  flexship_status: string | null
  sent_by_hand: boolean
  tracking_no: string | null
  timeline: { at: string; source: string; kind: string }[]
  late: { what: string; step?: string | null; due_at: string }[]
}

export interface ProgressStep {
  key: StepKey
  done: boolean
  /** When it happened, if known. */
  at: string | null
  /** Current step only, when it is past due: the due time from the late list. */
  due_at: string | null
}

export interface Progress { steps: ProgressStep[]; current: StepKey | null }

const COURIER_KINDS = ['picked_up', 'departed', 'arrived', 'out_for_delivery', 'delivered', 'problem']

export function orderProgress(f: ProgressFacts): Progress {
  const first = (pred: (e: ProgressFacts['timeline'][number]) => boolean) => f.timeline.find(pred)?.at ?? null
  const handNoTracking = f.sent_by_hand && !f.tracking_no

  const paidAt = f.paid_at
  const deliveredAt = f.delivered_at ?? first((e) => e.kind === 'delivered')
  const courierAt = f.picked_up_at ?? first((e) => e.source === 'courier' && COURIER_KINDS.includes(e.kind))
  const shippedAt = courierAt ?? (handNoTracking ? f.sent_at : null)
  const packedAt = f.label_at ?? first((e) => e.kind === 'label') ?? (f.sent_by_hand ? f.sent_at : null)

  const delivered = !!deliveredAt
  const shipped = delivered || !!shippedAt || flexshipHandedOver(f.flexship_status)
  const packed = shipped || !!packedAt
  const paid = packed || !!paidAt

  const steps: ProgressStep[] = [
    { key: 'paid', done: paid, at: paidAt, due_at: null },
    { key: 'packed', done: packed, at: packedAt, due_at: null },
    { key: 'shipped', done: shipped, at: shippedAt, due_at: null },
    { key: 'delivered', done: delivered, at: deliveredAt, due_at: null },
  ]
  if (f.stage === 'cancelled' || f.stage === 'done') return { steps, current: null }
  const current = steps.find((s) => !s.done)?.key ?? null
  if (current) {
    // The earliest past-due item for this step (the same time the matching problem shows).
    const dues = f.late.filter((l) => l.step === current).map((l) => l.due_at).sort()
    steps.find((s) => s.key === current)!.due_at = dues[0] ?? null
  }
  return { steps, current }
}
