// Admin event page → part-timers table, worked out in the browser for the
// selected day ("All days" or one event_day). Pure. Voided sales are left out.
// Joined = first sign-in that day (pos_event_signins); if there is no sign-in
// record (older events), the first sale of that day, marked "first sale".

export interface SaleLite { staff_id: string; staff_name: string; event_day: string; total: number; created_at: string; voided_at: string | null }
export interface SigninLite { staff_id: string; day: string; first_at: string }
export interface BonusLite { staff_id: string; day: string; bonus: number }

export interface Join { at: string; source: 'signin' | 'first_sale' }
export interface PersonRow {
  staff_id: string; name: string
  sales: number; days: number; total: number; average: number
  best_day: { day: string; total: number } | null
  bonus: number
  /** Earliest join across the filter's days; latest join; any first-sale fallback used. */
  joined_earliest: Join | null; joined_latest: Join | null
  /** Hours from the day's first join to now. Only for today; null otherwise. */
  hours_on: number | null
}

const cents = (n: number) => Math.round(Number(n) * 100)
const rm = (c: number) => c / 100

/** First join of a person on a day: the sign-in record, else their first sale that day. */
export function joinForDay(staffId: string, day: string, signins: SigninLite[], sales: SaleLite[]): Join | null {
  const s = signins.find((x) => x.staff_id === staffId && x.day === day)
  if (s) return { at: s.first_at, source: 'signin' }
  const firstSale = sales
    .filter((x) => x.staff_id === staffId && x.event_day === day && !x.voided_at)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))[0]
  return firstSale ? { at: firstSale.created_at, source: 'first_sale' } : null
}

export function personRows(args: {
  sales: SaleLite[]; signins: SigninLite[]; bonus: BonusLite[]; day: string | 'all'; today: string; now: Date
}): PersonRow[] {
  const inDay = (d: string) => args.day === 'all' || d === args.day
  const live = args.sales.filter((s) => !s.voided_at && inDay(s.event_day))
  const people = new Map<string, { staff_id: string; name: string; total: number; daySet: Map<string, number>; sales: number }>()
  for (const s of live) {
    const g = people.get(s.staff_id) ?? { staff_id: s.staff_id, name: s.staff_name, total: 0, daySet: new Map(), sales: 0 }
    g.total += cents(s.total); g.sales++
    g.daySet.set(s.event_day, (g.daySet.get(s.event_day) ?? 0) + cents(s.total))
    people.set(s.staff_id, g)
  }
  // A person with a sign-in but no live sale on the filter still joined, but has no sales row here.
  return [...people.values()].map((g) => {
    const days = [...g.daySet.keys()]
    const bestDay = [...g.daySet.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
    const joins = days.map((d) => ({ day: d, join: joinForDay(g.staff_id, d, args.signins, args.sales) })).filter((x) => x.join)
    const joinsSorted = joins.map((x) => x.join!).sort((a, b) => a.at.localeCompare(b.at))
    const todayJoin = args.day === args.today ? joinForDay(g.staff_id, args.today, args.signins, args.sales) : null
    const bonus = args.bonus.filter((b) => b.staff_id === g.staff_id && inDay(b.day)).reduce((a, b) => a + cents(b.bonus), 0)
    return {
      staff_id: g.staff_id,
      name: g.name,
      sales: g.sales,
      days: days.length,
      total: rm(g.total),
      average: days.length ? rm(Math.round(g.total / days.length)) : 0,
      best_day: bestDay ? { day: bestDay[0], total: rm(bestDay[1]) } : null,
      bonus: rm(bonus),
      joined_earliest: joinsSorted[0] ?? null,
      joined_latest: joinsSorted[joinsSorted.length - 1] ?? null,
      hours_on: todayJoin ? Math.round(((args.now.getTime() - Date.parse(todayJoin.at)) / 3600000) * 10) / 10 : null,
    }
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
}
