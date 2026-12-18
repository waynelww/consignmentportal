/**
 * POST /api/admin/orders/flexship-test (super_admin only)
 * Signs in to Flexship, reads one order list page and one tracking page, signs out, and reports
 * what it found: counts and column names only. No customer details, no password.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { FlexshipClient } from '@/lib/flexship/client'
import { flexshipConfigured, redactSecrets } from '@/lib/flexship/config'

export const maxDuration = 60

export async function POST() {
  const auth = await requireOrdersAdmin({ superAdminOnly: true })
  if ('error' in auth) return auth.error
  const started = new Date()
  const { data: run } = await auth.db.from('order_tracker_runs').insert({ kind: 'flexship_test', started_at: started.toISOString() }).select('id').single()
  const steps: { step: string; ok: boolean; detail: string }[] = []
  let ok = false
  if (!flexshipConfigured()) {
    steps.push({ step: 'Sign in', ok: false, detail: 'Flexship not connected: FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD are not set in Vercel' })
  } else {
    const client = new FlexshipClient()
    try {
      await client.signIn()
      steps.push({ step: 'Sign in', ok: true, detail: 'Signed in' })
      const list = await client.readOrderListPage()
      if (!list.ok) steps.push({ step: 'Order list', ok: false, detail: list.reason })
      else {
        const withTracking = list.data.rows.filter((r) => r.trackingNo)
        steps.push({ step: 'Order list', ok: true, detail: `${list.data.rows.length} rows; columns found: ${list.data.columnsFound.join(', ')}; ${withTracking.length} with a tracking no` })
        const sample = withTracking[0]?.trackingNo
        if (!sample) steps.push({ step: 'Tracking page', ok: false, detail: 'No order with a tracking no on the first page to test' })
        else {
          const tr = await client.readTracking(sample)
          if (!tr.ok) steps.push({ step: 'Tracking page', ok: false, detail: tr.reason })
          else {
            const kinds = [...new Set(tr.data.scans.map((s) => s.kind).filter(Boolean))]
            steps.push({ step: 'Tracking page', ok: true, detail: `${tr.data.scans.length} scans (${kinds.join(', ') || 'none recognised'}); ${tr.data.unrecognised} label(s) not recognised` })
          }
        }
      }
      ok = steps.every((s) => s.ok)
    } catch (e) {
      steps.push({ step: steps.length ? 'Read' : 'Sign in', ok: false, detail: redactSecrets(e instanceof Error ? e.message : String(e)) })
    } finally {
      await client.signOut()
      steps.push({ step: 'Sign out', ok: true, detail: `${client.requests} request(s) in total` })
    }
  }
  const firstFail = steps.find((s) => !s.ok)
  if (run) {
    await auth.db.from('order_tracker_runs').update({
      finished_at: new Date().toISOString(), ok, flexship_connected: flexshipConfigured(), flexship_ok: ok,
      flexship_error: firstFail ? `${firstFail.step}: ${firstFail.detail}` : null, summary: { steps },
    }).eq('id', (run as { id: string }).id)
  }
  return json({ ok, steps })
}
