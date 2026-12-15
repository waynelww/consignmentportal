// Event close report: the numbers and the CSV, from live data. Pure.
// Built on the event page's own figures (POS sales, bonus tiers, MVP, write-offs,
// event stock, packing checklist, photos). Nothing is stored: the report reads
// live data each time. Test events report on their own page only.
import { summariseProductsSold, TYPE_LABELS, type SoldItem, type SoldSale } from '../pos/products-sold'
import { ALL_DAYS } from '../pos/sales-summary'
import { teamGoalAmount } from '../pos/goal'
import { fmtRM } from './target-calc'

export interface ReportSale extends Omit<SoldSale, 'items'> {
  id: string
  items: (SoldItem & { is_pair: boolean })[]
  staff_id: string
  staff_name: string
  total: number
  payment_method: 'cash' | 'card' | 'qr'
}
export interface ReportPersonDay { staff_id: string; name: string; day: string; total: number; tier: 0 | 1 | 2 | 3; bonus: number }
export interface ReportWriteoff { event_day: string; staff: string; sku: string; name: string; qty: number; reason_label: string; voided: boolean }
export interface ReportItem {
  sku: string; name: string; added: number; sold_pos: number; sold_outside: number; removed: number
  written_off: number; returned: number | null; left: number
}
export interface ReportPackLine { name: string; needed: number; returned: number | null; missing: number | null }
export interface ReportLoss { name: string; qty: number; reason: string; by: string | null; at: string }

export interface CloseReportInput {
  eventName: string
  status: string
  isTest: boolean
  days: string[]                       // event days, ascending
  sales: ReportSale[]                  // all sales (voided included; excluded here)
  personDays: ReportPersonDay[]        // per part-timer per day, from the POS sales API
  fixedCost: number | null             // null = no target saved
  profitUnlock: number
  mvp: { staff_id: string; name: string; average: number; days: number } | null
  mvpReward: number
  writeoffs: ReportWriteoff[]
  items: ReportItem[]
  pack: { lines: ReportPackLine[]; losses: ReportLoss[] } | null
  photos: { out: number; back: number } | null
  similar: { count: number; low: number; high: number; median: number } | null
}

export interface CloseReport {
  headline: {
    totalSales: number; pairs: number; sales: number
    fixedCost: number | null; profit: number | null
    teamGoal: number | null; goalReached: boolean | null; goalDay: string | null
    similarPosition: 'below' | 'within' | 'above' | null
    similar: CloseReportInput['similar']
  }
  byDay: { day: string; sales: number; crew: number; perCrew: number | null }[]
  partTimers: {
    name: string; daysWorked: number; total: number; averagePerDay: number
    bestDay: { day: string; total: number } | null
    bonusPerDay: { day: string; tier: number; bonus: number }[]
    bonusTotal: number; mvpReward: number; payable: number
  }[]
  bonusTotal: number
  mvpPayable: { name: string; reward: number } | null
  stock: {
    types: { label: string; qty: number }[]
    topColours: { colour: string; sku: string; qty: number }[]
    totals: { added: number; sold: number; writtenOff: number; returned: number; left: number }
    rows: ReportItem[]
  }
  writeoffs: { entries: number; qty: number; byPerson: { name: string; qty: number }[] }
  packing: { missingOnBack: ReportPackLine[]; losses: ReportLoss[] } | null
  photos: { out: number; back: number } | null
}

const r2 = (n: number) => Math.round(n * 100) / 100
const live = (s: ReportSale) => !s.voided_at

