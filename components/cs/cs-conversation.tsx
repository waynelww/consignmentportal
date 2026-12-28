'use client'

// /admin/cs/<id> — one conversation: messages, order card, the editable draft, facts, the actions
// checklist, and every way out (Approve, Redraft, Reject, Hand to person, Mark done, Not CS, …).
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Check, ExternalLink, Loader2, Mail, MessageCircle, Paperclip } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import { PROMISE_FACT, STATUS_LABELS, type CsConversation, type CsDraft, type CsMessage } from '@/lib/cs/types'
import { Modal, StickyActionBar } from '@/components/shared/mobile'
import { GdexCard } from '@/components/gdex/gdex-card'
import { api, Badge, btnDark, btnLight, btnRed, input, LANG, topicLabel } from './shared'

interface Data {
  conv: CsConversation
  messages: CsMessage[]
  draft: CsDraft | null
  lastApproved: CsDraft | null
  history: { id: string; version: number; kind: string; status: string; edited: boolean; created_at: string; reject_reason: string | null }[]
  events: { id: string; kind: string; actor: string; body: string | null; at: string }[]
  order: { name: string; found: boolean; stage: string | null; customerLine: string | null; trackingLink: string | null; trackingNo: string | null; canChangeAddress: boolean; shopifyLink: string | null } | null
  flexship: { message: string; waLink: string | null; done: boolean } | null
  /** How the order was linked: 'confirmation_reply' | 'customer_gave_number' | 'person_picked' | 'none' | null. */
  linkedHow: string | null
  /** "Closed: customer only acknowledged" when the last thing that closed it was a thanks-only message. */
  ackClosed?: string | null
  overdue: string | null
  gmailLink: string
  gmail: string | null
  sendMode: string
}
interface Result { ok: boolean; message: string; error?: string; reasons?: string[]; gmailLink?: string }

/** How the order was linked (cs_events 'order_linked'). */
const LINKED_HOW: Record<string, string> = {
  confirmation_reply: 'Linked: the customer replied to our order email',
  customer_gave_number: 'Linked: the customer gave this order number',
  person_picked: 'Linked: picked by a person',
}

type Dialog = null | 'reject' | 'redraft' | 'hand' | 'override'

