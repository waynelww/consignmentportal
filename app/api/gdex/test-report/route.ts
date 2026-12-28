// /admin/gdex/test-report: every GDEX call made in TEST mode (for GDEX's go-live review).
// Rows hold the operation, ok/fail, GDEX's error text and the CN: never a token, key or address.
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { gdexConfig } from '@/lib/gdex/env'
import { reportText, type TestCall } from '@/lib/gdex/report'

export const preferredRegion = 'sin1'

export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { data, error } = await auth.db.from('gdex_calls').select('at, operation, ok, http_status, error_text, consignment_no, ms')
    .eq('env', 'test').order('at', { ascending: true }).limit(1000)
  if (error) return json({ error: `GDEX call log not readable: ${error.message.slice(0, 120)}` }, 500)
  const rows = (data ?? []) as TestCall[]
  const cfg = gdexConfig()
  return json({ env: cfg.env, calls: rows, text: reportText(rows, cfg.env === 'test' ? cfg.host : 'myopenapi.gdexpress.com/api/demo/prime') })
}
