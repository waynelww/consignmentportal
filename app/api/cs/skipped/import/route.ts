import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { realDeps } from '@/lib/cs/deps'
import { GmailRateLimited } from '@/lib/cs/gmail'
import { importThread } from '@/lib/cs/poll'
import { processConversation } from '@/lib/cs/process'

export const preferredRegion = 'sin1'
export const maxDuration = 300

/** POST /api/cs/skipped/import {id} — "Import anyway": fetch the Gmail thread and import it as a CS conversation. */
export async function POST(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const body = (await request.json().catch(() => null)) as { id?: string } | null
  if (!body?.id) return json({ error: 'Missing id' }, 400)
  const { data: row } = await auth.db.from('cs_skipped').select('id, gmail_thread_id').eq('id', body.id).maybeSingle()
  if (!row) return json({ error: 'Already imported or not found' }, 404)
  const deps = await realDeps(auth.db)
  if (!deps.gmail) return json({ error: 'Gmail is not connected' }, 409)
  try {
    const r = await importThread(deps, row.gmail_thread_id as string, null, { actor: auth.name, anyway: true })
    if (!r.ok) return json({ error: r.error }, 409)
    const { data: conv } = await auth.db.from('cs_conversations').select('status').eq('id', r.conversationId).single()
    if (conv?.status === 'new') {
      try { await processConversation(deps, r.conversationId, { actor: auth.name }) } catch { /* left as New; the next poll run drafts it */ }
    }
    return json({ ok: true, conversationId: r.conversationId, added: r.added })
  } catch (e) {
    if (e instanceof GmailRateLimited) return json({ error: 'Gmail is busy (rate limit). Try again in a minute.' }, 429)
    return json({ error: 'Import failed. Try again.' }, 502)
  }
}
