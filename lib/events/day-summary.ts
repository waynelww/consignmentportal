// End-of-day WhatsApp summaries for the admin event page. Pure: plain data in,
// text out. Two texts:
//   - Crew summary: safe for the crew group. Team sales, team total vs the team
//     goal (amount and %), each part-timer's sales with the tier reached, top 3,
//     one line for tomorrow's per-person tiers. No profit, costs or MVP.
//   - Management summary (for Wayne): the crew text plus fixed cost, sales to
//     cover costs, profit so far, bonuses so far, the MVP leader, stock sold by
//     type, write-offs and the similar past events range.
// Part-timers never see the management text. Office (HQ) stock is not involved.
import { fmtRM } from './target-calc'

export interface DayPerson { name: string; sales: number; tier: 0 | 1 | 2 | 3 }

export interface DaySummaryInput {
  eventName: string
  dayLabel: string                 // e.g. "Sat 20 Dec"
  dayTeamSales: number             // team sales on this day
  cumulativeSales: number          // team sales from day 1 to this day
  goal: number | null              // team goal = fixed cost + profit unlock; null = no target saved
  bonusTiers: [number, number, number] // RM per person for tier 1 / 2 / 3 (settings)
  people: DayPerson[]              // this day only
  tomorrow: { label: string; perPerson: [number, number, number] } | null
}

export interface ManagementExtras {
  fixedCost: number | null         // null = no target saved
  profitSoFar: number | null       // cumulative sales − fixed cost
  bonusesSoFar: number             // RM, all days up to this one
  mvp: { name: string; average: number } | null
  types: { label: string; qty: number }[]   // pairs sold this day by type
  writeoffs: { entries: number; qty: number }
  similar: { count: number; low: number; high: number; median: number } | null
  similarNote: string | null       // e.g. "not compared with past events" for a test event
}

const TIER_ICON = ['', '🥉', '🥈', '🥇'] as const
const tierText = (tier: number, amounts: [number, number, number]) => (tier === 0 ? 'no tier yet' : `Tier ${tier} (RM${amounts[tier - 1]})`)
const rm = (n: number) => fmtRM(n)

export function buildCrewSummary(input: DaySummaryInput): string {
  const lines: string[] = []
  lines.push(`*${input.eventName} – Sales ${input.dayLabel}* 📊`)
  lines.push(`Team sales today: ${rm(input.dayTeamSales)}`)
  if (input.goal != null && input.goal > 0) {
    const pct = Math.floor((input.cumulativeSales / input.goal) * 100)
    lines.push(`Team total so far: ${rm(input.cumulativeSales)} of the ${rm(input.goal)} team goal (${pct}%)`)
    if (input.cumulativeSales + 0.0001 >= input.goal) lines.push('Team goal reached ✓')
  } else {
    lines.push(`Team total so far: ${rm(input.cumulativeSales)}`)
  }
  lines.push('')

  const sorted = [...input.people].sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name))
  if (sorted.length === 0) lines.push('No sales rung today.')
  for (const p of sorted) {
    const icon = TIER_ICON[p.tier] ? `${TIER_ICON[p.tier]} ` : ''
    lines.push(`${icon}${p.name}: ${rm(p.sales)} · ${tierText(p.tier, input.bonusTiers)}`)
  }
  if (sorted.length > 0) {
    const top = sorted.slice(0, 3).map((p, i) => `${i + 1}. ${p.name} ${rm(p.sales)}`).join('  ')
    lines.push('')
    lines.push(`Top 3 today: ${top}`)
  }
  lines.push('')
  if (input.tomorrow) {
    const [t1, t2, t3] = input.tomorrow.perPerson
    lines.push(`Tomorrow (${input.tomorrow.label}), per person: Tier 1 ${rm(t1)} · Tier 2 ${rm(t2)} · Tier 3 ${rm(t3)}`)
  } else {
    lines.push('No more event days after today.')
  }
  return lines.join('\n')
}

export function buildManagementSummary(input: DaySummaryInput, extra: ManagementExtras): string {
  const lines: string[] = [buildCrewSummary(input).replace(/^\*(.+)\*/, '*Management · $1*'), '']
  lines.push('— For management (not the crew group) —')
  lines.push(extra.fixedCost == null
    ? 'Costs: no target saved for this event'
    : `Fixed cost: ${rm(extra.fixedCost)} · Sales needed to cover costs: ${rm(extra.fixedCost)}`)
  if (extra.fixedCost != null && input.goal != null) {
    lines.push(`Sales needed to unlock bonuses: ${rm(input.goal)}`)
  }
  if (extra.profitSoFar != null) lines.push(`Profit so far (sales − fixed cost): ${rm(extra.profitSoFar)}`)
  lines.push(`Bonuses earned so far: ${rm(extra.bonusesSoFar)}`)
  lines.push(extra.mvp
    ? `MVP leader so far: ${extra.mvp.name} (${rm(extra.mvp.average)} a day average)`
    : 'MVP leader so far: none yet (needs 2 days)')
  const pairs = extra.types.filter((t) => t.qty > 0).map((t) => `${t.label} ${t.qty}`)
  lines.push(`Stock sold ${input.dayLabel}: ${pairs.length ? pairs.join(' · ') : 'none'}`)
  lines.push(`Write-offs ${input.dayLabel}: ${extra.writeoffs.qty} pair${extra.writeoffs.qty === 1 ? '' : 's'} (${extra.writeoffs.entries} entr${extra.writeoffs.entries === 1 ? 'y' : 'ies'})`)
  if (extra.similar) {
    const s = extra.similar
    lines.push(`Similar past events (${s.count}): expected ${rm(s.low)} – ${rm(s.high)} in total sales, median ${rm(s.median)}`)
  } else {
    lines.push(extra.similarNote ?? 'Similar past events: none to compare with yet')
  }
  return lines.join('\n')
}
