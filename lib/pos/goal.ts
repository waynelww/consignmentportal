// Team goal and the costs lines — pure.
//
// Team goal = fixed_cost + profit_unlock_amount. It is the same threshold
// eligibleAmounts (lib/pos/bonus.ts) and pos_recalc_bonus use: once team POS
// sales reach it, team profit (sales − fixed cost) has reached the unlock
// amount and bonuses start to count.
//
// Part-timers see the goal AMOUNT and whether it is reached (and how much is
// left to go). They never see fixed cost, profit or the unlock amount on its
// own. Only the admin's target calculator shows the cost lines below.

export interface TeamGoal { amount: number; reached: boolean; to_go: number }

const r2 = (n: number) => Math.round(n * 100) / 100

export function teamGoalAmount(fixedCost: number, profitUnlock: number): number {
  return r2((Number(fixedCost) || 0) + (Number(profitUnlock) || 0))
}

/** Goal status for the team's live POS sales total (voided already excluded). */
export function teamGoalStatus(teamSales: number, goalAmount: number): TeamGoal {
  const reached = teamSales + 0.0001 >= goalAmount
  return { amount: goalAmount, reached, to_go: reached ? 0 : r2(goalAmount - teamSales) }
}

/** Admin target calculator: sales needed to cover event costs, and to unlock bonuses. */
export function costLines(fixedCost: number, profitUnlock: number): { cover: number; unlock: number } {
  const cover = r2(Number(fixedCost) || 0)
  return { cover, unlock: teamGoalAmount(fixedCost, profitUnlock) }
}
