// Edit a consignment sale's quantity: sale row, totals, commission and store stock change together.
//
// Called by PATCH /api/sales/[saleId] AFTER the route's auth checks have passed. Every read and
// write here uses the ADMIN (service-role) client: the `sales` table has no UPDATE policy for
// store_owner, so a user-client update silently changed 0 rows (the Sep–Dec 2026 bug).
//
// Order (so sale and stock can never disagree):
//   1. update the sale (guarded on its old quantity) and require the row back;
//   2. update store_inventory (guarded on its old quantity) and require the row back;
//      if that fails, put the sale back to its old quantity/amounts;
//   3. only then write the stock_movements "Edit sale …" row.
import type { SupabaseClient } from '@supabase/supabase-js'

export function calcCommission(totalAmount: number, commissionRate: number) {
  const commission = Number((totalAmount * commissionRate / 100).toFixed(2))
  return { commission_amount: commission, xocks_revenue: Number((totalAmount - commission).toFixed(2)) }
}

export type SaleForEdit = {
  id: string
  store_id: string
  product_id: string
  quantity: number
  unit_price: number
  total_amount: number
  commission_amount: number
  xocks_revenue: number
}

export const SALE_FOR_EDIT_COLUMNS = 'id, store_id, product_id, quantity, unit_price, total_amount, commission_amount, xocks_revenue'

export type EditSaleResult =
  | { ok: true; status: 200; body: {
      success: true; sale_id: string; old_quantity: number; new_quantity: number
      total_amount: number; commission_amount: number; xocks_revenue: number; new_stock: number
    } }
  | { ok: false; status: number; body: Record<string, unknown> }

const fail = (status: number, body: Record<string, unknown>): EditSaleResult => ({ ok: false, status, body })

/** `sale` must already be read with the admin client and authorised by the caller. */
export async function editSaleQuantity(
  admin: SupabaseClient,
  sale: SaleForEdit,
  newQuantity: number,
  userId: string,
): Promise<EditSaleResult> {
  const { data: store, error: storeErr } = await admin
    .from('stores').select('commission_rate').eq('id', sale.store_id).single()
  if (storeErr || !store) return fail(404, { error: 'Store not found' })

  const { data: inv, error: invErr } = await admin
    .from('store_inventory').select('id, quantity_on_hand')
    .eq('store_id', sale.store_id).eq('product_id', sale.product_id).single()
  if (invErr || !inv) return fail(404, { error: 'Inventory not found' })

  const oldQuantity = sale.quantity
  const delta = newQuantity - oldQuantity // positive = more sold, negative = returned

  if (delta > 0 && inv.quantity_on_hand < delta) {
    return fail(400, { error: 'Insufficient stock for quantity increase', available: inv.quantity_on_hand, delta })
  }

  const total_amount = Number((newQuantity * sale.unit_price).toFixed(2))
  const { commission_amount, xocks_revenue } = calcCommission(total_amount, store.commission_rate)

  // 1. Sale first. Guarded on the old quantity so a concurrent edit can't be overwritten.
  const { data: updatedSale, error: updErr } = await admin
    .from('sales')
    .update({ quantity: newQuantity, total_amount, commission_amount, xocks_revenue })
    .eq('id', sale.id).eq('quantity', oldQuantity)
    .select('id')
  if (updErr || !updatedSale || updatedSale.length === 0) {
    return fail(500, { error: 'Sale not updated', ...(updErr ? { details: updErr.message } : {}) })
  }

  // 2. Inventory. Guarded on the quantity we read, so a concurrent change counts as a failure.
  const new_quantity_on_hand = inv.quantity_on_hand - delta
  let invFailure: string | null = null
  if (delta !== 0) {
    const { data: updatedInv, error: invUpdErr } = await admin
      .from('store_inventory')
      .update({ quantity_on_hand: new_quantity_on_hand, updated_at: new Date().toISOString() })
      .eq('id', inv.id).eq('quantity_on_hand', inv.quantity_on_hand)
      .select('id')
    if (invUpdErr) invFailure = invUpdErr.message
    else if (!updatedInv || updatedInv.length === 0) invFailure = 'stock changed while saving, or row missing'
  }

  if (invFailure !== null) {
    // Put the sale back exactly as it was.
    const { data: restored, error: restoreErr } = await admin
      .from('sales')
      .update({
        quantity: oldQuantity,
        total_amount: sale.total_amount,
        commission_amount: sale.commission_amount,
        xocks_revenue: sale.xocks_revenue,
      })
      .eq('id', sale.id)
      .select('id')
    if (restoreErr || !restored || restored.length === 0) {
      console.error('[sales/edit] inventory update failed AND sale rollback failed', {
        saleId: sale.id, oldQuantity, newQuantity, invFailure, restoreErr: restoreErr?.message,
      })
      return fail(500, {
        error: 'Stock update failed and the sale could not be put back. Please tell the Xocks team.',
        details: invFailure,
      })
    }
    return fail(500, { error: 'Failed to update stock. The sale was not changed.', details: invFailure })
  }

  // 3. Movement log only after both writes succeeded.
  if (delta !== 0) {
    const { error: movErr } = await admin.from('stock_movements').insert({
      store_id: sale.store_id,
      product_id: sale.product_id,
      movement_type: delta > 0 ? 'adjustment_remove' : 'adjustment_add',
      quantity: -delta, // negative in stock terms for remove, positive for add
      reference_id: sale.id,
      notes: `Edit sale ${sale.id}: qty ${oldQuantity} → ${newQuantity}`,
      created_by: userId,
    })
    // The sale and stock are already consistent; a missing log row is logged, not surfaced.
    if (movErr) console.error('[sales/edit] stock_movements insert failed', { saleId: sale.id, error: movErr.message })
  }

  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      sale_id: sale.id,
      old_quantity: oldQuantity,
      new_quantity: newQuantity,
      total_amount,
      commission_amount,
      xocks_revenue,
      new_stock: new_quantity_on_hand,
    },
  }
}
