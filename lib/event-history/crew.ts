// Crew check: planned part-timer days vs what the sales forecast supports.
import { round2 } from './rules';

export function roundToHundred(n: number) {
  return Math.round(n / 100) * 100;
}

export function formatRM(n: number) {
  return 'RM' + roundToHundred(n).toLocaleString('en-US');
}

export function crewCheck(input: {
  plannedPtDays: number;
  medianSalesPerPtDay: number;
  expectedLow: number;
  expectedHigh: number;
}) {
  const needed = round2(input.plannedPtDays * input.medianSalesPerPtDay);
  const amber = input.plannedPtDays > 0 && needed > input.expectedHigh;
  const text =
    `${input.plannedPtDays} part-timer days needs about ${formatRM(needed)} in sales. ` +
    `Similar events did ${formatRM(input.expectedLow)}–${formatRM(input.expectedHigh).replace('RM', '')}.`;
  return { needed, amber, text };
}
