'use client'

// Go-live opening count on the till: the first day on the XCMS till. The PT counts every SKU on
// the CM list into DISPLAY and BACK. 1 Count (grouped by length, search, "not counted yet"),
// 2 Review (their own totals, SKUs still empty), 3 PIN, 4 "The till is live" → Start shift.
//
// BLIND: the screen never shows XCMS's quantity, an expected figure, a difference, cost or value:
// the server never sends them (GET /api/cm/opening). Boxes start EMPTY, not 0; a SKU is done only
// when both boxes are filled, so 0 is typed on purpose.
// Saved as it goes to the server draft, so any PT signed in can carry on after a refresh.
// ONLINE ONLY: nothing is queued on the phone. Without a connection the screen says up to when
// the count is saved, and keeps what was typed on screen until it can save again.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { RotateCw, Search, CheckCircle2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { cmCall } from '@/lib/cm/client-api'
import {
  OPENING_GROUPS, isLineCounted, openingReview, parseCountInput, type OpeningPtLine, type OpeningPtView,
} from '@/lib/cm/opening'
import { Banner, Centered, FullScreen, PinKeypad, timeLabel } from './ui'

type Step = 'count' | 'review' | 'pin' | 'live' | 'done-before'
type Box = 'display' | 'back'
interface Typed { display: string; back: string }
interface ConfirmOk { ok: true; test: boolean; skus: number; confirmed_at: string; by_name: string }
interface AlreadyDone { error: string; already_done: true; confirmed: { at: string; by_name: string } | null }

const SAVE_DELAY_MS = 700

function textOf(v: number | null): string { return v === null ? '' : String(v) }

