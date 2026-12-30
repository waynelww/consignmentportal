// Offline sales: totals for one period and one scope (everywhere, all stores, or one place).
// PURE. Money in and out: sen inside, RM in the result.
import { addDays } from '../cm/range'
import { ITEM_LABELS, type Facts, type ItemType, type NotCounted, type Payment, type PlaceGroup, type Refunded, type Sale, type Voided } from './facts'
import { previousPeriod } from './periods'

/** Scope: '' = everywhere, 'stores' = every consignment store, else one place key. */
export const ALL_STORES = 'stores'
export const inScope = (scope: string, x: { place: string; group: PlaceGroup }): boolean =>
  scope === '' || (scope === ALL_STORES ? x.group === 'store' : x.place === scope)

export interface Bucket { from: string; to: string; counter: number; event: number; store: number }
export interface PlaceRow { key: string; label: string; group: PlaceGroup; rm: number; sales: number; pairs: number; prev_rm: number; places?: number; target?: number }
export interface ColourRow { key: string; sku: string; colour: string; image: string | null; qty: number; rm: number }
export interface TypeRow { key: ItemType; label: string; qty: number; rm: number; colours: ColourRow[]; more: number }
export interface StaffRow { id: string; name: string; places: string[]; rm: number; sales: number; pairs: number; days: number }
export interface RecentRow { id: string; ref: string; label: string; group: PlaceGroup; day: string; at: string | null; rm: number; payment: Payment; staff: string; items: string }
export interface IssueRow { kind: 'void' | 'refund'; ref: string; label: string; day: string; at: string; rm: number; note: string }

export interface OfflineSummary {
  from: string; to: string; prev_from: string; prev_to: string; scope: string; scope_label: string
  /** Set when the period ends today: the earlier period stops at the same time of day (HH:MM, MYT). */
  until: string | null
  rm: number; sales: number; pairs: number; prev_rm: number; prev_sales: number; today_rm: number | null
  bucket: 'day' | 'week' | 'month'
  chart: Bucket[]
  hours: { hour: number; rm: number; sales: number }[]
  untimed_rm: number
  places: PlaceRow[]
  types: TypeRow[]
  staff: StaffRow[]
  no_staff_rm: number
  payments: Record<Payment, number>
  recent: RecentRow[]
  issues: IssueRow[]
  exchanges: { count: number; pairs: number }
  not_counted: { label: string; reason: NotCounted['reason']; count: number; rm: number }[]
  /** The event's saved target; only when the period covers the whole event so far. */
  target: number | null
}

const rm = (v: number) => v / 100
const MYT = 8 * 3600_000
export const mytHour = (iso: string): number => new Date(Date.parse(iso) + MYT).getUTCHours()
export const mytTime = (iso: string): string => new Date(Date.parse(iso) + MYT).toISOString().slice(11, 16)
export const mytDayOf = (iso: string): string => new Date(Date.parse(iso) + MYT).toISOString().slice(0, 10)

const DAY_LIMIT = 45
const WEEK_LIMIT = 190
const COLOURS_SHOWN = 12

function buckets(from: string, to: string): { kind: 'day' | 'week' | 'month'; list: Bucket[]; indexOf: (day: string) => number } {
  const n = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
  const kind = n <= DAY_LIMIT ? 'day' : n <= WEEK_LIMIT ? 'week' : 'month'
  const startOf = (d: string) => kind === 'day' ? d : kind === 'month' ? `${d.slice(0, 7)}-01` : addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7))
  const index = new Map<string, number>()
  const list: Bucket[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const k = startOf(d)
    const i = index.get(k)
    if (i == null) { index.set(k, list.length); list.push({ from: d, to: d, counter: 0, event: 0, store: 0 }) } else list[i].to = d
  }
  return { kind, list, indexOf: (day) => index.get(startOf(day)) ?? -1 }
}

export interface SummaryInput {
  facts: Facts
  from: string
  to: string
  scope?: string
  now: Date
  /** Whole-event RM target per event id. */
  eventTargets?: Record<string, { rm: number; from: string; to: string }>
}

