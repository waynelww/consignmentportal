// The Me tab's one bar — pure.
//
// Fill = the part-timer's TOTAL sales for the day (every sale, from the first one).
// Money rules are unchanged: only bonus_eligible_amount counts toward tiers and pay.
//   - Before the team goal is reached the fill stops at the first tier line.
//   - After the goal is reached the fill follows total sales.
//   - A tier lights up, and the fill takes that tier's colour, only when the day's
//     bonus_eligible_amount reaches the tier. Never from total sales.

export type TierNo = 0 | 1 | 2 | 3

export interface BarState {
  /** Fill in RM (total sales, capped at the first tier line before the goal). */
  fill: number
  /** RM at the right-hand end of the bar. */
  top: number
  /** Fill as a percentage of the bar, 0–100. */
  fillPct: number
  /** Highest tier reached, from bonus_eligible_amount only. */
  tier: TierNo
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Highest tier whose line the bonus-counted amount has reached. marks = [tier1, tier2, tier3]. */
export function tierFromEligible(eligible: number, marks: readonly number[]): TierNo {
  for (let t = 3; t >= 1; t--) {
    const m = Number(marks[t - 1]) || 0
    if (m > 0 && eligible + 0.0001 >= m) return t as TierNo
  }
  return 0
}

/** The first tier line that is set (the fill's stop before the team goal). */
export function firstTierLine(marks: readonly number[]): number {
  return Number(marks.find((m) => Number(m) > 0)) || 0
}

export function barState(total: number, eligible: number, marks: readonly number[], goalReached: boolean): BarState {
  const sales = Math.max(0, Number(total) || 0)
  const fill = r2(goalReached ? sales : Math.min(sales, firstTierLine(marks)))
  // 12% headroom so the top marker's label stays on screen.
  const top = r2(Math.max(...marks.map((m) => Number(m) || 0), goalReached ? sales : 0, 1) * 1.12)
  return { fill, top, fillPct: Math.min(100, (fill / top) * 100), tier: tierFromEligible(Number(eligible) || 0, marks) }
}
