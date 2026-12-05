/**
 * One-off (2026-12-05): retry first-timer code grants for members who are
 * verified (have a valid order) but whose Shopify grant failed earlier —
 * "Email has already been taken" / "Phone is invalid" before the email
 * fallback existed in findOrCreateCustomerByPhone. Idempotent: members with
 * all three codes are returned as-is by grantFirstTimerCodes.
 *
 * Run: npx tsx scripts/retry-gang-grants.ts
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'

for (const line of readFileSync(resolve(__dirname, '../.env.local'), 'utf8').split('\n')) {
  const i = line.indexOf('=')
  if (i > 0 && !line.startsWith('#')) {
    const k = line.slice(0, i).trim()
    if (!process.env[k]) process.env[k] = line.slice(i + 1).trim()
  }
}

import { createClient } from '@supabase/supabase-js'
import { grantFirstTimerCodes } from '../lib/gang/first-timer'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

async function main() {
  const { data: missing, error } = await sb
    .from('gang_members')
    .select('id, name')
    .or('freepair_code.is.null,lifetime_code.is.null,buy5_code.is.null')
  if (error) throw new Error(error.message)

  // Only members who actually have a verified order deserve the codes.
  const { data: valid, error: validErr } = await sb
    .from('gang_order_submissions')
    .select('member_id')
    .eq('status', 'valid')
  if (validErr) throw new Error(validErr.message)
  const validSet = new Set((valid ?? []).map((r) => r.member_id))

  const targets = (missing ?? []).filter((m) => validSet.has(m.id))
  console.log(`${missing?.length ?? 0} members missing a code, ${targets.length} of them verified — retrying those`)

  let ok = 0
  let failed = 0
  for (const m of targets) {
    const codes = await grantFirstTimerCodes(sb, m.id)
    if (codes?.freepair_code && codes?.lifetime_code && codes?.buy5_code) {
      ok++
      console.log(`OK   ${m.name}: ${codes.freepair_code} / ${codes.lifetime_code} / ${codes.buy5_code}`)
    } else {
      failed++
      console.log(`FAIL ${m.name}: ${JSON.stringify(codes)}`)
    }
  }
  console.log('──────────────────────────────')
  console.log(`DONE: ${ok} members now have all 3 codes, ${failed} still incomplete`)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
