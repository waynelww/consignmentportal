// Unit tests for lib/sales/edit-sale.ts with an in-memory fake Supabase client (no network, no DB).
// Run: npx tsx scripts/test-sale-edit.ts
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { calcCommission, editSaleQuantity, type SaleForEdit } from '../lib/sales/edit-sale'

type Row = Record<string, unknown>
type Hooks = { failUpdate?: (table: string) => string | null; zeroRowUpdate?: (table: string, n: number) => boolean }

function fakeDb(seed: Record<string, Row[]>, hooks: Hooks = {}) {
  const tables: Record<string, Row[]> = JSON.parse(JSON.stringify(seed))
  const counts: Record<string, number> = {}
  const client = {
    from(table: string) {
      const filters: [string, unknown][] = []
      let op: 'select' | 'update' | 'insert' = 'select'
      let patch: Row | null = null
      const match = () => (tables[table] ?? []).filter((r) => filters.every(([k, v]) => r[k] === v))
      const run = () => {
        if (op === 'update') {
          counts[table] = (counts[table] ?? 0) + 1
          const err = hooks.failUpdate?.(table) ?? null
          if (err) return { data: null, error: { message: err } }
          if (hooks.zeroRowUpdate?.(table, counts[table])) return { data: [], error: null }
          const rows = match()
          rows.forEach((r) => Object.assign(r, patch))
          return { data: rows.map((r) => ({ id: r.id })), error: null }
        }
        return { data: match(), error: null }
      }
      const b = {
        select() { return b },
        eq(k: string, v: unknown) { filters.push([k, v]); return b },
        update(p: Row) { op = 'update'; patch = p; return b },
        insert(row: Row) { (tables[table] ??= []).push(row); return Promise.resolve({ error: null }) },
        single() {
          const r = run(); const d = r.data as Row[] | null
          return Promise.resolve(d && d.length === 1 ? { data: d[0], error: null } : { data: null, error: { message: 'not one row' } })
        },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
      }
      void op
      return b
    },
  }
  return { client: client as unknown as SupabaseClient, tables }
}

const STORE = 's1', PRODUCT = 'p1', SALE = 'sale1'
const sale: SaleForEdit = { id: SALE, store_id: STORE, product_id: PRODUCT, quantity: 2, unit_price: 29.9, total_amount: 59.8, commission_amount: 17.94, xocks_revenue: 41.86 }
const seed = () => ({
  stores: [{ id: STORE, commission_rate: 30 }],
  store_inventory: [{ id: 'inv1', store_id: STORE, product_id: PRODUCT, quantity_on_hand: 5 }],
  sales: [{ ...sale }],
  stock_movements: [] as Row[],
})

let passed = 0
async function t(name: string, fn: () => Promise<void> | void) { await fn(); passed++; console.log(`PASS ${name}`) }

async function main() {
  await t('calcCommission splits store cut and Xocks revenue', () => {
    assert.deepEqual(calcCommission(89.7, 30), { commission_amount: 26.91, xocks_revenue: 62.79 })
  })

  await t('increase: sale, totals, commission, stock and one movement change', async () => {
    const { client, tables } = fakeDb(seed())
    const r = await editSaleQuantity(client, sale, 3, 'u1')
    assert.equal(r.status, 200)
    assert.deepEqual(
      { q: tables.sales[0].quantity, t: tables.sales[0].total_amount, c: tables.sales[0].commission_amount, x: tables.sales[0].xocks_revenue },
      { q: 3, t: 89.7, c: 26.91, x: 62.79 })
    assert.equal(tables.store_inventory[0].quantity_on_hand, 4)
    assert.equal(tables.stock_movements.length, 1)
    assert.equal(tables.stock_movements[0].quantity, -1)
    assert.equal(tables.stock_movements[0].movement_type, 'adjustment_remove')
    if (r.ok) assert.equal(r.body.new_quantity, 3)
  })

  await t('decrease returns stock (adjustment_add)', async () => {
    const { client, tables } = fakeDb(seed())
    const r = await editSaleQuantity(client, sale, 1, 'u1')
    assert.equal(r.status, 200)
    assert.equal(tables.store_inventory[0].quantity_on_hand, 6)
    assert.equal(tables.stock_movements[0].movement_type, 'adjustment_add')
    assert.equal(tables.stock_movements[0].quantity, 1)
  })

  await t('0 rows on the sale update → 500 "Sale not updated", nothing else changes', async () => {
    const { client, tables } = fakeDb(seed(), { zeroRowUpdate: (tb) => tb === 'sales' })
    const r = await editSaleQuantity(client, sale, 3, 'u1')
    assert.equal(r.status, 500)
    assert.equal(r.body.error, 'Sale not updated')
    assert.equal(tables.store_inventory[0].quantity_on_hand, 5)
    assert.equal(tables.stock_movements.length, 0)
  })

  await t('inventory update error → sale put back, no movement', async () => {
    const { client, tables } = fakeDb(seed(), { failUpdate: (tb) => (tb === 'store_inventory' ? 'boom' : null) })
    const r = await editSaleQuantity(client, sale, 4, 'u1')
    assert.equal(r.status, 500)
    assert.match(String(r.body.error), /sale was not changed/)
    assert.deepEqual(tables.sales[0], { ...sale })
    assert.equal(tables.store_inventory[0].quantity_on_hand, 5)
    assert.equal(tables.stock_movements.length, 0)
  })

  await t('inventory update 0 rows (stock changed meanwhile) → sale put back', async () => {
    const { client, tables } = fakeDb(seed(), { zeroRowUpdate: (tb) => tb === 'store_inventory' })
    const r = await editSaleQuantity(client, sale, 1, 'u1')
    assert.equal(r.status, 500)
    assert.deepEqual(tables.sales[0], { ...sale })
    assert.equal(tables.stock_movements.length, 0)
  })

  await t('rollback itself fails → distinct error telling them to contact Xocks', async () => {
    const { client } = fakeDb(seed(), {
      failUpdate: (tb) => (tb === 'store_inventory' ? 'boom' : null),
      zeroRowUpdate: (tb, n) => tb === 'sales' && n === 2,
    })
    const orig = console.error; console.error = () => {}
    const r = await editSaleQuantity(client, sale, 4, 'u1')
    console.error = orig
    assert.equal(r.status, 500)
    assert.match(String(r.body.error), /could not be put back/)
  })

  await t('increase beyond stock → 400, nothing changes', async () => {
    const { client, tables } = fakeDb(seed())
    const r = await editSaleQuantity(client, sale, 8, 'u1') // needs 6 more, 5 on hand
    assert.equal(r.status, 400)
    assert.deepEqual(tables.sales[0], { ...sale })
    assert.equal(tables.store_inventory[0].quantity_on_hand, 5)
    assert.equal(tables.stock_movements.length, 0)
  })

  console.log(`\n${passed} passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
