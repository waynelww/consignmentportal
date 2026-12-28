'use client'

// The "GDEX return pickup" card on a CS conversation. A person prepares the pickup (pre-filled from
// the order, editable), checks the postcode, picks a date, and presses Book pickup → confirm. The AI
// may suggest the card (change_design / return_refund topics); it never books.
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ExternalLink, FileText, Loader2, RefreshCw, Truck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import type { CardPickup, CardPrefill } from '@/lib/gdex/card'
import { Modal } from '@/components/shared/mobile'
import { api, btnDark, btnLight, btnRed, dayLabel, GdexBanner, input, PickupChip } from './shared'

interface CardData {
  enabled: boolean
  env: 'test' | 'live' | null
  banner: string | null
  missing: string[]
  suggested: boolean
  accountNo: string
  pickups: CardPickup[]
  active: CardPickup | null
  prefill: CardPrefill | null
  reasons: Record<string, string>
  payments: Record<string, string>
}
interface OpResult { ok: boolean; message?: string; error?: string; reasons?: string[]; checked?: boolean; valid?: boolean | null; text?: string; city?: string | null; state?: string | null; dates?: string[] }

type Form = Omit<CardPrefill, 'source' | 'payment_note'> & { pickup_date: string }

/** GDEX's state name → our list (GDEX may say "Pulau Pinang", "Wilayah Persekutuan …", "Malacca"). */
function stateFrom(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim().replace(/^(wilayah persekutuan|w\.?\s*p\.?)\s+/i, '').toLowerCase()
  if (!t) return null
  const alias: Record<string, string> = { 'pulau pinang': 'Penang', 'pinang': 'Penang', 'malacca': 'Melaka', 'n. sembilan': 'Negeri Sembilan', 'n sembilan': 'Negeri Sembilan' }
  return alias[t] ?? STATES.find((s) => s.toLowerCase() === t) ?? null
}

const STATES = ['Johor', 'Kedah', 'Kelantan', 'Kuala Lumpur', 'Labuan', 'Melaka', 'Negeri Sembilan', 'Pahang', 'Penang', 'Perak', 'Perlis', 'Putrajaya', 'Sabah', 'Sarawak', 'Selangor', 'Terengganu']

function formFrom(p: CardPickup | null, pre: CardPrefill | null): Form {
  if (p) {
    return {
      order_no: p.order_no, channel: 'web', reason: p.reason, payment_rule: p.payment_rule,
      sender_name: p.sender_name, sender_mobile: p.sender_mobile, sender_email: p.sender_email ?? '',
      sender_address1: p.sender_address1, sender_address2: p.sender_address2 ?? '', sender_address3: p.sender_address3 ?? '',
      sender_postcode: p.sender_postcode, sender_city: p.sender_city, sender_state: p.sender_state,
      weight_kg: p.weight_kg, pickup_date: p.pickup_date ?? '',
    }
  }
  const x = pre!
  return {
    order_no: x.order_no, channel: 'web', reason: x.reason, payment_rule: x.payment_rule, sender_name: x.sender_name,
    sender_mobile: x.sender_mobile, sender_email: x.sender_email, sender_address1: x.sender_address1, sender_address2: x.sender_address2,
    sender_address3: x.sender_address3, sender_postcode: x.sender_postcode, sender_city: x.sender_city, sender_state: x.sender_state,
    weight_kg: x.weight_kg, pickup_date: '',
  }
}

