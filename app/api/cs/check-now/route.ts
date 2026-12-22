import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { realDeps } from '@/lib/cs/deps'
import { pollInbox } from '@/lib/cs/poll'

export const preferredRegion = 'sin1'
export const maxDuration = 300

/** POST /api/cs/check-now — the "Check now" button: one poll run, same as the cron. */
export async function POST() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const deps = await realDeps(auth.db)
  const s = await pollInbox(deps, { budgetMs: 120_000, actor: auth.name })
  return json(s, s.ok ? 200 : 502)
}
