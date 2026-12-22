// Sale edit against the LOCAL test database (scripts/e2e/order-tracker/local-stack.sh), with the real
// schema and RLS. Invented data only (test stores TST-001 / TST-002). Refuses a non-local URL.
//
// Run:
//   scripts/e2e/order-tracker/local-stack.sh start
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   scripts/mobile/with-local-env.sh npx tsx scripts/test-sale-edit-db.ts
import assert from 'node:assert/strict'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { editSaleQuantity, SALE_FOR_EDIT_COLUMNS, type SaleForEdit } from '../lib/sales/edit-sale'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) {
  console.error('Refusing: NEXT_PUBLIC_SUPABASE_URL is not a local address.')
  process.exit(1)
}
const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const STORE_OWNER = { id: '00000000-0000-4000-8000-00000000a003', email: 'tracker-store@example.test', password: 'local-test-only-123' }
const TST1 = '88888888-0000-4000-8000-000000000001'
const PRODUCT = '22222222-0000-4000-8000-000000000001'

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}
const must = <T>(r: { data: T | null; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data as T }

async function setup() {
  must(await admin.from('profiles').update({ store_id: TST1 }).eq('id', STORE_OWNER.id).select('id'))
  must(await admin.from('stores').update({ commission_rate: 30 }).eq('id', TST1).select('id'))
  await admin.from('stock_movements').delete().eq('store_id', TST1).eq('product_id', PRODUCT)
  await admin.from('sales').delete().eq('store_id', TST1).eq('product_id', PRODUCT)
  await admin.from('store_inventory').delete().eq('store_id', TST1).eq('product_id', PRODUCT)
  must(await admin.from('store_inventory').insert({ store_id: TST1, product_id: PRODUCT, quantity_on_hand: 10 }).select('id'))
  const [s] = must(await admin.from('sales').insert({
    store_id: TST1, product_id: PRODUCT, quantity: 2, unit_price: 29.9, total_amount: 59.8,
    commission_amount: 17.94, xocks_revenue: 41.86, payment_method: 'cash',
  }).select('id')) as { id: string }[]
  return s.id
}
async function state(saleId: string) {
  const [sale] = must(await admin.from('sales').select(SALE_FOR_EDIT_COLUMNS).eq('id', saleId)) as unknown as SaleForEdit[]
  const [inv] = must(await admin.from('store_inventory').select('quantity_on_hand').eq('store_id', TST1).eq('product_id', PRODUCT)) as { quantity_on_hand: number }[]
  const movs = must(await admin.from('stock_movements').select('quantity, notes').eq('reference_id', saleId)) as { quantity: number }[]
  return { sale: { ...sale, unit_price: Number(sale.unit_price), total_amount: Number(sale.total_amount), commission_amount: Number(sale.commission_amount), xocks_revenue: Number(sale.xocks_revenue) }, stock: inv.quantity_on_hand, movs: movs.length }
}

// The admin client, except store_inventory updates fail (simulated outage), for the rollback test.
function adminWithBrokenInventory(): SupabaseClient {
  return new Proxy(admin, {
    get(target, prop, recv) {
      if (prop !== 'from') return Reflect.get(target, prop, recv)
      return (table: string) => {
        const q = target.from(table)
        if (table !== 'store_inventory') return q
        return new Proxy(q, { get(t, p, r) {
          if (p === 'update') return () => ({ eq: () => ({ eq: () => ({ select: async () => ({ data: null, error: { message: 'simulated inventory failure' } }) }) }) })
          const v = Reflect.get(t, p, r); return typeof v === 'function' ? v.bind(t) : v
        } })
      }
    },
  }) as SupabaseClient
}

async function main() {
  const saleId = await setup()

  await step('root cause: store_owner user-client update of sales changes 0 rows (no UPDATE policy)', async () => {
    const user = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    const signIn = await user.auth.signInWithPassword({ email: STORE_OWNER.email, password: STORE_OWNER.password })
    if (signIn.error) throw signIn.error
    const seen = must(await user.from('sales').select('id').eq('id', saleId)) as unknown[]
    assert.equal(seen.length, 1, 'store owner can see own sale')
    const r = await user.from('sales').update({ quantity: 5 }).eq('id', saleId).select('id')
    assert.equal(r.error, null)
    assert.equal((r.data ?? []).length, 0, 'update silently matched 0 rows')
    assert.equal((await state(saleId)).sale.quantity, 2)
  })

  await step('edit up 2 → 4: sale, totals, commission, stock and movement all change', async () => {
    const before = await state(saleId)
    const r = await editSaleQuantity(admin, before.sale, 4, STORE_OWNER.id)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    const s = await state(saleId)
    assert.deepEqual([s.sale.quantity, s.sale.total_amount, s.sale.commission_amount, s.sale.xocks_revenue], [4, 119.6, 35.88, 83.72])
    assert.equal(s.stock, 8)
    assert.equal(s.movs, 1)
  })

  await step('edit down 4 → 1: stock returned, totals and commission follow', async () => {
    const r = await editSaleQuantity(admin, (await state(saleId)).sale, 1, STORE_OWNER.id)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    const s = await state(saleId)
    assert.deepEqual([s.sale.quantity, s.sale.total_amount, s.sale.commission_amount, s.sale.xocks_revenue], [1, 29.9, 8.97, 20.93])
    assert.equal(s.stock, 11)
    assert.equal(s.movs, 2)
  })

  await step('increase beyond stock → 400, nothing changes', async () => {
    const before = await state(saleId)
    const r = await editSaleQuantity(admin, before.sale, 1 + 12, STORE_OWNER.id) // needs 12, 11 on hand
    assert.equal(r.status, 400)
    assert.deepEqual(await state(saleId), before)
  })

  await step('inventory update fails → sale rolled back, no movement row', async () => {
    const before = await state(saleId)
    const r = await editSaleQuantity(adminWithBrokenInventory(), before.sale, 3, STORE_OWNER.id)
    assert.equal(r.status, 500)
    assert.match(String(r.body.error), /sale was not changed/)
    assert.deepEqual(await state(saleId), before)
  })

  await step('stale read (someone else changed the sale) → 500 "Sale not updated", nothing changes', async () => {
    const before = await state(saleId)
    const r = await editSaleQuantity(admin, { ...before.sale, quantity: 7 }, 2, STORE_OWNER.id)
    assert.equal(r.status, 500)
    assert.equal(r.body.error, 'Sale not updated')
    assert.deepEqual(await state(saleId), before)
  })

  console.log(`\n${passed} passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
