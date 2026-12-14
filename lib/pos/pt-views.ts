// Part-timer views — pure builders for /api/pos/[eventId]/me and /team.
//
// Part-timers may see: their own sales and bonus tiers, the daily bonus tiers
// (RM20 / RM50 / RM100), the team sales leaderboard and the team goal AMOUNT
// with whether it is reached. They must NEVER see event profit, fixed cost,
// the profit unlock amount, costs, or anything about the MVP. The builders
// below return only the allowed fields; assertNoForbiddenKeys (used by the
// test) checks a whole response for the banned names.

import { tierHit, tiersForDay, nextTier, type BonusAmounts, type TargetDay } from './bonus'

const r2 = (n: number) => Math.round(n * 100) / 100

/** Field names that must never appear in any part-timer response. */
export const FORBIDDEN_PT_KEYS = ['profit', 'event_profit', 'fixed_cost', 'fixed', 'cost', 'costs', 'event_costs', 'profit_unlock_amount', 'unlock', 'mvp', 'mvp_staff_id', 'is_mvp', 'mvp_reward']

/** Throws if any key anywhere in the value is a banned name. For tests. */
export function assertNoForbiddenKeys(value: unknown, path = '$'): void {
  if (Array.isArray(value)) return value.forEach((v, i) => assertNoForbiddenKeys(v, `${path}[${i}]`))
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const lower = k.toLowerCase()
      if (FORBIDDEN_PT_KEYS.includes(lower) || lower.includes('profit') || lower.includes('cost') || lower.includes('mvp')) {
        throw new Error(`Forbidden field in part-timer response: ${path}.${k}`)
      }
      assertNoForbiddenKeys(v, `${path}.${k}`)
    }
  }
}

export interface MeDayInput { day: string; total: number; eligible: number }
export interface MeDay {
  day: string; label: string; sales: number; tiers: [number, number, number] | null
  progress: number; tier: 0 | 1 | 2 | 3; bonus: number; next: { tier: number; more: number } | null
}

/**
 * One row per event day from the start up to and including today, with that day's
 * sales, tiers (from the Event Target), progress (bonus-counted sales), tier and bonus.
 */
export function buildMeDays(args: {
  startDate: string; endDate: string | null; today: string; targetDays: TargetDay[]; bonus: BonusAmounts; rows: MeDayInput[]
}): MeDay[] {
  const byDay = new Map(args.rows.map((r) => [r.day, r]))
  const last = args.endDate && args.endDate > args.startDate ? args.endDate : args.startDate
  const days: string[] = []
  for (let t = Date.parse(`${args.startDate}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`) && days.length < 31; t += 86400000) {
    days.push(new Date(t).toISOString().slice(0, 10))
  }
  if (args.today >= args.startDate && !days.includes(args.today)) days.push(args.today)
  return days.filter((d) => d <= args.today).map((day) => {
    const r = byDay.get(day)
    const tiers = tiersForDay(args.startDate, day, args.targetDays)
    const progress = r2(r?.eligible ?? 0)
    const hit = tierHit(progress, tiers, args.bonus)
    return {
      day,
      label: tiers?.label ?? day,
      sales: r2(r?.total ?? 0),
      tiers: tiers?.tiers ?? null,
      progress,
      tier: hit.tier,
      bonus: hit.bonus,
      next: nextTier(progress, tiers),
    }
  })
}

export interface LeaderInput { staff_id: string; name: string; day: string; total: number }
export interface LeaderRow { rank: number; staff_id: string; name: string; sales: number; days: number; average: number }

/** Team leaderboard. scope 'today' keeps only today's sales. Ties share a rank. */
export function buildLeaderboard(rows: LeaderInput[], scope: 'today' | 'all', today: string): { rows: LeaderRow[]; team_total: number } {
  const inScope = rows.filter((r) => scope === 'all' || r.day === today)
  const map = new Map<string, { staff_id: string; name: string; sales: number; days: Set<string> }>()
  for (const r of inScope) {
    const g = map.get(r.staff_id) ?? { staff_id: r.staff_id, name: r.name, sales: 0, days: new Set<string>() }
    g.sales += r.total; g.days.add(r.day)
    map.set(r.staff_id, g)
  }
  const sorted = [...map.values()]
    .map((g) => ({ staff_id: g.staff_id, name: g.name, sales: r2(g.sales), days: g.days.size, average: g.days.size ? r2(g.sales / g.days.size) : 0 }))
    .sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name))
  let rank = 0, prev: number | null = null
  const ranked = sorted.map((r, i) => {
    if (prev === null || r.sales !== prev) rank = i + 1
    prev = r.sales
    return { rank, ...r }
  })
  return { rows: ranked, team_total: r2(sorted.reduce((a, r) => a + r.sales, 0)) }
}
