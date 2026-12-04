/**
 * One-off repair (2026-12-04): team-uploaded order numbers were stored with
 * CSV artefacts (wrapping quotes + tab characters), so pending submissions
 * never matched them. This script:
 *   1. rewrites gang_valid_orders / gang_order_items / pending
 *      gang_order_submissions to the canonical normalizeOrderNumber() form
 *   2. re-runs the standard reconciliation (uploadGangOrderNumbers) batch
 *      by original batch_date, which flips matching pending submissions to
 *      valid, assigns draw tickets and grants first-timer codes.
 * Safe to re-run: every step is idempotent.
 *
 * Run: npx tsx scripts/fix-gang-order-numbers.ts
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'

// Load .env.local before any lib that reads process.env at call time.
for (const line of readFileSync(resolve(__dirname, '../.env.local'), 'utf8').split('\n')) {
  const i = line.indexOf('=')
  if (i > 0 && !line.startsWith('#')) {
    const k = line.slice(0, i).trim()
    if (!process.env[k]) process.env[k] = line.slice(i + 1).trim()
  }
}

import { createClient } from '@supabase/supabase-js'
import { normalizeOrderNumber } from '../lib/gang/order-number'
import { uploadGangOrderNumbers } from '../lib/gang/upload-orders'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

async function fetchAll<T>(table: string, cols: string): Promise<T[]> {
  let all: T[] = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from(table).select(cols).range(i, i + 999)
    if (error) throw new Error(`${table}: ${error.message}`)
    all = all.concat((data ?? []) as T[])
    if (!data || data.length < 1000) break
  }
  return all
}

async function main() {
  // ── 1. Clean gang_valid_orders ─────────────────────────────────────
  type ValidRow = { id: string; order_number: string; platform: string | null; batch_date: string | null }
  const valid = await fetchAll<ValidRow>('gang_valid_orders', 'id, order_number, platform, batch_date')
  let fixed = 0
  let deleted = 0
  const seen = new Set<string>()
  for (const r of valid) {
    const clean = normalizeOrderNumber(r.order_number)
    if (clean === r.order_number) {
      seen.add(clean)
      continue
    }
    if (seen.has(clean) || valid.some((v) => v.order_number === clean)) {
      // clean twin already exists — the dirty row is a duplicate
      const { error } = await sb.from('gang_valid_orders').delete().eq('id', r.id)
      if (error) console.error('delete failed', r.order_number, error.message)
      else deleted++
    } else {
      const { error } = await sb.from('gang_valid_orders').update({ order_number: clean }).eq('id', r.id)
      if (error) console.error('update failed', r.order_number, error.message)
      else {
        fixed++
        seen.add(clean)
      }
    }
  }
  console.log(`gang_valid_orders: ${valid.length} rows — ${fixed} normalized, ${deleted} dirty duplicates removed`)

  // ── 2. Clean gang_order_items (table may not exist on live yet) ────
  type ItemRow = { id: string; order_number: string }
  try {
    const items = await fetchAll<ItemRow>('gang_order_items', 'id, order_number')
    let itemsFixed = 0
    for (const r of items) {
      const clean = normalizeOrderNumber(r.order_number)
      if (clean === r.order_number) continue
      const { error } = await sb.from('gang_order_items').update({ order_number: clean }).eq('id', r.id)
      if (!error) itemsFixed++
    }
    console.log(`gang_order_items: ${itemsFixed} normalized`)
  } catch (e) {
    console.log(`gang_order_items: skipped (${e instanceof Error ? e.message : e})`)
  }

  // ── 3. Clean PENDING submissions (customer-typed spaces/dashes) ────
  type SubRow = { id: string; order_number: string }
  const pending = await fetchAll<SubRow>('gang_order_submissions', 'id, order_number').then((rows) => rows)
  const { data: pendOnly, error: pendErr } = await sb
    .from('gang_order_submissions')
    .select('id, order_number')
    .eq('status', 'pending')
  if (pendErr) throw new Error(pendErr.message)
  let subsFixed = 0
  for (const r of pendOnly ?? []) {
    const clean = normalizeOrderNumber(r.order_number)
    if (clean === r.order_number) continue
    const { error } = await sb.from('gang_order_submissions').update({ order_number: clean }).eq('id', r.id)
    if (!error) subsFixed++
  }
  console.log(`pending submissions: ${subsFixed} normalized (of ${pendOnly?.length ?? 0} pending, ${pending.length} total)`)

  // ── 4. Re-run reconciliation per original batch_date ───────────────
  const cleanedValid = await fetchAll<ValidRow>('gang_valid_orders', 'id, order_number, platform, batch_date')
  const byBatch = new Map<string, ValidRow[]>()
  for (const r of cleanedValid) {
    const d = r.batch_date ?? 'unknown'
    if (!byBatch.has(d)) byBatch.set(d, [])
    byBatch.get(d)!.push(r)
  }
  let totalMatched = 0
  let totalPerks = 0
  for (const [date, rows] of [...byBatch.entries()].sort()) {
    const result = await uploadGangOrderNumbers(
      sb,
      rows.map((r) => ({ order_number: r.order_number, platform: r.platform ?? undefined })),
      date === 'unknown' ? undefined : date,
    )
    if (result.matched > 0) {
      console.log(`batch ${date}: matched ${result.matched}, perks granted ${result.perksGranted}`)
    }
    totalMatched += result.matched
    totalPerks += result.perksGranted
  }
  const { count: stillPending } = await sb
    .from('gang_order_submissions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
  console.log('──────────────────────────────')
  console.log(`DONE: ${totalMatched} submissions newly verified, ${totalPerks} first-timer perk sets granted, ${stillPending} still pending`)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