export function GdexCard({ convId, onChanged }: { convId: string; onChanged: () => void }) {
  const [data, setData] = useState<CardData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [postcodeNote, setPostcodeNote] = useState<{ tone: 'ok' | 'bad' | 'unchecked'; text: string } | null>(null)
  const [datesError, setDatesError] = useState<string | null>(null)
  const [dates, setDates] = useState<string[] | null>(null)
  const [dialog, setDialog] = useState<null | 'book' | 'cancel'>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [blocked, setBlocked] = useState<string[] | null>(null)
  const lastError = useRef<string | null>(null)
  // The tick shows at once; the saved state takes over when the server answers.
  const [proofTick, setProofTick] = useState<boolean | null>(null)

  const load = useCallback(async () => {
    const r = await api<CardData>(`/api/cs/conversations/${convId}/gdex`)
    if (!r.ok) { setErr(r.data.error ?? 'Could not load the GDEX card'); return }
    setErr(null); setData(r.data)
    const editable = !r.data.active || ['draft', 'failed'].includes(r.data.active.status)
    setForm(editable ? formFrom(r.data.active, r.data.prefill) : null)
  }, [convId])
  useEffect(() => { void load() }, [load])

  const op = async (name: string, body: Record<string, unknown>, opts: { reloadPage?: boolean; quiet?: boolean } = {}): Promise<OpResult | null> => {
    setBusy(name)
    try {
      const r = await api<OpResult>(`/api/cs/conversations/${convId}/gdex`, { method: 'POST', body: JSON.stringify({ op: name, ...body }) })
      lastError.current = null
      if (!r.ok || !r.data.ok) { lastError.current = r.data.error ?? `${name} failed`; toast.error(lastError.current); return null }
      // "…call GDEX…" (e.g. the rider could not be cancelled on the pickup day) stays on screen.
      if (!opts.quiet && r.data.message) { if (/call GDEX/i.test(r.data.message)) toast.warning(r.data.message, { duration: 20_000 }); else toast.success(r.data.message) }
      return r.data
    } finally {
      setBusy(null)
    }
  }

  if (err) return <section className="rounded-xl border bg-white p-3 text-sm text-red-700" data-testid="gdex-card">{err}</section>
  if (!data) return <section className="rounded-xl border bg-white p-3 text-sm text-gray-500" data-testid="gdex-card">Loading GDEX…</section>

  const a = data.active
  const shown = open || data.suggested || data.pickups.length > 0
  const canUse = !!data.env && data.enabled
  const set = (k: keyof Form, v: string | number) => setForm((f) => (f ? { ...f, [k]: v } : f))

  if (!shown) {
    return (
      <section className="rounded-xl border bg-white p-3" data-testid="gdex-card">
        <button data-testid="gdex-open" className={btnLight} onClick={() => setOpen(true)}><Truck className="h-4 w-4" /> GDEX return pickup</button>
      </section>
    )
  }

  const save = async () => {
    if (!form) return
    const r = await op('save', { id: a && ['draft', 'failed'].includes(a.status) ? a.id : null, input: { ...form, weight_kg: Number(form.weight_kg), pickup_date: form.pickup_date || null } })
    if (r) await load()
  }
  const checkPostcode = async () => {
    if (!form) return
    const r = await op('postcode', { postcode: form.sender_postcode }, { quiet: true })
    // A valid answer fills City / State only where they are still empty.
    if (r?.valid) {
      const st = stateFrom(r.state)
      setForm((f) => (f ? { ...f, sender_city: f.sender_city.trim() ? f.sender_city : (r.city ?? f.sender_city), sender_state: f.sender_state ? f.sender_state : (st ?? f.sender_state) } : f))
    }
    // Never blocks: when GDEX can't answer (e.g. 404, no such operation), the note says "not checked".
    setPostcodeNote(!r ? { tone: 'unchecked', text: `Postcode not checked${lastError.current ? ` (${lastError.current})` : ''}. Get pickup dates checks it.` }
      : r.checked === false ? { tone: 'unchecked', text: r.text || 'Postcode not checked. Get pickup dates checks it.' }
      : r.valid ? { tone: 'ok', text: `GDEX picks up at this postcode${r.city || r.state ? ` (${[r.city, r.state].filter(Boolean).join(', ')})` : ''}` }
      : { tone: 'bad', text: `GDEX: ${r.text || 'no pickup at this postcode'}` })
  }
  const loadDates = async () => {
    if (!form) return
    const r = await op('dates', { postcode: form.sender_postcode }, { quiet: true })
    setDatesError(r ? null : lastError.current ?? 'Could not get pickup dates')
    if (r?.dates) { setDates(r.dates); if (!r.dates.length) toast.error('GDEX gave no pickup dates for this postcode') }
  }
  const after = async (r: OpResult | null, reloadPage = false) => { if (r) { await load(); if (reloadPage) onChanged() } }

  const editable = !a || ['draft', 'failed'].includes(a.status)
  const needsProof = form?.payment_rule === 'rm5_30_paid'

  return (
    <section className="rounded-xl border bg-white p-3 space-y-3" data-testid="gdex-card">
      <h2 className="font-semibold flex items-center gap-2"><Truck className="h-4 w-4" /> GDEX return pickup</h2>
      <GdexBanner env={data.env} banner={data.banner} missing={data.missing} />
      {!data.enabled && <p className="text-sm text-gray-700" data-testid="gdex-disabled">GDEX pickups are turned off in settings (gdex_pickups_enabled).</p>}
      {data.suggested && !a && <p className="text-xs text-gray-500" data-testid="gdex-suggested">Suggested for this topic. Nothing is booked until you press Book pickup.</p>}

      {a && (
        <div className="space-y-1 text-sm" data-testid="gdex-active">
          <div className="flex flex-wrap items-center gap-2">
            <PickupChip status={a.status} label={a.status_label} />
            <span className="text-gray-600">{a.order_no} · {data.reasons[a.reason] ?? a.reason}</span>
          </div>
          {a.consignment_no && <p>CN <b data-testid="gdex-cn">{a.consignment_no}</b>{a.pickup_reference_no ? <span className="text-gray-500"> · pickup ref {a.pickup_reference_no}</span> : null}</p>}
          {a.pickup_date && <p>Pickup date: <b data-testid="gdex-pickup-date">{dayLabel(a.pickup_date)}</b></p>}
          {a.last_status_text && <p className="text-gray-600 break-words" data-testid="gdex-last-status">GDEX: {a.last_status_text}{a.last_checked_at ? ` (${fmtDayTime(a.last_checked_at)})` : ''}</p>}
          {a.booked_by && <p className="text-xs text-gray-500">Booked by {a.booked_by}{a.booked_at ? `, ${fmtDayTime(a.booked_at)}` : ''} · {a.env.toUpperCase()}</p>}
          {a.booking_unclear && (
            <div className="rounded-lg border border-orange-200 bg-orange-50 p-2 text-orange-900 space-y-2" data-testid="gdex-unclear">
              <p>The last booking attempt got no clear answer from GDEX. Look it up before trying again, so it is never booked twice.</p>
              <button data-testid="gdex-lookup" className={btnDark} disabled={!!busy} onClick={async () => after(await op('lookup', { id: a.id }))}>
                {busy === 'lookup' && <Loader2 className="h-4 w-4 animate-spin" />}Look up booking</button>
            </div>
          )}
          {a.consignment_no && a.status !== 'cancelled' && (
            <div className="flex flex-wrap gap-2 pt-1">
              {a.has_pdf
                ? <a data-testid="gdex-pdf-open" className={btnLight} href={`/api/gdex/${a.id}/pdf`} target="_blank" rel="noreferrer"><FileText className="h-4 w-4" /> Consignment note</a>
                : <button data-testid="gdex-pdf-fetch" className={btnLight} disabled={!!busy} onClick={async () => after(await op('pdf', { id: a.id }))}>{busy === 'pdf' && <Loader2 className="h-4 w-4 animate-spin" />}Get consignment note</button>}
              <button data-testid="gdex-reply" className={btnDark} disabled={!!busy} onClick={async () => {
                const r = await op('reply', { id: a.id })
                if (r?.reasons?.length) setBlocked(r.reasons)
                await after(r, true)
              }}>{busy === 'reply' && <Loader2 className="h-4 w-4 animate-spin" />}Make reply with consignment note</button>
              <button data-testid="gdex-refresh" className={btnLight} disabled={!!busy} onClick={async () => after(await op('refresh', { id: a.id }))}>
                {busy === 'refresh' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Refresh status</button>
              {a.status === 'booked' && <button data-testid="gdex-cancel" className={btnRed} disabled={!!busy} onClick={() => { setCancelReason(''); setDialog('cancel') }}>Cancel pickup</button>}
              {a.tracking_link && <a data-testid="gdex-tracking" className={btnLight} href={a.tracking_link} target="_blank" rel="noreferrer">GDEX tracking <ExternalLink className="h-3 w-3" /></a>}
            </div>
          )}
          {blocked && (
            <ul className="list-disc pl-5 text-xs text-orange-900" data-testid="gdex-reply-blocked">{blocked.map((r, i) => <li key={i}>{r}</li>)}</ul>
          )}
        </div>
      )}

      {editable && form && (
        <form className="space-y-2 text-sm" data-testid="gdex-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
          {a?.status === 'failed' && !a.booking_unclear && <p className="text-red-700 text-xs" data-testid="gdex-failed">GDEX did not book it: check the details and try again.</p>}
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2 sm:col-span-1">Order<input data-testid="gdex-f-order" className={input} value={form.order_no} onChange={(e) => set('order_no', e.target.value)} /></label>
            <label className="col-span-2 sm:col-span-1">Reason
              <select data-testid="gdex-f-reason" className={input} value={form.reason} onChange={(e) => set('reason', e.target.value)}>
                {Object.entries(data.reasons).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            <label className="col-span-2">Payment
              <select data-testid="gdex-f-payment" className={input} value={form.payment_rule} onChange={(e) => set('payment_rule', e.target.value)}>
                {Object.entries(data.payments).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            {!a && data.prefill?.payment_note && <p className="col-span-2 text-xs text-gray-600" data-testid="gdex-payment-note">{data.prefill.payment_note}</p>}
            <label className="col-span-2">Customer name<input data-testid="gdex-f-name" className={input} value={form.sender_name} onChange={(e) => set('sender_name', e.target.value)} /></label>
            <label>Mobile<input data-testid="gdex-f-mobile" className={input} inputMode="tel" value={form.sender_mobile} onChange={(e) => set('sender_mobile', e.target.value)} /></label>
            <label>Email<input data-testid="gdex-f-email" className={input} value={form.sender_email ?? ''} onChange={(e) => set('sender_email', e.target.value)} /></label>
            <label className="col-span-2">Address line 1<input data-testid="gdex-f-address1" className={input} value={form.sender_address1} onChange={(e) => set('sender_address1', e.target.value)} /></label>
            <label className="col-span-2">Address line 2<input data-testid="gdex-f-address2" className={input} value={form.sender_address2 ?? ''} onChange={(e) => set('sender_address2', e.target.value)} /></label>
            <label className="col-span-2">Address line 3<input data-testid="gdex-f-address3" className={input} value={form.sender_address3 ?? ''} onChange={(e) => set('sender_address3', e.target.value)} /></label>
            <label>Postcode<input data-testid="gdex-f-postcode" className={input} inputMode="numeric" maxLength={5} value={form.sender_postcode}
              onChange={(e) => { set('sender_postcode', e.target.value); setPostcodeNote(null); setDates(null); setDatesError(null) }} /></label>
            <div className="flex items-end"><button type="button" data-testid="gdex-check-postcode" className={cn(btnLight, 'w-full')} disabled={!!busy || !canUse || !/^\d{5}$/.test(form.sender_postcode)} onClick={() => void checkPostcode()}>
              {busy === 'postcode' && <Loader2 className="h-4 w-4 animate-spin" />}Check postcode</button></div>
            {postcodeNote && <p className={cn('col-span-2 text-xs break-words', postcodeNote.tone === 'ok' ? 'text-green-700' : postcodeNote.tone === 'bad' ? 'text-red-700' : 'text-amber-700')} data-testid="gdex-postcode-note" data-tone={postcodeNote.tone}>{postcodeNote.text}</p>}
            <label>City<input data-testid="gdex-f-city" className={input} value={form.sender_city} onChange={(e) => set('sender_city', e.target.value)} /></label>
            <label>State
              <select data-testid="gdex-f-state" className={input} value={form.sender_state} onChange={(e) => set('sender_state', e.target.value)}>
                <option value="">Choose…</option>
                {STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                {form.sender_state && !STATES.includes(form.sender_state) && <option value={form.sender_state}>{form.sender_state}</option>}
              </select></label>
            <label>Weight (kg)<input data-testid="gdex-f-weight" className={input} inputMode="decimal" value={String(form.weight_kg)} onChange={(e) => set('weight_kg', e.target.value)} /></label>
            <label>Pickup date
              {dates?.length
                ? <select data-testid="gdex-f-date" className={input} value={form.pickup_date} onChange={(e) => set('pickup_date', e.target.value)}>
                    <option value="">Choose…</option>
                    {dates.map((d) => <option key={d} value={d}>{dayLabel(d)}</option>)}
                  </select>
                : <button type="button" data-testid="gdex-load-dates" className={cn(btnLight, 'w-full')} disabled={!!busy || !canUse || !/^\d{5}$/.test(form.sender_postcode)} onClick={() => void loadDates()}>
                    {busy === 'dates' && <Loader2 className="h-4 w-4 animate-spin" />}{form.pickup_date ? dayLabel(form.pickup_date) : 'Get pickup dates'}</button>}
            </label>
            {datesError && <p className="col-span-2 text-xs text-red-700 break-words" data-testid="gdex-dates-error">GDEX: {datesError}</p>}
          </div>
          {!a && data.prefill && <p className="text-xs text-gray-500" data-testid="gdex-prefill-source">{data.prefill.source === 'shopify' ? 'Filled from the Shopify order: check it with the customer.' : data.prefill.source === 'tracker' ? 'Name and phone from the order; type the address.' : 'No linked order: type the details.'}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" data-testid="gdex-save" className={btnLight} disabled={!!busy || !data.enabled}>{busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}{a ? 'Save changes' : 'Save details'}</button>
            {a && <button type="button" data-testid="gdex-book" className={btnDark} disabled={!!busy || !canUse || !!a.book_blocker} onClick={() => setDialog('book')}>Book pickup</button>}
          </div>
          {a && needsProof && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2" data-testid="gdex-proof">
              <input type="checkbox" data-testid="gdex-proof-tick" className="mt-1 h-4 w-4" disabled={!!busy || a.payment_rule !== 'rm5_30_paid'}
                checked={proofTick ?? !!a.payment_proof_seen_by}
                onChange={async (e) => {
                  const seen = e.target.checked
                  setProofTick(seen)
                  try { after(await op('proof', { id: a.id, seen })) } finally { setProofTick(null) }
                }} />
              <span>Payment proof seen (RM5.30 bank transfer)
                {a.payment_proof_seen_by && <span className="block text-xs text-gray-600" data-testid="gdex-proof-by">by {a.payment_proof_seen_by}{a.payment_proof_seen_at ? `, ${fmtDayTime(a.payment_proof_seen_at)}` : ''}</span>}
                {a.payment_rule !== 'rm5_30_paid' && <span className="block text-xs text-gray-600">Save the payment rule first.</span>}
              </span>
            </label>
          )}
          {a?.book_blocker && <p className="text-xs text-gray-600" data-testid="gdex-book-blocker">{a.book_blocker}</p>}
        </form>
      )}

      {data.pickups.filter((p) => p.id !== a?.id).length > 0 && (
        <details className="text-xs text-gray-600" data-testid="gdex-older">
          <summary className="cursor-pointer min-h-10 py-2.5">Earlier pickups ({data.pickups.filter((p) => p.id !== a?.id).length})</summary>
          <ul className="mt-1 space-y-1">{data.pickups.filter((p) => p.id !== a?.id).map((p) => (
            <li key={p.id}>{p.status_label} · {p.order_no}{p.consignment_no ? ` · CN ${p.consignment_no}` : ''}{p.cancel_reason ? ` · ${p.cancel_reason}` : ''}</li>
          ))}</ul>
        </details>
      )}

      {dialog === 'book' && a && (
        <Modal label="Book GDEX pickup" className="max-w-md p-4 space-y-3" onBackdrop={() => setDialog(null)}>
          <h3 className="font-semibold">Book this GDEX pickup?</h3>
          <GdexBanner env={data.env} banner={data.banner} />
          <dl className="text-sm grid grid-cols-[6rem_1fr] gap-x-2 gap-y-1" data-testid="gdex-confirm">
            <dt className="text-gray-500">Name</dt><dd data-testid="gdex-confirm-name">{a.sender_name}</dd>
            <dt className="text-gray-500">Phone</dt><dd data-testid="gdex-confirm-phone">{a.sender_mobile}</dd>
            <dt className="text-gray-500">Address</dt><dd className="break-words" data-testid="gdex-confirm-address">{[a.sender_address1, a.sender_address2, a.sender_address3, `${a.sender_postcode} ${a.sender_city}`, a.sender_state].filter(Boolean).join(', ')}</dd>
            <dt className="text-gray-500">Pickup</dt><dd data-testid="gdex-confirm-date">{dayLabel(a.pickup_date)}</dd>
            <dt className="text-gray-500">GDEX</dt><dd data-testid="gdex-confirm-env">{data.env === 'live' ? 'LIVE — real pickup, GDEX charges apply' : 'TEST — sandbox'}</dd>
          </dl>
          <div className="flex flex-wrap gap-2 justify-end">
            <button data-testid="gdex-confirm-cancel" className={btnLight} onClick={() => setDialog(null)}>Back</button>
            <button data-testid="gdex-confirm-book" className={btnDark} disabled={!!busy} onClick={async () => {
              const r = await op('book', { id: a.id, env: data.env })
              setDialog(null)
              await load()
              if (r) onChanged()
            }}>{busy === 'book' && <Loader2 className="h-4 w-4 animate-spin" />}Book pickup ({(data.env ?? '').toUpperCase()})</button>
          </div>
        </Modal>
      )}

      {dialog === 'cancel' && a && (
        <Modal label="Cancel GDEX pickup" className="max-w-md p-4 space-y-3" onBackdrop={() => setDialog(null)}>
          <h3 className="font-semibold">Cancel GDEX pickup {a.consignment_no}?</h3>
          <label className="block text-sm">Why? (required)
            <textarea data-testid="gdex-cancel-reason" className={cn(input, 'mt-1 min-h-20')} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2 justify-end">
            <button data-testid="gdex-cancel-back" className={btnLight} onClick={() => setDialog(null)}>Back</button>
            <button data-testid="gdex-cancel-ok" className={btnRed} disabled={!!busy || cancelReason.trim().length < 3} onClick={async () => {
              const r = await op('cancel', { id: a.id, reason: cancelReason })
              setDialog(null)
              await after(r)
            }}>{busy === 'cancel' && <Loader2 className="h-4 w-4 animate-spin" />}Cancel pickup</button>
          </div>
        </Modal>
      )}
    </section>
  )
}