export function buildCloseReport(input: CloseReportInput): CloseReport {
  const liveSales = input.sales.filter(live)
  const totalSales = r2(liveSales.reduce((a, s) => a + s.total, 0))
  const pairs = liveSales.reduce((a, s) => a + s.items.reduce((x, i) => x + (i.is_pair ? i.qty : 0), 0), 0)
  const teamGoal = input.fixedCost == null ? null : teamGoalAmount(input.fixedCost, input.profitUnlock)
  const profit = input.fixedCost == null ? null : r2(totalSales - input.fixedCost)

  // Day by day: sales, crew (part-timers with a live sale that day), sales per crew.
  const days = [...input.days].sort()
  let running = 0
  let goalDay: string | null = null
  const byDay = days.map((day) => {
    const daySales = liveSales.filter((s) => s.event_day === day)
    const sales = r2(daySales.reduce((a, s) => a + s.total, 0))
    const crew = new Set(daySales.map((s) => s.staff_id)).size
    running += sales
    if (goalDay == null && teamGoal != null && running + 0.0001 >= teamGoal) goalDay = day
    return { day, sales, crew, perCrew: crew > 0 ? r2(sales / crew) : null }
  })
  const goalReached = teamGoal == null ? null : totalSales + 0.0001 >= teamGoal

  let similarPosition: CloseReport['headline']['similarPosition'] = null
  if (input.similar && input.similar.count > 0) {
    similarPosition = totalSales < input.similar.low ? 'below' : totalSales > input.similar.high ? 'above' : 'within'
  }

  // Part-timers: days worked = days with a live sale; bonus per day from the POS API tiers.
  const people = new Map<string, { name: string; total: number; days: Set<string>; best: { day: string; total: number } | null; bonusPerDay: { day: string; tier: number; bonus: number }[] }>()
  for (const s of liveSales) {
    const p = people.get(s.staff_id) ?? { name: s.staff_name, total: 0, days: new Set<string>(), best: null, bonusPerDay: [] }
    p.total += s.total
    p.days.add(s.event_day)
    people.set(s.staff_id, p)
  }
  // Best day per person: the highest day total.
  const dayTotals = new Map<string, number>()
  for (const s of liveSales) dayTotals.set(`${s.staff_id}|${s.event_day}`, (dayTotals.get(`${s.staff_id}|${s.event_day}`) ?? 0) + s.total)
  for (const [k, t] of dayTotals) {
    const [staffId, day] = k.split('|')
    const p = people.get(staffId)
    if (!p) continue
    if (!p.best || t > p.best.total) p.best = { day, total: r2(t) }
  }
  for (const pd of input.personDays) {
    const p = people.get(pd.staff_id)
    if (p) p.bonusPerDay.push({ day: pd.day, tier: pd.tier, bonus: r2(pd.bonus) })
  }
  const partTimers = [...people.entries()].map(([staffId, p]) => {
    const bonusTotal = r2(p.bonusPerDay.reduce((a, b) => a + b.bonus, 0))
    const mvpReward = input.mvp?.staff_id === staffId ? input.mvpReward : 0
    return {
      name: p.name,
      daysWorked: p.days.size,
      total: r2(p.total),
      averagePerDay: p.days.size ? r2(p.total / p.days.size) : 0,
      bestDay: p.best,
      bonusPerDay: p.bonusPerDay.sort((a, b) => a.day.localeCompare(b.day)),
      bonusTotal,
      mvpReward,
      payable: r2(bonusTotal + mvpReward),
    }
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  const bonusTotal = r2(partTimers.reduce((a, p) => a + p.bonusTotal, 0))
  const mvpRow = partTimers.find((p) => p.mvpReward > 0)
  const mvpPayable = mvpRow ? { name: mvpRow.name, reward: mvpRow.mvpReward } : null

  // Stock: pairs by type (POS sales), top 10 colours, event stock totals.
  const products = summariseProductsSold(input.sales.filter(live), ALL_DAYS)
  const colourRows = products.types.flatMap((t) => t.colours.map((c) => ({ colour: c.colour, sku: c.sku, qty: c.qty })))
  const topColours = colourRows.sort((a, b) => b.qty - a.qty || a.colour.localeCompare(b.colour)).slice(0, 10)
  const totals = input.items.reduce((a, i) => ({
    added: a.added + i.added,
    sold: a.sold + i.sold_pos + i.sold_outside,
    writtenOff: a.writtenOff + i.written_off,
    returned: a.returned + (i.returned ?? 0),
    left: a.left + i.left,
  }), { added: 0, sold: 0, writtenOff: 0, returned: 0, left: 0 })

  const wLive = input.writeoffs.filter((w) => !w.voided)
  const byPerson = new Map<string, number>()
  for (const w of wLive) byPerson.set(w.staff, (byPerson.get(w.staff) ?? 0) + w.qty)

  return {
    headline: {
      totalSales, pairs, sales: liveSales.length, fixedCost: input.fixedCost, profit,
      teamGoal, goalReached, goalDay, similarPosition, similar: input.similar,
    },
    byDay,
    partTimers,
    bonusTotal,
    mvpPayable,
    stock: {
      types: products.types.map((t) => ({ label: TYPE_LABELS[t.key] ?? t.label, qty: t.qty })),
      topColours,
      totals: { added: totals.added, sold: totals.sold, writtenOff: totals.writtenOff, returned: totals.returned, left: totals.left },
      rows: input.items,
    },
    writeoffs: {
      entries: wLive.length,
      qty: wLive.reduce((a, w) => a + w.qty, 0),
      byPerson: [...byPerson.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name)),
    },
    packing: input.pack ? {
      missingOnBack: input.pack.lines.filter((l) => l.missing != null && l.missing > 0),
      losses: input.pack.losses,
    } : null,
    photos: input.photos,
  }
}

const cell = (v: unknown) => {
  if (v == null) return ''
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** One CSV file, sections in order, each with a title row and a header row. */
export function closeReportCsv(input: CloseReportInput, r: CloseReport): string {
  const out: unknown[][] = []
  const section = (title: string, head: string[], rows: unknown[][]) => {
    out.push([title], head, ...rows, [])
  }
  section('Headline', ['measure', 'value'], [
    ['Event', input.eventName],
    ['Status', input.status],
    ['Test event', input.isTest ? 'yes' : 'no'],
    ['Total sales (RM)', r.headline.totalSales],
    ['Pairs sold', r.headline.pairs],
    ['Fixed cost (RM)', r.headline.fixedCost ?? 'no target saved'],
    ['Profit (RM, sales − fixed cost)', r.headline.profit ?? ''],
    ['Team goal (RM, fixed cost + unlock)', r.headline.teamGoal ?? ''],
    ['Team goal reached', r.headline.goalReached == null ? '' : r.headline.goalReached ? 'yes' : 'no'],
    ['Team goal reached on', r.headline.goalDay ?? ''],
    ['Similar past events range (RM)', r.headline.similar && r.headline.similar.count > 0 ? `${r.headline.similar.low} – ${r.headline.similar.high} (median ${r.headline.similar.median}, ${r.headline.similar.count} events)` : 'none to compare'],
    ['Total vs similar range', r.headline.similarPosition ?? ''],
  ])
  section('By day', ['day', 'sales (RM)', 'crew', 'sales per crew (RM)'],
    r.byDay.map((d) => [d.day, d.sales, d.crew, d.perCrew ?? '']))
  section('Part-timers', ['name', 'days worked', 'total (RM)', 'average per day (RM)', 'best day', 'best day total (RM)', 'bonus (RM)', 'MVP reward (RM)', 'total payable (RM)'],
    r.partTimers.map((p) => [p.name, p.daysWorked, p.total, p.averagePerDay, p.bestDay?.day ?? '', p.bestDay?.total ?? '', p.bonusTotal, p.mvpReward, p.payable]))
  section('Bonus per day', ['name', 'day', 'tier', 'bonus (RM)'],
    r.partTimers.flatMap((p) => p.bonusPerDay.map((b) => [p.name, b.day, b.tier, b.bonus])))
  section('Pairs sold by type', ['type', 'pairs'], r.stock.types.map((t) => [t.label, t.qty]))
  section('Top 10 colours sold', ['sku', 'colour', 'pairs'], r.stock.topColours.map((c) => [c.sku, c.colour, c.qty]))
  section('Event stock by SKU', ['sku', 'name', 'added', 'sold at POS', 'sold outside POS', 'removed', 'written off', 'returned', 'left'],
    r.stock.rows.map((i) => [i.sku, i.name, i.added, i.sold_pos, i.sold_outside, i.removed, i.written_off, i.returned ?? '', i.left]))
  section('Write-offs', ['name', 'pairs'], [['Total entries', r.writeoffs.entries], ['Total pairs', r.writeoffs.qty], ...r.writeoffs.byPerson.map((w) => [w.name, w.qty])])
  if (r.packing) {
    section('Packing: missing on pack-back', ['part', 'needed', 'returned', 'missing'],
      r.packing.missingOnBack.map((l) => [l.name, l.needed, l.returned ?? '', l.missing ?? '']))
    section('Packing: confirmed losses', ['part', 'qty', 'reason', 'by', 'at'],
      r.packing.losses.map((l) => [l.name, l.qty, l.reason, l.by ?? '', l.at]))
  }
  if (r.photos) section('Packing photos', ['stage', 'count'], [['Pack-out', r.photos.out], ['Pack-back', r.photos.back]])
  return out.map((row) => row.map(cell).join(',')).join('\n') + '\n'
}

export const money = (n: number) => fmtRM(n)

/** Every calendar day from start to end (inclusive, UTC dates), at most 31. Pure; the page uses it without server code. */
export function daysBetween(start: string, end: string | null): string[] {
  const last = end && end > start ? end : start
  const out: string[] = []
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`) && out.length < 31; t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}
