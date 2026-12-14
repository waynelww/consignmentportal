// Tests for event history: seed data, money rules, SKU matching, similar events,
// crew check, snapshot builder and colour ranking. Run: npx tsx scripts/test-event-history.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fixedCost, profit, salesPerDay, ptDaysFromCost, pairsFromSocks, isPairSku,
  median, percentile, inclusiveDays, normalizeCategory, round2,
} from '../lib/event-history/rules';
import { pickSimilar, expectedSalesRange, countReaching, closestEvents, medianSalesPerPtDay, type HistoryRow } from '../lib/event-history/similar';
import { crewCheck } from '../lib/event-history/crew';
import { buildSnapshot } from '../lib/event-history/snapshot';
import { matchSkus, pairsOf } from '../lib/event-history/sku';
import { rankColours, topUpColours, allocateHooks } from '../lib/event-history/ranking';

const root = join(__dirname, '..');
const csv = (f: string) => {
  const [head, ...lines] = readFileSync(join(root, 'supabase/seed', f), 'utf8').trim().split('\n');
  const keys = head.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [keys[i], v])) as Record<string, string>);
};

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log('ok -', name);
}

const sheet = csv('event_history_sheet.csv');
const maps = csv('event_history_shopify_map.csv');
const sheetTotal = round2(sheet.reduce((s, r) => s + Number(r.sales), 0));

test('seed: 42 sheet rows and total RM255,961.74', () => {
  assert.equal(sheet.length, 42);
  assert.equal(sheetTotal, 255961.74);
});

test('seed: 31 Shopify mappings, every name exists once in the sheet', () => {
  assert.equal(maps.length, 31);
  for (const m of maps) {
    assert.equal(sheet.filter((r) => r.name === m.event_name).length, 1, m.event_name);
  }
});

test('seed: BOOM+ 2026 sales 41623.49 and mapping Shopify 41656.69', () => {
  const r = sheet.find((x) => x.name === 'BOOM+' && x.start_date === '2026-09-11')!;
  assert.equal(Number(r.sales), 41623.49);
  assert.equal(Number(maps.find((m) => m.event_name === 'BOOM+' && m.shopify_from === '2026-09-11')!.shopify_sales), 41656.69);
});

