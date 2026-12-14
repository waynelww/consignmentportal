// Colour ranking for auto layout. Pairs per event day, recent events count double.
export type ColourSample = { colour: string; pairs: number; eventDays: number; recent: boolean };

export const MIN_COLOURS = 5;

export function rankColours(samples: ColourSample[]) {
  const acc = new Map<string, { num: number; den: number }>();
  for (const s of samples) {
    if (s.eventDays <= 0) continue;
    const w = s.recent ? 2 : 1;
    const cur = acc.get(s.colour) ?? { num: 0, den: 0 };
    cur.num += w * (s.pairs / s.eventDays);
    cur.den += w;
    acc.set(s.colour, cur);
  }
  return [...acc.entries()]
    .map(([colour, v]) => ({ colour, score: v.num / v.den }))
    .sort((a, b) => b.score - a.score || a.colour.localeCompare(b.colour));
}

// Top up to MIN_COLOURS from sales-based candidates (e.g. consignment store, last 90 days).
export function topUpColours(
  ranked: { colour: string; score: number }[],
  fallback: { colour: string; score: number }[],
  min = MIN_COLOURS,
) {
  if (ranked.length >= min) return ranked;
  const have = new Set(ranked.map((r) => r.colour));
  const extra = [...fallback]
    .filter((f) => !have.has(f.colour))
    .sort((a, b) => b.score - a.score || a.colour.localeCompare(b.colour));
  return [...ranked, ...extra.slice(0, min - ranked.length)];
}

// Hooks: every colour gets at least 1, the rest follow sales. Never exceeds capacity.
export function allocateHooks(colours: { colour: string; score: number }[], capacity: number) {
  const n = colours.length;
  const out = new Map<string, number>();
  if (n === 0 || capacity <= 0) return out;
  if (capacity < n) {
    colours.slice(0, capacity).forEach((c) => out.set(c.colour, 1));
    return out;
  }
  colours.forEach((c) => out.set(c.colour, 1));
  let spare = capacity - n;
  const total = colours.reduce((s, c) => s + Math.max(c.score, 0), 0);
  if (spare > 0 && total > 0) {
    const shares = colours.map((c) => ({ colour: c.colour, exact: (spare * Math.max(c.score, 0)) / total }));
    let given = 0;
    for (const s of shares) {
      const whole = Math.floor(s.exact);
      out.set(s.colour, (out.get(s.colour) ?? 0) + whole);
      given += whole;
    }
    const rest = spare - given;
    [...shares]
      .sort((a, b) => b.exact - a.exact - 0 || a.colour.localeCompare(b.colour))
      .slice(0, rest)
      .forEach((s) => out.set(s.colour, (out.get(s.colour) ?? 0) + 1));
  }
  return out;
}