export function CsConversationPage({ id }: { id: string }) {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [note, setNote] = useState('')
  const [reasons, setReasons] = useState<string[] | null>(null)
  const [orderPick, setOrderPick] = useState('')
  const [gmailLink, setGmailLink] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await api<Data>(`/api/cs/conversations/${id}`)
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    setError(null); setData(r.data); setBody(r.data.draft?.body ?? ''); setReasons(null)
  }, [id])
  useEffect(() => { void load() }, [load])

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action)
    const r = await api<Result>(`/api/cs/conversations/${id}`, { method: 'POST', body: JSON.stringify({ action, ...extra }) })
    setBusy(null)
    if (r.data.reasons?.length) setReasons(r.data.reasons)
    if (!r.ok || !r.data.ok) {
      toast.error(r.data.error ?? r.data.message ?? 'Failed')
      if (action === 'approve' && r.data.reasons?.length) setDialog('override')
      await load()
      if (r.data.reasons?.length) setReasons(r.data.reasons)
      return false
    }
    toast.success(r.data.message)
    if (r.data.gmailLink) setGmailLink(r.data.gmailLink)
    setDialog(null); setNote('')
    await load()
    if (action === 'edit' && r.data.reasons?.length) setReasons(r.data.reasons)
    return true
  }

  if (error) return <div className="p-3 sm:p-4 lg:p-6"><div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={load}>Try again</button> · <Link className="underline" href="/admin/cs">Back to inbox</Link></div></div>
  if (!data) return <div className="p-6 flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>

  const { conv, draft } = data
  const dirty = !!draft && body.trim() !== draft.body.trim()
  const isNotCs = conv.status === 'not_cs'
  const isDone = conv.status === 'done'
  const errored = !!conv.last_error
  const blocked = draft?.status === 'blocked'
  const showReasons = reasons ?? (blocked ? draft!.checker_reasons : null)

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-6xl space-y-3 pb-28 lg:pb-6">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/cs" className={btnLight} data-testid="cs-back"><ArrowLeft className="h-4 w-4" /> Inbox</Link>
        <a href={data.gmailLink} target="_blank" rel="noreferrer" className={btnLight} data-testid="cs-open-gmail"><Mail className="h-4 w-4" /> Open in Gmail</a>
        <span className="ml-auto rounded-full bg-gray-900 px-3 py-1 text-xs font-semibold text-[#FFD700]" data-testid="cs-status">{STATUS_LABELS[conv.status]}</span>
      </div>

      <div className="rounded-xl border bg-white p-3">
        <h1 className="font-bold break-words">{conv.subject || '(no subject)'}</h1>
        <p className="text-sm text-gray-600 break-words">{conv.customer_name ? `${conv.customer_name} · ` : ''}{conv.customer_email}</p>
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          <span className="rounded-full bg-gray-100 px-2 py-0.5 capitalize">{topicLabel(conv.topic)}</span>
          <span className="rounded-full bg-gray-100 px-2 py-0.5">{LANG[conv.language] ?? conv.language}</span>
          {conv.is_angry && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">Upset</span>}
          {conv.asks_for_human && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">Asked for a person</span>}
          {data.overdue && <Badge name="Overdue" />}
          {blocked && <Badge name="Blocked" />}
          {errored && <Badge name="Error" />}
          {conv.flexship_pending && <Badge name="Flexship" />}
        </div>
        {/* What happens next, and who does it: never a dead end. */}
        <p className="mt-2 text-sm text-gray-800" data-testid="cs-next">{nextStep(data)}</p>
        {data.ackClosed && <p className="mt-1 text-xs text-gray-500" data-testid="cs-ack-closed">{data.ackClosed}</p>}
        {conv.needs_reason && <p className="mt-1 text-sm text-gray-600 break-words">Why: {conv.needs_reason}</p>}
        {data.overdue && <p className="mt-1 text-sm font-semibold text-red-700">{data.overdue}</p>}
        {conv.promised_update_at && <p className="mt-1 text-sm text-gray-600">Customer was promised an update by {fmtDayTime(conv.promised_update_at)}</p>}
      </div>

      {errored && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="cs-error">
          <p className="font-semibold break-words">{conv.last_error}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button data-testid="cs-retry" className={btnDark} disabled={!!busy} onClick={() => act('retry')}>{busy === 'retry' && <Loader2 className="h-4 w-4 animate-spin" />}Retry</button>
            <button data-testid="cs-write-myself" className={btnLight} disabled={!!busy} onClick={() => act('write_myself')}>Write it myself</button>
          </div>
        </div>
      )}
      {gmailLink && (
        <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900" data-testid="cs-approved">
          Draft is in Gmail, in this thread. Open it, check it and press Send. <a className="font-semibold underline inline-flex min-h-10 items-center" href={gmailLink} target="_blank" rel="noreferrer">Open in Gmail</a>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-[1fr_380px]">
        <div className="space-y-3 min-w-0">
          {/* Draft */}
          {!isNotCs && (
            <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="cs-draft">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold mr-auto">Reply {draft ? `v${draft.version}` : ''} {draft && draft.kind !== 'reply' && <span className="text-xs font-normal text-gray-500">({draft.kind.replace('_', ' ')})</span>}</h2>
                {draft?.checker_ok && <span className="inline-flex items-center gap-1 text-xs text-green-700"><Check className="h-3 w-3" /> Checker passed</span>}
              </div>
              {draft ? (
                <>
                  <textarea data-testid="cs-draft-body" className={cn(input, 'min-h-64 font-sans leading-relaxed')} value={body} onChange={(e) => setBody(e.target.value)} />
                  {showReasons?.length ? (
                    <div className="rounded-lg border border-orange-200 bg-orange-50 p-2 text-sm text-orange-900" data-testid="cs-reasons">
                      <p className="font-semibold">The checker blocks this reply:</p>
                      <ul className="list-disc pl-5">{showReasons.map((r, i) => <li key={i} className="break-words">{r}</li>)}</ul>
                      <p className="mt-1 text-xs">Edit it and press Save, or Redraft. A person can still Approve anyway.</p>
                    </div>
                  ) : null}
                  {dirty && <button data-testid="cs-save" className={btnLight} disabled={!!busy} onClick={() => act('edit', { body })}>{busy === 'edit' && <Loader2 className="h-4 w-4 animate-spin" />}Save and check</button>}
                </>
              ) : (
                <div className="text-sm text-gray-600 space-y-2">
                  <p>No reply drafted yet.</p>
                  <div className="flex flex-wrap gap-2">
                    <button data-testid="cs-draft-now" className={btnDark} disabled={!!busy} onClick={() => act('retry')}>Draft it now</button>
                    <button data-testid="cs-write-myself-empty" className={btnLight} disabled={!!busy} onClick={() => act('write_myself')}>Write it myself</button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Messages */}
          <section className="rounded-xl border bg-white p-3 space-y-3" data-testid="cs-messages">
            <h2 className="font-semibold">Messages ({data.messages.length})</h2>
            {[...data.messages].reverse().map((m) => (
              <article key={m.id} className={cn('rounded-lg p-3 text-sm', m.direction === 'in' ? 'bg-gray-50' : 'bg-yellow-50')}>
                <div className="flex flex-wrap gap-x-2 text-xs text-gray-500">
                  <span className="font-semibold text-gray-700">{m.direction === 'in' ? (m.from_name || m.from_email) : 'Xocks (sent)'}</span>
                  <span>{m.sent_at ? fmtDayTime(m.sent_at) : ''}</span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words">{m.body_text}</p>
                {m.has_attachments && <p className="mt-1 flex items-center gap-1 text-xs text-gray-600"><Paperclip className="h-3 w-3" /> {m.attachment_names.join(', ') || 'attachment'} (open in Gmail)</p>}
              </article>
            ))}
          </section>
        </div>

        <aside className="space-y-3 min-w-0">
          {/* Order card */}
          <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="cs-order">
            <h2 className="font-semibold">Order</h2>
            {data.order ? (
              <div className="text-sm space-y-1">
                <p className="font-semibold">{data.order.name} {data.order.stage && <span className="font-normal text-gray-600">· {data.order.stage}</span>}</p>
                {!data.order.found && <p className="text-gray-600">Not in the order tracker yet.</p>}
                {data.linkedHow && LINKED_HOW[data.linkedHow] && <p className="text-xs text-gray-500" data-testid="cs-order-how">{LINKED_HOW[data.linkedHow]}</p>}
                {data.order.customerLine && <p className="text-gray-700 break-words">{data.order.customerLine}</p>}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Link className={btnLight} href={`/admin/orders/${encodeURIComponent(data.order.name.replace('#', ''))}`}>Order page</Link>
                  {data.order.trackingLink && <a className={btnLight} href={data.order.trackingLink} target="_blank" rel="noreferrer">Tracking <ExternalLink className="h-3 w-3" /></a>}
                  {data.order.shopifyLink && <a className={btnLight} href={data.order.shopifyLink} target="_blank" rel="noreferrer">Shopify <ExternalLink className="h-3 w-3" /></a>}
                </div>
              </div>
            ) : <p className="text-sm text-gray-600">No order linked — the reply asks for the order number.</p>}
            {(conv.order_candidates?.length ?? 0) > 0 && (
              <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-2" data-testid="cs-order-picker">
                <p className="text-xs font-semibold text-amber-900">Possible orders (not confirmed by the customer): {conv.order_candidates.join(' ')}</p>
                <p className="text-xs text-amber-900">Team only — never in the reply. Check it, then:</p>
                <div className="flex flex-wrap gap-2">{conv.order_candidates.map((o) => (
                  <button key={o} className={btnLight} disabled={!!busy} data-testid="cs-use-order" onClick={() => act('pick_order', { orderName: o })}>Use this order {o}</button>
                ))}</div>
              </div>
            )}
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (orderPick.trim()) void act('pick_order', { orderName: orderPick }) }}>
              <input data-testid="cs-order-input" className={input} placeholder="Set order, e.g. #28123" value={orderPick} onChange={(e) => setOrderPick(e.target.value)} />
              <button data-testid="cs-order-set" className={btnLight} disabled={!!busy || !orderPick.trim()} type="submit">Set</button>
            </form>
          </section>

          {/* GDEX return pickup (a person books; the AI only suggests it for change design / return topics) */}
          {!isNotCs && <GdexCard convId={conv.id} onChanged={() => void load()} />}

          {/* Flexship card (address change that Flexship still has to make) */}
          {data.flexship && (
            <section className="rounded-xl border border-purple-200 bg-purple-50 p-3 space-y-2" data-testid="cs-flexship">
              <h2 className="font-semibold">Message Flexship</h2>
              <p className="text-xs text-purple-900">Shopify has the new address. Flexship still has the old one: ask them, then tick “Flexship updated”.</p>
              <pre className="whitespace-pre-wrap break-words rounded bg-white p-2 text-xs">{data.flexship.message}</pre>
              <div className="flex flex-wrap gap-2">
                {data.flexship.waLink && <a className={btnDark} href={data.flexship.waLink} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> Open in WhatsApp</a>}
                <button className={btnLight} onClick={() => { void navigator.clipboard?.writeText(data.flexship!.message); toast.success('Copied') }}>Copy</button>
              </div>
            </section>
          )}

          {/* Facts + checklist */}
          {draft && (draft.facts.length > 0 || draft.actions.length > 0) && (
            <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="cs-facts">
              {draft.facts.length > 0 && (<>
                <h2 className="font-semibold">Facts the reply used</h2>
                <dl className="text-sm space-y-1">{draft.facts.map((f, i) => <div key={i} className="flex gap-2"><dt className="text-gray-500 shrink-0">{f.label}:</dt><dd className="break-words min-w-0">{f.label === PROMISE_FACT && Number.isFinite(Date.parse(f.value)) ? fmtDayTime(f.value) : f.value}</dd></div>)}</dl>
              </>)}
              {draft.actions.length > 0 && (<>
                <h2 className="font-semibold pt-1">Checklist for a person</h2>
                <p className="text-xs text-gray-500">XCMS does not do these (except the address change on Approve). Tick each when done; ticks are logged.</p>
                <ul className="space-y-1">
                  {draft.actions.map((a) => (
                    <li key={a.key}>
                      <label className="flex min-h-10 items-start gap-2 text-sm">
                        <input type="checkbox" data-testid={`cs-tick-${a.key}`} className="mt-1 h-5 w-5" checked={!!a.done} disabled={!!busy || (a.key === 'change_address')}
                          onChange={(e) => act('tick', { key: a.key, done: e.target.checked })} />
                        <span className="break-words min-w-0">{a.label}{a.done && a.done_by ? <span className="block text-xs text-gray-500">by {a.done_by}{a.done_at ? `, ${fmtDayTime(a.done_at)}` : ''}</span> : null}{a.key === 'change_address' && !a.done ? <span className="block text-xs text-gray-500">Runs on Approve (Shopify, then Flexship).</span> : null}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </>)}
            </section>
          )}

          {/* Log */}
          <details className="rounded-xl border bg-white p-3" data-testid="cs-log">
            <summary className="cursor-pointer font-semibold min-h-10 flex items-center">History ({data.events.length})</summary>
            <ul className="mt-2 space-y-1 text-xs">
              {data.events.map((e) => <li key={e.id} className="break-words"><span className="text-gray-500">{fmtDayTime(e.at)} · {e.actor}</span> — <b>{e.kind}</b>{e.body ? `: ${e.body}` : ''}</li>)}
            </ul>
          </details>
        </aside>
      </div>

      {/* Main actions */}
      <StickyActionBar className="flex flex-wrap gap-2">
        {isNotCs ? (
          <button data-testid="cs-back-to-cs" className={btnDark} disabled={!!busy} onClick={() => act('back_to_cs')}>{busy === 'back_to_cs' && <Loader2 className="h-4 w-4 animate-spin" />}Move back to CS</button>
        ) : (<>
          {draft && <button data-testid="cs-approve" className={btnDark} disabled={!!busy} onClick={() => act('approve', { body })}>{busy === 'approve' && <Loader2 className="h-4 w-4 animate-spin" />}{data.sendMode === 'send' ? 'Approve → Gmail draft' : 'Approve'}</button>}
          <button data-testid="cs-redraft" className={btnLight} disabled={!!busy} onClick={() => setDialog('redraft')}>Redraft</button>
          {draft && <button data-testid="cs-reject" className={btnRed} disabled={!!busy} onClick={() => setDialog('reject')}>Reject</button>}
          {conv.status !== 'needs_person' && <button data-testid="cs-hand" className={btnLight} disabled={!!busy} onClick={() => setDialog('hand')}>Hand to person</button>}
          {!isDone && <button data-testid="cs-done" className={btnLight} disabled={!!busy} onClick={() => act('done')}>Mark done</button>}
          <button data-testid="cs-not-cs" className={btnLight} disabled={!!busy} onClick={() => act('not_cs')}>Not CS</button>
        </>)}
      </StickyActionBar>

      {dialog && (
        <Modal label="Confirm" className="max-w-md p-4 space-y-3" onBackdrop={() => setDialog(null)}>
          {dialog === 'override' ? (<>
            <h3 className="font-semibold">Approve anyway?</h3>
            <p className="text-sm text-gray-700">The checker blocks this reply. It will go to Gmail as a draft; nothing is sent until a person presses Send in Gmail.</p>
            <ul className="list-disc pl-5 text-sm text-orange-900">{(reasons ?? []).map((r, i) => <li key={i}>{r}</li>)}</ul>
          </>) : (<>
            <h3 className="font-semibold">{dialog === 'reject' ? 'Reject this draft' : dialog === 'redraft' ? 'Redraft' : 'Hand to a person'}</h3>
            <label className="block text-sm">{dialog === 'reject' ? 'Why? (required — it helps the stats)' : 'Note (optional)'}
              <textarea data-testid="cs-dialog-note" className={cn(input, 'mt-1 min-h-24')} value={note} onChange={(e) => setNote(e.target.value)}
                placeholder={dialog === 'redraft' ? 'e.g. shorter, offer a free pair' : ''} />
            </label>
          </>)}
          <div className="flex flex-wrap gap-2 justify-end">
            <button data-testid="cs-dialog-cancel" className={btnLight} onClick={() => setDialog(null)}>Cancel</button>
            <button data-testid="cs-dialog-ok" className={dialog === 'reject' ? btnRed : btnDark} disabled={!!busy || (dialog === 'reject' && !note.trim())}
              onClick={() => dialog === 'override' ? act('approve', { body, override: true }) : dialog === 'reject' ? act('reject', { reason: note }) : dialog === 'redraft' ? act('redraft', { note }) : act('hand_to_person', { note })}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}{dialog === 'override' ? 'Approve anyway' : dialog === 'reject' ? 'Reject' : dialog === 'redraft' ? 'Redraft' : 'Hand over'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function nextStep(d: Data): string {
  const c = d.conv
  if (c.last_error) return 'Next: Retry, or press “Write it myself”. (Person)'
  if (d.gmail !== 'connected' && !['done', 'not_cs'].includes(c.status)) return 'Next: reconnect Gmail in Settings, then Approve. (Admin)'
  switch (c.status) {
    case 'new': return 'Next: XCMS drafts a reply on the next check (or press Redraft now). (XCMS)'
    case 'draft_ready': return 'Next: read the reply, edit if needed, press Approve. Then send it from Gmail. (Person)'
    case 'needs_person':
      if (c.flexship_pending) return 'Next: message Flexship with the new address, then tick “Flexship updated”. (Person)'
      return d.draft?.status === 'blocked' ? 'Next: fix the reply until the checker passes (or Approve anyway), then send from Gmail. (Person)' : 'Next: a person handles this — approve the holding reply, do the checklist, then Mark done. (Person)'
    case 'approved_draft_in_gmail': return 'Next: open Gmail and press Send on the draft. XCMS sees the sent reply and moves this on. (Person)'
    case 'replied': return 'Waiting on the customer. A new email from them is drafted automatically. Mark done when solved. (XCMS / Person)'
    case 'done': return 'Done. A new email from the customer reopens it.'
    case 'not_cs': return `Not customer service${c.not_cs_reason ? ` (${c.not_cs_reason})` : ''}. Move back to CS if that's wrong.`
  }
  return ''
}
