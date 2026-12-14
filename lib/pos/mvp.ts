// Event MVP — admin only, one per event, RM100 (MVP_REWARD).
// Rule: the part-timer with the highest average sales per day, among those
// who worked at least MVP_MIN_DAYS days. Days worked = distinct event days with
// a live (not voided) sale. Ties: higher total, then name. Never returned to a
// part-timer screen or API.

export const MVP_REWARD = 100
export const MVP_MIN_DAYS = 2

export interface MvpCandidate { staff_id: string; name: string; total: number; days: number }
export interface Mvp { staff_id: string; name: string; total: number; days: number; average: number }

export function pickMvp(candidates: MvpCandidate[], minDays = MVP_MIN_DAYS): Mvp | null {
  const eligible = candidates
    .filter((c) => c.days >= minDays && c.days > 0)
    .map((c) => ({ ...c, average: Math.round((c.total / c.days) * 100) / 100 }))
  if (!eligible.length) return null
  eligible.sort((a, b) => b.average - a.average || b.total - a.total || a.name.localeCompare(b.name))
  const top = eligible[0]
  return { staff_id: top.staff_id, name: top.name, total: top.total, days: top.days, average: top.average }
}