export function summarise(input: SummaryInput): OfflineSummary {
  const { facts, from, to, now } = input
  const scope = input.scope ?? ''
  const prev = previousPeriod(from, to)
  const nowIso = now.toISOString()
  const today = mytDayOf(nowIso)
  const until = to === today ? mytTime(nowIso) : null

  const cur: Sale[] = [], before: Sale[] = []
  for (const s of facts.sales) {
    if (s.day >= from && s.day <= to) cur.push(s)
    // The period being compared stops at the same time of day, so a morning is never compared
    // with a full day. Store sales have no time of sale, so they stay whole.
    else if (s.day >= prev.from && s.day <= prev.to && !(until && s.day === prev.to && s.at && mytTime(s.at) > until)) before.push(s)
  }
  const mine = cur.filter((s) => inScope(scope, s))
  const mineBefore = before.filter((s) => inScope(scope, s))
  const sum = (list: { sen: number }[]) => list.reduce((a, s) => a + s.sen, 0)
  const pairsOf = (s: Sale) => s.lines.reduce((a, l) => a + l.pairs, 0)

  // Chart + hours
  const b = buckets(from, to)
  const hours = new Map<number, { sen: number; sales: number }>()
  let untimed = 0
  for (const s of mine) {
    const i = b.indexOf(s.day)
    if (i >= 0) b.list[i][s.group] += s.sen
    if (s.at) { const h = mytHour(s.at); const x = hours.get(h) ?? { sen: 0, sales: 0 }; x.sen += s.sen; x.sales++; hours.set(h, x) } else untimed += s.sen
  }

  // Places. Everywhere: the stores fold into one row; inside "stores" each store has its own.
  type P = { key: string; label: string; group: PlaceGroup; sen: number; sales: number; pairs: number; prev: number; places: Set<string> }
  const places = new Map<string, P>()
  const placeOf = (s: Sale): P => {
    const fold = scope === '' && s.group === 'store'
    const key = fold ? ALL_STORES : s.place
    let p = places.get(key)
    if (!p) { p = { key, label: fold ? 'Consignment stores' : s.label, group: s.group, sen: 0, sales: 0, pairs: 0, prev: 0, places: new Set() }; places.set(key, p) }
    return p
  }
  for (const s of mine) { const p = placeOf(s); p.sen += s.sen; p.sales++; p.pairs += pairsOf(s); p.places.add(s.place) }
  for (const s of mineBefore) placeOf(s).prev += s.sen

  const targetOf = (key: string): number | undefined => {
    const e = key.startsWith('event:') ? input.eventTargets?.[key.slice(6)] : undefined
    return e && e.rm > 0 && from <= e.from && to >= (e.to > today ? today : e.to) ? e.rm : undefined
  }
  const placeRows: PlaceRow[] = [...places.values()]
    .map((p) => ({ key: p.key, label: p.label, group: p.group, rm: rm(p.sen), sales: p.sales, pairs: p.pairs, prev_rm: rm(p.prev), ...(p.key === ALL_STORES ? { places: p.places.size } : {}), ...(targetOf(p.key) ? { target: targetOf(p.key) } : {}) }))
    .sort((x, y) => y.rm - x.rm || y.prev_rm - x.prev_rm || x.label.localeCompare(y.label))

  // Items
  type T = { qty: number; sen: number; colours: Map<string, { sku: string; names: Map<string, number>; image: string | null; qty: number; sen: number }> }
  const types = new Map<ItemType, T>()
  for (const s of mine) for (const l of s.lines) {
    const t = types.get(l.type) ?? { qty: 0, sen: 0, colours: new Map() }
    t.qty += l.qty; t.sen += l.sen
    const c = t.colours.get(l.key) ?? { sku: l.sku, names: new Map(), image: null, qty: 0, sen: 0 }
    c.qty += l.qty; c.sen += l.sen; c.image ??= l.image
    c.names.set(l.colour, (c.names.get(l.colour) ?? 0) + l.qty)
    t.colours.set(l.key, c)
    types.set(l.type, t)
  }
  const typeRows: TypeRow[] = [...types.entries()].map(([key, t]) => {
    const all = [...t.colours.entries()]
      .map(([k, c]) => ({ key: k, sku: c.sku, colour: [...c.names.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0][0], image: c.image, qty: c.qty, rm: rm(c.sen) }))
      .sort((x, y) => y.qty - x.qty || y.rm - x.rm || x.key.localeCompare(y.key, undefined, { numeric: true }))
    return { key, label: ITEM_LABELS[key], qty: t.qty, rm: rm(t.sen), colours: all.slice(0, COLOURS_SHOWN), more: Math.max(0, all.length - COLOURS_SHOWN) }
  }).sort((x, y) => y.rm - x.rm || y.qty - x.qty)

  // Part-timers (tills only: Shopify POS rang everything under one login)
  const staff = new Map<string, { name: string; places: Set<string>; sen: number; sales: number; pairs: number; days: Set<string> }>()
  let noStaff = 0
  const payments: Record<Payment, number> = { cash: 0, card: 0, qr: 0, other: 0, unknown: 0 }
  for (const s of mine) {
    payments[s.payment] += s.sen
    if (!s.staff) { noStaff += s.sen; continue }
    const p = staff.get(s.staff.id) ?? { name: s.staff.name, places: new Set<string>(), sen: 0, sales: 0, pairs: 0, days: new Set<string>() }
    p.places.add(s.label); p.sen += s.sen; p.sales++; p.pairs += pairsOf(s); p.days.add(s.day)
    staff.set(s.staff.id, p)
  }

  const inPeriod = <X extends { day: string; place: string; group: PlaceGroup }>(list: X[]) => list.filter((x) => x.day >= from && x.day <= to && inScope(scope, x))
  const issues: IssueRow[] = [
    ...inPeriod<Voided>(facts.voided).map((v) => ({ kind: 'void' as const, ref: v.ref, label: v.label, day: v.day, at: v.at, rm: rm(v.sen), note: [v.reason, v.staff].filter(Boolean).join(' · ') })),
    ...inPeriod<Refunded>(facts.refunded).map((r) => ({ kind: 'refund' as const, ref: r.ref, label: r.label, day: r.day, at: r.at, rm: rm(r.sen), note: 'Refunded in Shopify' })),
  ].sort((x, y) => y.at.localeCompare(x.at))
  const exchanges = facts.exchanges.filter((x) => x.day >= from && x.day <= to && inScope(scope, { place: x.place, group: 'counter' }))

  const nc = new Map<string, { label: string; reason: NotCounted['reason']; count: number; sen: number }>()
  for (const x of inPeriod<NotCounted>(facts.notCounted)) {
    const k = `${x.place}|${x.reason}`
    const e = nc.get(k) ?? { label: x.label, reason: x.reason, count: 0, sen: 0 }
    e.count++; e.sen += x.sen; nc.set(k, e)
  }

  const recent: RecentRow[] = [...mine]
    .sort((x, y) => y.day.localeCompare(x.day) || (y.at ?? '').localeCompare(x.at ?? '') || y.id.localeCompare(x.id))
    .slice(0, 30)
    .map((s) => ({ id: s.id, ref: s.ref, label: s.label, group: s.group, day: s.day, at: s.at, rm: rm(s.sen), payment: s.payment, staff: s.staff?.name ?? '', items: s.lines.map((l) => `${l.qty} × ${l.sku ? `${l.sku} ` : ''}${l.colour}`).join(', ') }))

  const label = scope === '' ? 'All offline' : scope === ALL_STORES ? 'Consignment stores' : (facts.sales.find((s) => s.place === scope)?.label ?? facts.voided.find((v) => v.place === scope)?.label ?? 'This place')
  return {
    from, to, prev_from: prev.from, prev_to: prev.to, scope, scope_label: label, until,
    rm: rm(sum(mine)), sales: mine.length, pairs: mine.reduce((a, s) => a + pairsOf(s), 0),
    prev_rm: rm(sum(mineBefore)), prev_sales: mineBefore.length,
    today_rm: from !== to && to === today ? rm(sum(mine.filter((s) => s.day === today))) : null,
    bucket: b.kind,
    chart: b.list.map((x) => ({ ...x, counter: rm(x.counter), event: rm(x.event), store: rm(x.store) })),
    hours: [...hours.entries()].sort(([x], [y]) => x - y).map(([hour, v]) => ({ hour, rm: rm(v.sen), sales: v.sales })),
    untimed_rm: rm(untimed),
    places: placeRows, types: typeRows,
    staff: [...staff.entries()].map(([id, p]) => ({ id, name: p.name, places: [...p.places], rm: rm(p.sen), sales: p.sales, pairs: p.pairs, days: p.days.size })).sort((x, y) => y.rm - x.rm || x.name.localeCompare(y.name)),
    no_staff_rm: rm(noStaff),
    payments: { cash: rm(payments.cash), card: rm(payments.card), qr: rm(payments.qr), other: rm(payments.other), unknown: rm(payments.unknown) },
    recent, issues,
    exchanges: { count: exchanges.length, pairs: exchanges.reduce((a, x) => a + x.pairs, 0) },
    not_counted: [...nc.values()].map((x) => ({ label: x.label, reason: x.reason, count: x.count, rm: rm(x.sen) })),
    target: targetOf(scope) ?? null,
  }
}

/** Payment totals once Shopify's own payment names are known (order id → name). */
export function withShopifyPayments(facts: Facts, methods: ReadonlyMap<string, Payment>): Facts {
  return { ...facts, sales: facts.sales.map((s) => (s.source === 'shopify' && methods.has(s.id) ? { ...s, payment: methods.get(s.id)! } : s)) }
}

/** Places that should sell offline but have no till, event or store in XCMS yet. */
const EXPECTED: { label: string; match: RegExp; note: string }[] = [
  { label: 'Isetan', match: /isetan/i, note: 'Nothing from this counter reaches XCMS or Shopify yet.' },
  { label: 'Sunway Pyramid', match: /sunway pyramid/i, note: 'No till in XCMS yet. Once it sells as an XCMS event named "Sunway Pyramid", it shows here by itself.' },
]
export const OUTRIGHT_NOTE = { label: 'Outright stores', note: 'They buy the socks up front, so XCMS has no record of what they sell on.' }
export function notLinked(knownNames: string[]): { label: string; note: string }[] {
  return [...EXPECTED.filter((e) => !knownNames.some((n) => e.match.test(n))).map(({ label, note }) => ({ label, note })), OUTRIGHT_NOTE]
}
