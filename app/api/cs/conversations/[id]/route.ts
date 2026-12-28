import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { getOrderStatus } from '@/lib/orders/status'
import { waMeLink } from '@/lib/orders/flexship-message'
import { loadChaseSettings, loadTargets } from '@/lib/orders/targets'
import { runAction, type CsAction } from '@/lib/cs/actions'
import { fmtAddress } from '@/lib/cs/address'
import { currentDraft, loadConversation } from '@/lib/cs/core'
import { realDeps } from '@/lib/cs/deps'
import { overdueReason } from '@/lib/cs/escalate'
import { promiseSetTimes } from '@/lib/cs/promise'
import { gmailStatus, gmailThreadLink } from '@/lib/cs/gmail'
import { loadCsSettings } from '@/lib/cs/settings'
import { linkSource } from '@/lib/cs/link'

/** Events that change a conversation's status: the newest one says how it got to 'done'. */
const STATUS_EVENTS = new Set(['ack_closed', 'done', 'received', 'reply_seen', 'drafted', 'auto_sent', 'approved', 'not_cs', 'back_to_cs', 'handed', 'redraft', 'rejected', 'retry', 'write_myself', 'imported_anyway', 'back_to_ready'])
import { ACK_CLOSED_EVENT, ACK_CLOSED_LINE } from '@/lib/cs/ack'

export const preferredRegion = 'sin1'
export const maxDuration = 300

const UUID = /^[0-9a-f-]{36}$/i

/** GET /api/cs/conversations/<id> — messages, the draft, the order card, the event log. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!UUID.test(id)) return json({ error: 'Not found' }, 404)
  const L = await loadConversation(auth.db, id)
  if (!L) return json({ error: 'Not found' }, 404)
  const now = new Date()
  const [settings, gmail, { data: events }] = await Promise.all([
    loadCsSettings(auth.db),
    gmailStatus(auth.db),
    auth.db.from('cs_events').select('id, kind, actor, body, at').eq('conversation_id', id).order('at', { ascending: false }).limit(200),
  ])
  let order = null
  // How the order was linked: confirmation_reply / customer_gave_number / person_picked (null = none or an older email/name link).
  const linkedHow = await linkSource(auth.db, id)
  if (L.conv.shopify_order_name) {
    const r = await getOrderStatus({ orderName: L.conv.shopify_order_name }, { db: auth.db, now, targets: await loadTargets(auth.db) })
    const s = r.orders[0]
    const domain = process.env.SHOPIFY_STORE_DOMAIN
    const num = L.conv.shopify_order_name.replace('#', '')
    order = s
      ? { name: s.order_name, stage: s.stage_label, customerLine: s.customer_line, trackingLink: s.tracking_link, trackingNo: s.tracking_no, canChangeAddress: s.can_change_address, found: true,
          shopifyLink: domain ? `https://${domain}/admin/orders?query=${encodeURIComponent(num)}` : null }
      : { name: L.conv.shopify_order_name, found: false, stage: null, customerLine: null, trackingLink: null, trackingNo: null, canChangeAddress: false,
          shopifyLink: domain ? `https://${domain}/admin/orders?query=${encodeURIComponent(num)}` : null }
  }
  const draft = currentDraft(L.drafts)
  const promiseSetAt = (await promiseSetTimes(auth.db, [L.conv])).get(L.conv.id) ?? null
  const lastApproved = [...L.drafts].reverse().find((d) => d.status === 'approved') ?? null
  // The "Message Flexship" card: an address-change request while Flexship is not updated.
  let flexship = null
  const open = [...L.drafts].reverse().flatMap((d) => d.actions).find((a) => a.key === 'flexship_updated' && a.address)
  if (L.conv.flexship_pending && open?.address) {
    const doId = open.label.match(/DO ([^,)]+)/)?.[1] ?? '?'
    const message = `Hi Flexship, please change the delivery address for order ${L.conv.shopify_order_name} (DO ${doId}) to:\n${fmtAddress(open.address)}\nPlease reply once it is updated. Thank you!`
    const chase = await loadChaseSettings(auth.db)
    flexship = { message, waLink: chase.whatsapp ? waMeLink(chase.whatsapp, message) : null, done: !!open.done }
  }
  return json({
    conv: L.conv,
    messages: L.messages,
    draft,
    lastApproved,
    history: L.drafts.map((d) => ({ id: d.id, version: d.version, kind: d.kind, status: d.status, edited: d.edited, created_at: d.created_at, reject_reason: d.reject_reason })),
    events: events ?? [],
    order,
    linkedHow,
    ackClosed: L.conv.status === 'done' && (events ?? []).find((e) => STATUS_EVENTS.has(e.kind as string))?.kind === ACK_CLOSED_EVENT ? ACK_CLOSED_LINE : null,
    flexship,
    overdue: overdueReason(L.conv, now, settings, promiseSetAt),
    gmailLink: gmailThreadLink(L.conv.gmail_thread_id),
    gmail: gmail.status,
    sendMode: settings.sendMode,
  })
}

/** POST /api/cs/conversations/<id> — Approve, Redraft, Reject, … (lib/cs/actions.ts). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!UUID.test(id)) return json({ error: 'Not found' }, 404)
  const body = (await request.json().catch(() => null)) as CsAction | null
  if (!body?.action) return json({ error: 'Bad request' }, 400)
  const deps = await realDeps(auth.db)
  try {
    const r = await runAction(deps, id, body, auth.name)
    return json(r, r.ok ? 200 : 422)
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200)
    await auth.db.from('cs_events').insert({ conversation_id: id, kind: 'action_error', actor: auth.name, body: `${body.action}: ${msg}` })
    return json({ ok: false, error: `${body.action} failed: ${msg}. Try again, or Hand to person.` }, 500)
  }
}
