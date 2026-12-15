// Tests for test events (events.is_test): the helper, the switch reason rule, the test
// stock move guard, the row filter used by history / similar events / layout ranking,
// the Shopify rule for new events, and the history snapshot skip.
// Run: npx tsx scripts/test-test-events.ts
import assert from 'node:assert/strict';
import {
  isTestEvent, withoutTestRows, switchReasonError, testStockMoveError, shopifyFieldsForNewEvent,
} from '../lib/events/test-events';
import { snapshotEvent } from '../lib/event-history/db';

const OFFICE_EVENT = 'b097bd50-7c6f-4246-88e5-0bdaac50f1ff';
const CM_EVENT = 'a8598a6c-25fa-49c4-a804-acf3405fd36a';
const EVENT_LOC = '6b7e582c-8b7c-4d0c-89db-44eb874e06fc';
const OFFICE_LOC = '52b8cd74-443f-426f-94fa-815d38bc5a49';
const STORE_LOC = '11111111-2222-4333-8444-555555555555';

let passed = 0;
function test(name: string, fn: () => void | Promise<void>) {
  const run = async () => { await fn(); passed++; console.log('ok -', name); };
  pending.push(run);
}
const pending: Array<() => Promise<void>> = [];

test('helper: isTestEvent reads the id set only', () => {
  const ids = new Set([OFFICE_EVENT, CM_EVENT]);
  assert.equal(isTestEvent(ids, OFFICE_EVENT), true);
  assert.equal(isTestEvent(ids, CM_EVENT), true);
  assert.equal(isTestEvent(ids, 'some-real-event'), false);
  assert.equal(isTestEvent(ids, null), false);
  assert.equal(isTestEvent(ids, undefined), false);
  assert.equal(isTestEvent(new Set(), OFFICE_EVENT), false, 'no flag, no test event');
});

test('helper: the two original test events are the ones named in the migration', () => {
  assert.equal(OFFICE_EVENT, 'b097bd50-7c6f-4246-88e5-0bdaac50f1ff');
  assert.equal(CM_EVENT, 'a8598a6c-25fa-49c4-a804-acf3405fd36a');
});

test('exclusion: history, similar events and layout ranking drop test-event rows only', () => {
  const ids = new Set(['test-1']);
  const rows = [
    { id: 'h1', event_id: 'test-1' },
    { id: 'h2', event_id: 'real-1' },
    { id: 'h3', event_id: null }, // sheet row: never a test event
  ];
  assert.deepEqual(withoutTestRows(rows, ids).map((r) => r.id), ['h2', 'h3']);
});

test('exclusion: a sheet row named cm or Office is not a test event any more (flag only)', () => {
  // The name list is gone. Only the flag decides; a row with no event id is never excluded.
  assert.deepEqual(withoutTestRows([{ id: 'sheet-cm', event_id: null }], new Set()).length, 1);
});

test('switch: a real event with no sales can become a test event without a reason', () => {
  assert.equal(switchReasonError({ toTest: true, soldCount: 0, reason: null }), null);
});

test('switch: a real event with sales needs a typed reason of at least 3 letters', () => {
  assert.match(switchReasonError({ toTest: true, soldCount: 5, reason: null }) ?? '', /5 sales/);
  assert.notEqual(switchReasonError({ toTest: true, soldCount: 5, reason: 'ab' }), null);
  assert.equal(switchReasonError({ toTest: true, soldCount: 5, reason: '  abc ' }), null);
});

test('switch: going back to a real event never needs a reason', () => {
  assert.equal(switchReasonError({ toTest: false, soldCount: 9, reason: null }), null);
});

test('stock: a test event stock add comes in from nowhere, into its own location', () => {
  assert.equal(testStockMoveError({ fromLocationId: null, toLocationId: EVENT_LOC }, EVENT_LOC), null);
});

test('stock: a test event stock take-out goes to nowhere, from its own location', () => {
  assert.equal(testStockMoveError({ fromLocationId: EVENT_LOC, toLocationId: null }, EVENT_LOC), null);
});

test('stock: a test stock add never deducts from Office or any real location', () => {
  assert.notEqual(testStockMoveError({ fromLocationId: OFFICE_LOC, toLocationId: EVENT_LOC }, EVENT_LOC), null);
  assert.notEqual(testStockMoveError({ fromLocationId: STORE_LOC, toLocationId: EVENT_LOC }, EVENT_LOC), null);
});

test('stock: a test event can never move stock into or out of a real location', () => {
  assert.notEqual(testStockMoveError({ fromLocationId: EVENT_LOC, toLocationId: OFFICE_LOC }, EVENT_LOC), null);
  assert.notEqual(testStockMoveError({ fromLocationId: OFFICE_LOC, toLocationId: null }, EVENT_LOC), null);
});

test('create: a test event stores no Shopify location; a real event keeps its own', () => {
  const shopify = { shopify_location_id: 'gid://shopify/Location/1', shopify_location_name: 'Booth' };
  assert.deepEqual(shopifyFieldsForNewEvent(true, shopify), { shopify_location_id: null, shopify_location_name: null });
  assert.deepEqual(shopifyFieldsForNewEvent(false, shopify), shopify);
});

// Fake database: a chain that records writes and returns the given event row.
function fakeDb(eventRow: Record<string, unknown>, writes: string[]) {
  const chain = (data: unknown): any => {
    const b: any = {};
    for (const m of ['select', 'eq', 'is', 'order', 'limit', 'gte', 'in', 'not', 'range']) b[m] = () => b;
    b.maybeSingle = async () => ({ data, error: null });
    b.upsert = async () => { writes.push('event_history.upsert'); return { error: null }; };
    b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data, error: null }).then(res, rej);
    return b;
  };
  return {
    from(table: string) {
      if (table === 'events') return chain(eventRow);
      return chain(null);
    },
  };
}

test('snapshot: a test event is never written to event history', async () => {
  const writes: string[] = [];
  const out = await snapshotEvent(fakeDb({ id: OFFICE_EVENT, name: 'Office', start_date: '2026-12-14', end_date: '2026-12-15', category: 'x', is_test: true, stock_location_id: OFFICE_LOC }, writes) as never, OFFICE_EVENT);
  assert.deepEqual(out, { eventId: OFFICE_EVENT, status: 'skipped', reason: 'test event' });
  assert.deepEqual(writes, []);
});

test('snapshot: a real event called "cm" is not skipped by its name any more', async () => {
  const writes: string[] = [];
  const out = await snapshotEvent(fakeDb({ id: 'real-cm', name: 'cm', start_date: '2026-12-07', end_date: '2026-12-08', category: 'x', is_test: false, stock_location_id: EVENT_LOC }, writes) as never, 'real-cm');
  assert.equal(out.status, 'written');
  assert.deepEqual(writes, ['event_history.upsert']);
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n${passed} tests passed`);
})().catch((e) => { console.error(e); process.exit(1); });
