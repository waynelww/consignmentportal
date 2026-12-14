// Colour ranking for auto layout. Pairs per event day, recent events count double.
// Pure: no database. The server loader (lib/layout/auto-server.ts) builds the inputs.
export type ColourSample = { colour: string; pairs: number; eventDays: number; recent: boolean };

export const MIN_COLOURS = 5;
export const RECENT_WEIGHT = 2;
export const RECENT_MONTHS = 6;
export const SAME_CATEGORY_MIN_EVENTS = 3;
export const SALES_TOPUP_DAYS = 90;

/** The date `months` calendar months before a YYYY-MM-DD day. */
export function monthsBefore(ymd: string, months: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/** An event is recent when it ended within the last six months (weight 2). */
export function isRecentEvent(endDate: string, today: string): boolean {
  return endDate >= monthsBefore(today, RECENT_MONTHS);
}

export function rankColours(samples: ColourSample[]) {
  const acc = new Map<string, { num: number; den: number }>();
  for (const s of samples) {
    if (s.eventDays <= 0) continue;
    const w = s.recent ? RECENT_WEIGHT : 1;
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
// When no colour has a score (all zero), the spare hooks are shared evenly so the rack still fills.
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
  if (spare > 0 && total <= 0) {
    // No sales signal: share the spare hooks evenly, the first colours get the remainder.
    colours.forEach((c, i) => out.set(c.colour, (out.get(c.colour) ?? 0) + Math.floor(spare / n) + (i < spare % n ? 1 : 0)));
    return out;
  }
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

// ---- Ranking for one product type (auto layout) ----

export interface HistoryEventColours {
  key: string;
  category: string;
  endDate: string;
  days: number;
  /** Pairs per colour (products.id) at this event. Only colours of the type that sold. */
  pairs: Map<string, number>;
}

export interface TypeRankPick {
  colour: string;
  score: number;
  source: 'history' | 'sales' | 'none';
  /** History: pairs sold over the pool's event days. Sales: pairs in the last 90 days. */
  pairs: number;
  /** History only: total event days in the pool. */
  eventDays: number;
}

/**
 * Best first, for one product type:
 *  1. Event history. An event counts only if it has colour data for the type. If at least
 *     SAME_CATEGORY_MIN_EVENTS such events share the laid-out event's category, only those;
 *     otherwise all of them. Score = pairs per event day, recent events weighted double.
 *  2. Top up to MIN_COLOURS from consignment sales (pairs in the last 90 days), if fewer
 *     colours have history.
 *  3. Every other colour of the type, in the order given (the caller passes SKU order), score 0.
 * `colours` must already be active, non-collab and non-patch (see isLayoutColour).
 */
export function rankTypeColours(input: {
  colours: string[];
  events: HistoryEventColours[];
  eventCategory: string;
  today: string;
  salesPairs: Map<string, number>;
  min?: number;
}): TypeRankPick[] {
  const allowed = new Set(input.colours);
  const withData = input.events.filter((e) => [...e.pairs.entries()].some(([c, p]) => allowed.has(c) && p > 0));
  const sameCategory = withData.filter((e) => e.category === input.eventCategory);
  const pool = sameCategory.length >= SAME_CATEGORY_MIN_EVENTS ? sameCategory : withData;

  const soldColours = new Set<string>();
  for (const e of pool) for (const [c, p] of e.pairs) if (allowed.has(c) && p > 0) soldColours.add(c);
  const samples: ColourSample[] = [];
  for (const e of pool) {
    const recent = isRecentEvent(e.endDate, input.today);
    for (const c of soldColours) samples.push({ colour: c, pairs: e.pairs.get(c) ?? 0, eventDays: e.days, recent });
  }
  const eventDays = pool.reduce((s, e) => s + e.days, 0);
  const pairsOf = new Map<string, number>();
  for (const s of samples) pairsOf.set(s.colour, (pairsOf.get(s.colour) ?? 0) + s.pairs);

  const ranked = rankColours(samples);
  const historyIds = new Set(ranked.map((r) => r.colour));
  const fallback = [...input.salesPairs.entries()]
    .filter(([c, p]) => allowed.has(c) && p > 0 && !historyIds.has(c))
    .map(([colour, p]) => ({ colour, score: p / SALES_TOPUP_DAYS }));
  const topped = topUpColours(ranked, fallback, input.min ?? MIN_COLOURS);

  const out: TypeRankPick[] = topped.map((t) => {
    if (historyIds.has(t.colour)) {
      return { colour: t.colour, score: t.score, source: 'history', pairs: pairsOf.get(t.colour) ?? 0, eventDays }
    }
    return { colour: t.colour, score: t.score, source: 'sales', pairs: input.salesPairs.get(t.colour) ?? 0, eventDays: 0 }
  });
  const placed = new Set(out.map((o) => o.colour));
  for (const c of input.colours) {
    if (!placed.has(c)) out.push({ colour: c, score: 0, source: 'none', pairs: 0, eventDays: 0 });
  }
  return out;
}