export function Opening({ staffId, staffName, test, online, onBack, onStartShift, onConfirmed }: {
  staffId: string
  staffName: string
  test: boolean
  online: boolean
  onBack: () => void
  /** After "The till is live": the normal first shift (opening float). */
  onStartShift: () => void
  /** Refresh the till state once the count is confirmed. */
  onConfirmed: () => Promise<unknown> | void
}) {
  const [view, setView] = useState<OpeningPtView | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [typed, setTyped] = useState<Record<string, Typed>>({})
  // Lines typed but not yet saved on the server (product ids).
  const [dirty, setDirty] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [onlyEmpty, setOnlyEmpty] = useState(false)
  const [step, setStep] = useState<Step>('count')
  const [done, setDone] = useState<{ at: string; by_name: string; test: boolean } | null>(null)
  const savingRef = useRef(false)
  // The latest typed values, for a save that finishes after more typing.
  const typedRef = useRef(typed)
  typedRef.current = typed

  const applyView = useCallback((v: OpeningPtView, keepDirty: Set<string>) => {
    setView(v)
    setSavedAt(v.saved_at)
    setTyped((prev) => {
      const next: Record<string, Typed> = {}
      for (const l of v.lines) {
        // Keep what this phone has not saved yet; take the server for everything else.
        next[l.product_id] = keepDirty.has(l.product_id) && prev[l.product_id]
          ? prev[l.product_id]
          : { display: textOf(l.typed_display), back: textOf(l.typed_back) }
      }
      return next
    })
    if (v.confirmed) {
      setDone({ ...v.confirmed, test: v.mode === 'test' })
      setStep('done-before')
    }
  }, [])

  const load = useCallback(async (keepDirty: Set<string>) => {
    const r = await cmCall<OpeningPtView>('/api/cm/opening')
    if (!r.ok) { setLoadError(r.error); return false }
    setLoadError(null)
    applyView(r.data, keepDirty)
    return true
  }, [applyView])

  useEffect(() => { void load(new Set()) }, [load])

  // Save the dirty lines (debounced). Online only: a failure keeps them dirty, nothing is queued.
  const save = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) return false
    const ids = [...dirty]
    if (ids.length === 0) return true
    const lines = ids.map((id) => ({
      product_id: id,
      display: parseCountInput(typed[id]?.display ?? '') ?? null,
      back: parseCountInput(typed[id]?.back ?? '') ?? null,
    }))
    savingRef.current = true
    setSaving(true)
    const r = await cmCall<{ ok: true; saved_at: string }>('/api/cm/opening', { method: 'PUT', body: { staff_id: staffId, lines } })
    savingRef.current = false
    setSaving(false)
    if (!r.ok) {
      if (r.status === 409 && r.error.startsWith('Already done')) {
        await load(new Set())
        return false
      }
      setSaveError(r.network ? 'offline' : r.error)
      return false
    }
    setSaveError(null)
    setSavedAt(r.data.saved_at)
    // Only clear what was sent and has not changed since.
    setDirty((d) => {
      const n = new Set(d)
      for (const l of lines) {
        const now = typedRef.current[l.product_id]
        if (now && (parseCountInput(now.display) ?? null) === l.display && (parseCountInput(now.back) ?? null) === l.back) n.delete(l.product_id)
      }
      return n
    })
    // Stamp the line with this PT locally (the server did the same).
    setView((v) => v && {
      ...v,
      lines: v.lines.map((l) => (ids.includes(l.product_id)
        ? { ...l, typed_display: parseCountInput(typed[l.product_id]?.display ?? '') ?? null, typed_back: parseCountInput(typed[l.product_id]?.back ?? '') ?? null, counted_by_name: staffName, counted_at: r.data.saved_at }
        : l)),
    })
    return true
  }, [dirty, typed, staffId, staffName, load])

  useEffect(() => {
    if (dirty.size === 0 || !online) return
    const t = setTimeout(() => { void save() }, SAVE_DELAY_MS)
    return () => clearTimeout(t)
  }, [dirty, online, save])

  // Back online with unsaved lines: try again.
  useEffect(() => { if (online && saveError === 'offline' && dirty.size > 0) void save() }, [online, saveError, dirty, save])

  function setBox(id: string, box: Box, text: string) {
    const digits = text.replace(/\D/g, '').slice(0, 6)
    setTyped((t) => ({ ...t, [id]: { ...(t[id] ?? { display: '', back: '' }), [box]: digits } }))
    setDirty((d) => new Set(d).add(id))
  }

  // The lines as typed on this phone (for progress, filter and review).
  const lines = useMemo<OpeningPtLine[]>(() => (view?.lines ?? []).map((l) => ({
    ...l,
    typed_display: parseCountInput(typed[l.product_id]?.display ?? '') ?? null,
    typed_back: parseCountInput(typed[l.product_id]?.back ?? '') ?? null,
  })), [view, typed])
  const counted = lines.filter((l) => isLineCounted({ display: l.typed_display, back: l.typed_back })).length
  const total = lines.length

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return lines.filter((l) => {
      if (onlyEmpty && isLineCounted({ display: l.typed_display, back: l.typed_back })) return false
      if (!q) return true
      return l.sku.toLowerCase().includes(q) || l.name.toLowerCase().includes(q)
    })
  }, [lines, query, onlyEmpty])

  const offline = !online || saveError === 'offline'
  const unsaved = dirty.size > 0

  async function refresh() {
    if (unsaved) {
      const ok = await save()
      if (!ok) { toast.error('Not saved yet. Connect to the internet first.'); return }
    }
    if (await load(new Set())) toast.success('Count refreshed')
  }

  async function toReview() {
    if (unsaved && !(await save())) { toast.error('Your last numbers are not saved yet. Connect to the internet first.'); return }
    setStep('review')
    window.scrollTo(0, 0)
  }

  async function confirm(pin: string): Promise<string | null> {
    if (!online) return 'No connection. The confirm needs the internet.'
    const r = await cmCall<ConfirmOk>('/api/cm/opening', { method: 'POST', body: { staff_id: staffId, pin } })
    if (r.ok) {
      setDone({ at: r.data.confirmed_at, by_name: r.data.by_name, test: r.data.test })
      setStep('live')
      await onConfirmed()
      return null
    }
    if (r.status === 409) {
      // Already done (by another PT, or a second tap): show who and when.
      const body = await cmCall<OpeningPtView>('/api/cm/opening')
      if (body.ok && body.data.confirmed) {
        setDone({ ...body.data.confirmed, test: body.data.mode === 'test' })
        setStep('done-before')
        await onConfirmed()
        return null
      }
      return r.error
    }
    if (r.status === 400 && /both boxes/.test(r.error)) {
      await load(new Set())
      setStep('review')
      toast.error(r.error)
      return null
    }
    return r.error
  }

  // ── Screens ──────────────────────────────────────────────────────────────────
  if (step === 'pin') {
    return (
      <PinKeypad name={staffName} subtitle={test ? 'PIN to confirm the PRACTICE count' : 'Enter your PIN to confirm the opening count'}
        onBack={() => setStep('review')} onComplete={confirm} />
    )
  }

  if ((step === 'live' || step === 'done-before') && done) {
    const practice = done.test
    return (
      <Centered>
        <CheckCircle2 className="w-14 h-14 text-emerald-600 mx-auto" />
        {step === 'live' ? (
          <>
            <p data-testid="opening-live" className="text-2xl font-bold text-gray-900 mt-3">{practice ? 'Practice count confirmed' : 'The till is live'}</p>
            <p className="text-sm text-gray-500 mt-1">
              {practice ? 'Test mode: nothing real changed. Reset test data to practise again.' : `Opening count confirmed by ${done.by_name} at ${timeLabel(done.at)}.`}
            </p>
          </>
        ) : (
          <>
            <p data-testid="opening-done-before" className="text-xl font-bold text-gray-900 mt-3">Already done by {done.by_name} at {timeLabel(done.at)}</p>
            <p className="text-sm text-gray-500 mt-1">{practice ? 'The practice count is already confirmed.' : 'The opening count is confirmed. The till is live.'}</p>
          </>
        )}
        <button data-testid="opening-start-shift" onClick={onStartShift} className="mt-6 h-14 w-full max-w-xs rounded-xl bg-[#008060] text-white text-lg font-semibold">
          Start shift
        </button>
        <button onClick={onBack} className="mt-2 h-11 w-full max-w-xs text-sm text-gray-500">Back to home</button>
      </Centered>
    )
  }

  const title = test ? 'Practice: opening count' : 'Opening count'

  if (!view) {
    return (
      <FullScreen title={title} onBack={onBack}>
        <div className="p-4 space-y-3">
          {loadError ? (
            <>
              <Banner tone="bad">{loadError}</Banner>
              <button onClick={() => void load(new Set())} className="w-full h-12 rounded-xl bg-gray-900 text-white font-semibold">Try again</button>
            </>
          ) : <p className="text-sm text-gray-400">Loading the list…</p>}
        </div>
      </FullScreen>
    )
  }

  if (step === 'review') {
    const review = openingReview(lines)
    const ready = review.missing.length === 0
    return (
      <FullScreen title="Check the count" onBack={() => setStep('count')}>
        <div className="p-3 space-y-3 pb-32">
          {test && <Banner tone="info">Practice only: confirming changes no real stock.</Banner>}
          <section className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <p className="px-3 pt-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Your count, by group</p>
            <table className="w-full text-sm mt-1" data-testid="opening-review-groups">
              <thead><tr className="text-left text-xs text-gray-500"><th className="px-3 py-2">Group</th><th className="px-2 py-2 text-right">SKUs</th><th className="px-2 py-2 text-right">Display</th><th className="px-3 py-2 text-right">Back</th></tr></thead>
              <tbody>
                {review.groups.map((g) => (
                  <tr key={g.group} className="border-t border-gray-100">
                    <td className="px-3 py-2 font-medium text-gray-900">{g.group}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{g.counted}/{g.skus}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{g.display}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{g.back}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {ready ? (
            <Banner tone="ok">All {total} SKUs are counted. Check the numbers, then confirm.</Banner>
          ) : (
            <section className="bg-white rounded-xl border border-amber-300 p-3" data-testid="opening-missing">
              <p className="text-sm font-semibold text-amber-900">{review.missing.length} SKU{review.missing.length === 1 ? '' : 's'} still empty</p>
              <p className="text-xs text-gray-500 mt-0.5">Fill both boxes for each one. If there are none, type 0.</p>
              <ul className="mt-2 divide-y divide-gray-100">
                {review.missing.slice(0, 200).map((l) => (
                  <li key={l.product_id}>
                    <button className="w-full min-h-[44px] py-2 text-left flex items-center justify-between gap-2"
                      onClick={() => { setQuery(l.sku); setOnlyEmpty(false); setStep('count') }}>
                      <span className="min-w-0"><span className="font-semibold text-gray-900">{l.sku}</span> <span className="text-sm text-gray-500">{l.detail}</span></span>
                      <span className="text-xs font-semibold text-[#008060] shrink-0">Count</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="fixed inset-x-0 bottom-0 z-50 bg-white border-t border-gray-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
          <button data-testid="opening-confirm" disabled={!ready || !online} onClick={() => setStep('pin')}
            className="w-full h-14 rounded-xl bg-[#008060] text-white text-lg font-semibold disabled:opacity-40">
            {test ? 'Confirm practice count' : 'Confirm opening count'}
          </button>
          {!online && <p className="text-center text-xs text-red-600">No connection. The confirm needs the internet.</p>}
        </div>
      </FullScreen>
    )
  }

  // step === 'count'
  const groups = OPENING_GROUPS.map((g) => [g, shown.filter((l) => l.group === g)] as const).filter(([, ls]) => ls.length > 0)
  return (
    <FullScreen title={title} onBack={onBack}
      right={<button data-testid="opening-refresh" onClick={() => void refresh()} aria-label="Refresh" className="w-10 h-10 flex items-center justify-center text-gray-500"><RotateCw className="w-5 h-5" /></button>}>
      <div className="sticky top-14 z-[5] bg-gray-100 px-3 pt-3 pb-2 space-y-2">
        <div>
          <p className="text-sm font-bold text-gray-900">{test ? 'Practice: opening count (test mode)' : 'Opening count (first day on the XCMS till)'}</p>
          <p className="text-xs text-gray-500">Count every SKU on display and in the back. Type 0 if there are none.</p>
        </div>
        <div>
          <div className="flex items-center justify-between text-sm">
            <span data-testid="opening-progress" className="font-semibold text-gray-900">{counted} of {total} counted</span>
            <span data-testid="opening-save-state" className={cn('text-xs', offline ? 'text-red-600' : 'text-gray-500')}>
              {saving ? 'Saving…' : unsaved && !offline ? 'Not saved yet' : savedAt ? `Saved ${timeLabel(savedAt)}` : 'Nothing saved yet'}
            </span>
          </div>
          <div className="h-2 rounded-full bg-gray-200 mt-1 overflow-hidden">
            <div className="h-full bg-[#008060]" style={{ width: `${total ? Math.round((counted / total) * 100) : 0}%` }} />
          </div>
        </div>
        {offline && (
          <Banner tone="bad">
            <span data-testid="opening-offline">No connection — your count is saved up to {savedAt ? timeLabel(savedAt) : 'the start'}.</span>
            {unsaved && ' Numbers typed since then are only on this screen: keep it open until you are back online.'}
          </Banner>
        )}
        {saveError && saveError !== 'offline' && <Banner tone="bad">{saveError}</Banner>}
        <div className="flex gap-2">
          <label className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input data-testid="opening-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search SKU or name"
              className="w-full h-11 pl-9 pr-3 rounded-xl border border-gray-300 bg-white text-base" />
          </label>
          <button data-testid="opening-filter-empty" onClick={() => setOnlyEmpty((v) => !v)} aria-pressed={onlyEmpty}
            className={cn('h-11 px-3 rounded-xl border text-sm font-semibold shrink-0', onlyEmpty ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300')}>
            Not counted yet
          </button>
        </div>
      </div>

      <div className="px-3 pb-32 space-y-3">
        {groups.length === 0 && (
          <p className="text-sm text-gray-500 text-center py-8">{onlyEmpty && !query ? 'Every SKU is counted.' : 'No SKU matches.'}</p>
        )}
        {groups.map(([g, ls]) => {
          const all = lines.filter((l) => l.group === g)
          const c = all.filter((l) => isLineCounted({ display: l.typed_display, back: l.typed_back })).length
          return (
            <section key={g} className="bg-white rounded-xl border border-gray-200 overflow-hidden" data-testid={`opening-group-${g}`}>
              <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                <p className="text-sm font-bold text-gray-900">{g}</p>
                <p className="text-xs text-gray-500 tabular-nums">{c}/{all.length}</p>
              </div>
              <ul className="divide-y divide-gray-100">
                {ls.map((l) => {
                  const t = typed[l.product_id] ?? { display: '', back: '' }
                  const ok = isLineCounted({ display: l.typed_display, back: l.typed_back })
                  return (
                    <li key={l.product_id} className="px-3 py-2.5" data-testid={`opening-line-${l.sku}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-gray-900">{l.sku}{ok && <span className="ml-1.5 text-emerald-600" aria-label="counted">✓</span>}</p>
                          <p className="text-sm text-gray-700 truncate">{l.detail}</p>
                          {l.counted_by_name && l.counted_at && !dirty.has(l.product_id) && (
                            <p className="text-[11px] text-gray-400">{l.counted_by_name} · {timeLabel(l.counted_at)}</p>
                          )}
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <CountBox label="Display" sku={l.sku} testid={`opening-display-${l.sku}`} value={t.display} onChange={(v) => setBox(l.product_id, 'display', v)} />
                          <CountBox label="Back" sku={l.sku} testid={`opening-back-${l.sku}`} value={t.back} onChange={(v) => setBox(l.product_id, 'back', v)} />
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-50 bg-white border-t border-gray-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button data-testid="opening-review" onClick={() => void toReview()} className="w-full h-14 rounded-xl bg-gray-900 text-white text-lg font-semibold">
          Review count ({counted}/{total})
        </button>
      </div>
    </FullScreen>
  )
}

function CountBox({ label, sku, value, onChange, testid }: { label: string; sku: string; value: string; onChange: (v: string) => void; testid: string }) {
  return (
    <label className="flex flex-col items-center">
      <span className="text-[11px] font-semibold text-gray-500 uppercase">{label}</span>
      <input data-testid={testid} aria-label={`${label} ${sku}`} value={value} onChange={(e) => onChange(e.target.value)}
        inputMode="numeric" pattern="[0-9]*" autoComplete="off" enterKeyHint="next"
        className={cn('w-[72px] h-12 rounded-xl border-2 text-center text-lg font-semibold tabular-nums',
          value === '' ? 'border-gray-300 bg-white' : 'border-emerald-500 bg-emerald-50')} />
    </label>
  )
}