test('migration file matches the seed: 42 inserts, 31 Shopify updates', () => {
  const sql = readFileSync(join(root, 'supabase/migrations/20261218_event_history.sql'), 'utf8');
  const inserts = sql.split('\n').filter((l) => /^\s+\('/.test(l));
  assert.equal(inserts.length, 42);
  assert.equal(sql.split('\n').filter((l) => l.startsWith('UPDATE public.event_history')).length, 31);
});

test('money: fixed cost and profit exclude sock cost', () => {
  const r = { sales: 41623.49, rental: 0, pt_cost: 3641.81, ft_cost: 300, delivery: 1629.1 };
  assert.equal(fixedCost(r), 5570.91);
  assert.equal(profit(r), 36052.58);
});

test('pt days = pt_cost / 120 rounded', () => {
  assert.equal(ptDaysFromCost(3641.81), 30);
  assert.equal(ptDaysFromCost(1149), 10);
  assert.equal(ptDaysFromCost(720), 6);
});

test('sales per day and inclusive day count', () => {
  assert.equal(inclusiveDays('2025-02-07', '2025-02-09'), 3);
  assert.equal(inclusiveDays('2026-10-24', '2026-10-24'), 1);
  assert.equal(salesPerDay(6000, 3), 2000);
});

test('categories normalise to the allowed set', () => {
  assert.equal(normalizeCategory('Bazaar'), 'bazaar');
  assert.equal(normalizeCategory('weird'), 'other');
  assert.equal(normalizeCategory(null), 'other');
});

test('pairs: six sock types only; patches and totebags are not pairs', () => {
  assert.equal(pairsFromSocks({ ankle: 1, half: 2, crew: 3, no_show: 4, designed: 5, kids: 6 }), 21);
  assert.equal(isPairSku('ANKLE-BLK'), true);
  assert.equal(isPairSku('PATCHES'), false);
  assert.equal(isPairSku('FREEPATCH'), false);
  assert.equal(isPairSku('TOTEBAG-BLUE'), false);
});

test('SKU matching: upper-case, merged, unmatched kept, non-pairs flagged', () => {
  const res = matchSkus(
    [
      { sku: 'abc-1', qty: 2, netSales: 50 },
      { sku: 'ABC-1 ', qty: 3, netSales: 75 },
      { sku: 'zzz-9', qty: 1, netSales: 10 },
      { sku: 'patches', qty: 4, netSales: 40 },
    ],
    [{ id: 'p1', sku: 'abc-1' }],
  );
  const abc = res.items.find((i) => i.sku === 'ABC-1')!;
  assert.equal(abc.qty, 5);
  assert.equal(abc.netSales, 125);
  assert.equal(abc.product_id, 'p1');
  assert.deepEqual(res.unmatched.sort(), ['PATCHES', 'ZZZ-9']);
  assert.equal(pairsOf(res.items), 6); // ABC-1 (5) + ZZZ-9 (1); PATCHES excluded
});

const hist: HistoryRow[] = [
  { id: '1', name: 'A', category: 'bazaar', days: 3, sales: 6000, rental: 0, pt_cost: 360, pt_days: 3, ft_cost: 300, delivery: 0, start_date: '2025-02-07' },
  { id: '2', name: 'B', category: 'bazaar', days: 4, sales: 8000, rental: 0, pt_cost: 480, pt_days: 4, ft_cost: 300, delivery: 0, start_date: '2025-03-07' },
  { id: '3', name: 'C', category: 'bazaar', days: 2, sales: 3000, rental: 0, pt_cost: 240, pt_days: 2, ft_cost: 300, delivery: 0, start_date: '2025-04-07' },
  { id: '4', name: 'D', category: 'bazaar', days: 9, sales: 9000, rental: 0, pt_cost: 0, pt_days: 0, ft_cost: 300, delivery: 0, start_date: '2025-05-07' },
  { id: '5', name: 'E', category: 'mall', days: 3, sales: 1000, rental: 0, pt_cost: 0, pt_days: 0, ft_cost: 300, delivery: 0, start_date: '2025-06-07' },
  { id: '6', name: 'F', category: 'mall', days: 3, sales: 1500, rental: 0, pt_cost: 0, pt_days: 0, ft_cost: 300, delivery: 0, start_date: '2025-06-07' },
  { id: '7', name: 'G', category: 'mall', days: 9, sales: 2000, rental: 0, pt_cost: 0, pt_days: 0, ft_cost: 300, delivery: 0, start_date: '2025-07-07' },
];

test('similar events: category and days ±1 first', () => {
  const r = pickSimilar(hist, { category: 'bazaar', days: 3 });
  assert.equal(r.tier, 'category_days');
  assert.deepEqual(r.rows.map((x) => x.id).sort(), ['1', '2', '3']);
});

test('similar events: fall back to same category, then all', () => {
  const cat = pickSimilar(hist, { category: 'mall', days: 3 });
  assert.equal(cat.tier, 'category');
  assert.equal(cat.rows.length, 3);
  const thin = pickSimilar(hist, { category: 'sport', days: 1 });
  assert.equal(thin.tier, 'all');
  assert.equal(thin.rows.length, 7);
});

test('expected sales range uses 25th–75th percentile of sales per day', () => {
  const rows = pickSimilar(hist, { category: 'bazaar', days: 3 }).rows; // spd 2000, 2000, 1500
  const range = expectedSalesRange(rows, 14);
  assert.equal(range.low, round2(percentile([1500, 2000, 2000], 0.25) * 14));
  assert.equal(range.high, round2(percentile([1500, 2000, 2000], 0.75) * 14));
  assert.equal(range.mid, round2(median([1500, 2000, 2000]) * 14));
});

test('countReaching: how many similar events beat a line', () => {
  const rows = pickSimilar(hist, { category: 'bazaar', days: 3 }).rows;
  assert.deepEqual(countReaching(rows, 5000), { reached: 2, of: 3 });
});

test('closest events: category first, then nearest days', () => {
  const top = closestEvents(hist, { category: 'bazaar', days: 3 }, 3);
  assert.deepEqual(top.map((x) => x.id), ['1', '2', '3']); // A (exact days), then B and C tie on days, name breaks it
});

test('crew check text and amber rule', () => {
  // sales per PT day for rows with PT days: 2000, 2000, 1500, 1500 (mall rows have none) -> median 2000
  assert.equal(medianSalesPerPtDay(hist), 2000);
  const c = crewCheck({ plannedPtDays: 14, medianSalesPerPtDay: 643, expectedLow: 5000, expectedHigh: 9600 });
  assert.equal(c.needed, 9002);
  assert.equal(c.amber, false);
  assert.equal(c.text, '14 part-timer days needs about RM9,000 in sales. Similar events did RM5,000–9,600.');
  const hot = crewCheck({ plannedPtDays: 14, medianSalesPerPtDay: 1000, expectedLow: 5000, expectedHigh: 9600 });
  assert.equal(hot.amber, true);
});

test('snapshot: writes the right numbers for a fake closed XCMS event', () => {
  const row = buildSnapshot({
    eventId: 'ev-1', name: 'Test Bazaar', startDate: '2026-12-18', endDate: '2026-12-20', category: 'bazaar',
    sales: 4800, rental: 500, ptDailyRate: 120, ptDays: 6, otherFixed: 300, delivery: 200,
    items: [
      { sku: 'ank-1', qty: 10, netSales: 0, sockType: 'ankle' },
      { sku: 'crew-1', qty: 5, netSales: 0, sockType: 'crew' },
      { sku: 'PATCHES', qty: 7, netSales: 0 },
      { sku: 'TOTEBAG', qty: 2, netSales: 0 },
    ],
  });
  assert.equal(row.days, 3);
  assert.equal(row.pt_cost, 720);
  assert.equal(row.fixed_cost, 500 + 720 + 300 + 200);
  assert.equal(row.profit, 4800 - (500 + 720 + 300 + 200));
  assert.equal(row.pairs, 15);
  assert.equal(row.patches, 7);
  assert.equal(row.totebags, 2);
  assert.equal(row.source, 'xcms');
});

test('snapshot: re-run with the same inputs gives the same row (refresh is safe)', () => {
  const args = {
    eventId: 'ev-1', name: 'T', startDate: '2026-12-18', endDate: '2026-12-18', category: 'other' as const,
    sales: 100, rental: 0, ptDailyRate: 120, ptDays: 1, otherFixed: 0, delivery: 0, items: [],
  };
  assert.deepEqual(buildSnapshot(args), buildSnapshot(args));
});

test('ranking: recent events count double, pairs per event day', () => {
  const r = rankColours([
    { colour: 'Black', pairs: 42, eventDays: 6, recent: true },   // 7/day, weight 2
    { colour: 'Black', pairs: 30, eventDays: 6, recent: false },  // 5/day, weight 1
    { colour: 'White', pairs: 60, eventDays: 6, recent: false },  // 10/day
  ]);
  assert.deepEqual(r.map((x) => x.colour), ['White', 'Black']);
  assert.equal(round2(r[1].score), round2((2 * 7 + 5) / 3));
});

test('ranking: top-up from sales fallback to 5 colours, no duplicates', () => {
  const ranked = [{ colour: 'Black', score: 7 }, { colour: 'White', score: 5 }];
  const fb = [{ colour: 'Black', score: 99 }, { colour: 'Red', score: 3 }, { colour: 'Blue', score: 4 }, { colour: 'Pink', score: 1 }, { colour: 'Grey', score: 2 }];
  const out = topUpColours(ranked, fb);
  assert.equal(out.length, 5);
  assert.deepEqual(out.map((x) => x.colour), ['Black', 'White', 'Blue', 'Red', 'Grey']);
});

test('hooks: never exceed rack capacity, every colour gets at least one', () => {
  const cols = [{ colour: 'A', score: 10 }, { colour: 'B', score: 5 }, { colour: 'C', score: 0 }];
  for (const cap of [3, 4, 7, 20]) {
    const h = allocateHooks(cols, cap);
    const total = [...h.values()].reduce((s, v) => s + v, 0);
    assert.ok(total <= cap, `cap ${cap} total ${total}`);
    if (cap >= 3) assert.ok(cols.every((c) => (h.get(c.colour) ?? 0) >= 1));
  }
  const big = allocateHooks(cols, 7);
  assert.ok((big.get('A') ?? 0) > (big.get('C') ?? 0));
});

console.log(`test-event-history: ${passed} tests passed`);
