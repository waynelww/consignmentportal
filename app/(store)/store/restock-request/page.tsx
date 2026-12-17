'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle, AlertTriangle, Loader2, Package, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import type { StoreInventory } from '@/types'
import { cn } from '@/lib/utils'
import { useStore } from '@/components/store/StoreContext'
import type { RestockOfficeView } from '@/lib/catalogue/restock-check'
import { OFFICE_OUT_LABEL, SHOPIFY_ERROR_MESSAGE } from '@/lib/catalogue/config'

interface RequestItem {
  inventoryItem: StoreInventory
  included: boolean
  requestQty: number
  low: boolean // at or below the low-stock level (lib/restock/low-stock.ts)
  threshold: number // low when on hand is at or below this
  added?: boolean // swapped in from a suggestion; the store may not have carried it before
}

// Office (HQ) check: read live once per page open (and on Retry). No quantities.
type OfficeState = { status: 'loading' } | { status: 'error' } | { status: 'ok'; view: RestockOfficeView }

type PageStep = 'review' | 'success'

import { describeCode, embedded } from '@/lib/restock/low-stock'
import { loadLowStockSettings } from '@/lib/restock/low-stock-settings'
export default function RestockRequestPage() {
  const { storeId } = useStore()
  const [items, setItems] = useState<RequestItem[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [notes, setNotes] = useState('')
  const [step, setStep] = useState<PageStep>('review')
  // Products Office (HQ) has 0 of. IDs only: stores never see HQ quantities.
  const [hqOut, setHqOut] = useState<Set<string>>(new Set())
  const [similar, setSimilar] = useState<Record<string, string[]>>({})
  const [office, setOffice] = useState<OfficeState>({ status: 'loading' })
  const officeReq = useRef(0)

  // Fresh, read-only Office (HQ) read (same as the Colour Catalogue). On failure:
  // the catalogue's error + Retry, and nothing can be requested until it works.
  const loadOffice = useCallback(async () => {
    const id = ++officeReq.current
    setOffice({ status: 'loading' })
    try {
      const res = await fetch('/api/restock/office-availability', { cache: 'no-store' })
      const json = await res.json().catch(() => null)
      if (id !== officeReq.current) return
      if (!res.ok || !json || typeof json.available !== 'object') { setOffice({ status: 'error' }); return }
      const view = json as RestockOfficeView
      setOffice({ status: 'ok', view })
      // Out-of-stock colours can never stay selected.
      setItems((prev) => prev.map((i) => (view.available[i.inventoryItem.product_id] === false ? { ...i, included: false } : i)))
    } catch {
      if (id === officeReq.current) setOffice({ status: 'error' })
    }
  }, [])

  useEffect(() => { loadOffice() }, [loadOffice])

  const officeRef = useRef<OfficeState>(office)
  officeRef.current = office
  const isOutNow = (productId: string) => {
    const o = officeRef.current
    return o.status === 'ok' && o.view.available[productId] === false
  }

  const officeView = office.status === 'ok' ? office.view : null
  const isOut = (productId: string) => officeView?.available[productId] === false

  useEffect(() => {
    if (!storeId) return
    async function load() {
      const supabase = createClient()

      // storeId from context — no auth waterfall needed
      const { data: invData } = await supabase
        .from('store_inventory')
        .select('*, product:products(id, sku, name, image_url), store:stores(pairs_per_code, on_stock_plan)')
        .eq('store_id', storeId!)
        .order('quantity_on_hand', { ascending: true })

      const inv = (invData as StoreInventory[]) ?? []

      const lowSettings = await loadLowStockSettings(supabase)

      const hqRes = await fetch('/api/restock/hq-status')
        .then((r) => (r.ok ? r.json() : { unavailable_product_ids: [] }))
        .catch(() => ({ unavailable_product_ids: [] }))
      setHqOut(new Set<string>(hqRes.unavailable_product_ids ?? []))
      setSimilar(hqRes.similar ?? {})
      const requestItems: RequestItem[] = inv.map((item) => {
        const store = embedded(item.store as never)
        const low = store ? describeCode(item, store, lowSettings.pct) : null
        const belowThreshold = low !== null && low.status !== 'in_stock'
        // Default: target is 24 pairs, minimum request
        const defaultQty = Math.max(0, 24 - item.quantity_on_hand)
        return {
          inventoryItem: item,
          included: belowThreshold && !isOutNow(item.product_id),
          requestQty: defaultQty > 0 ? defaultQty : 12,
          low: belowThreshold,
          threshold: low ? Math.floor(low.threshold) : 0,
        }
      })

      setItems(requestItems)
      setLoading(false)
    }
    load()
  }, [storeId]) // eslint-disable-line react-hooks/exhaustive-deps

  const includedItems = items.filter((i) => i.included && !isOut(i.inventoryItem.product_id))
  const totalRequested = includedItems.reduce((s, i) => s + i.requestQty, 0)
  const belowMinimum = includedItems.length > 0 && totalRequested < 12

  function toggleItem(productId: string) {
    if (isOut(productId)) return
    setItems((prev) =>
      prev.map((i) =>
        i.inventoryItem.product_id === productId
          ? { ...i, included: !i.included }
          : i,
      ),
    )
  }

  function updateQty(productId: string, qty: number) {
    if (isOut(productId)) return
    setItems((prev) =>
      prev.map((i) =>
        i.inventoryItem.product_id === productId
          ? { ...i, requestQty: Math.max(1, qty) }
          : i,
      ),
    )
  }

  // Tap a suggestion: request that colour instead, with the same quantity.
  function swapTo(fromId: string, toId: string) {
    const view = officeView
    const colour = view?.colours[toId]
    if (!view || !colour || isOut(toId)) return
    setItems((prev) => {
      const from = prev.find((i) => i.inventoryItem.product_id === fromId)
      if (!from) return prev
      const qty = Math.max(1, from.requestQty)
      const cleared = prev.map((i) => (i.inventoryItem.product_id === fromId ? { ...i, included: false } : i))
      const existing = cleared.find((i) => i.inventoryItem.product_id === toId)
      if (existing) {
        return cleared.map((i) =>
          i.inventoryItem.product_id === toId
            ? { ...i, included: true, requestQty: i.included ? i.requestQty + qty : qty }
            : i,
        )
      }
      const added: RequestItem = {
        inventoryItem: {
          id: `added-${toId}`,
          store_id: storeId ?? '',
          product_id: toId,
          quantity_on_hand: 0,
          restock_threshold: 0,
          stocked_level: null,
          stocked_level_source: null,
          plan_level: null,
          last_restocked_at: null,
          created_at: '',
          updated_at: '',
          product: { id: toId, sku: colour.sku, name: colour.product_name } as StoreInventory['product'],
        },
        included: true,
        requestQty: qty,
        low: false,
        threshold: 0,
        added: true,
      }
      const at = cleared.findIndex((i) => i.inventoryItem.product_id === fromId)
      return [...cleared.slice(0, at + 1), added, ...cleared.slice(at + 1)]
    })
    const fromSku = items.find((i) => i.inventoryItem.product_id === fromId)?.inventoryItem.product?.sku ?? ''
    toast.success(`${colour.sku} added instead of ${fromSku}`)
  }

  async function handleSubmit() {
    if (!storeId) return

    if (includedItems.length === 0) {
      toast.error('Select at least one product to request.')
      return
    }

    if (belowMinimum) {
      toast.error('Minimum restock is 12 pairs. Please increase quantities.')
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch('/api/restock/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_id: storeId,
          items: includedItems.map((i) => ({
            product_id: i.inventoryItem.product_id,
            quantity_requested: i.requestQty,
          })),
          notes: notes.trim() || undefined,
        }),
      })

      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        // Office (HQ) said no for some colours: grey them out here too.
        const blocked: string[] = Array.isArray(body?.blocked_product_ids) ? body.blocked_product_ids : []
        if (blocked.length > 0) {
          setOffice((o) => (o.status === 'ok'
            ? { status: 'ok', view: { ...o.view, available: { ...o.view.available, ...Object.fromEntries(blocked.map((id) => [id, false])) } } }
            : o))
          setItems((prev) => prev.map((i) => (blocked.includes(i.inventoryItem.product_id) ? { ...i, included: false } : i)))
        }
        throw new Error(body?.error ?? 'Failed to submit request')
      }

      setStep('success')
    } catch (err: any) {
      toast.error(err?.message ?? 'Failed to submit restock request. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  if (step === 'success') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] px-6 text-center">
        <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mb-4">
          <CheckCircle size={40} className="text-[#22C55E]" />
        </div>
        <h2 className="text-2xl font-bold text-[#0A0A0A]">Request Submitted!</h2>
        <p className="text-gray-500 mt-2 max-w-xs">
          Wayne's team will review and process your restock request soon.
        </p>
        <p className="text-sm text-gray-400 mt-2">{totalRequested} pairs requested</p>
      </div>
    )
  }

  return (
    <div className="px-4 py-5 max-w-lg mx-auto space-y-5">
      <h1 className="text-xl font-bold text-[#0A0A0A]">Request Restock</h1>
      <p className="text-sm text-gray-500">
        Items below threshold are pre-selected. Adjust quantities as needed.
      </p>

      {loading || office.status === 'loading' ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white rounded-xl shadow-sm p-4 animate-pulse">
              <div className="h-4 bg-gray-200 rounded w-2/5 mb-2" />
              <div className="h-3 bg-gray-200 rounded w-1/3" />
            </div>
          ))}
        </div>
      ) : office.status === 'error' ? (
        <div className="bg-white rounded-xl shadow-sm py-10 px-4 text-center" role="alert" data-testid="office-error">
          <p className="text-sm font-medium text-red-700">{SHOPIFY_ERROR_MESSAGE}</p>
          <button
            type="button"
            onClick={loadOffice}
            className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold bg-[#0A0A0A] text-[#FFD700] px-4 py-2 rounded-lg"
          >
            <RefreshCw size={16} /> Retry
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <Package size={40} className="text-gray-300 mb-3" />
          <p className="text-gray-400">No inventory items found.</p>
        </div>
      ) : (
        <>
          {/* Below minimum warning */}
          {belowMinimum && includedItems.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
              <AlertTriangle size={16} className="text-amber-500 mt-0.5 shrink-0" />
              <p className="text-sm text-amber-800">
                Minimum restock is 12 pairs. Current total: {totalRequested} pairs.
              </p>
            </div>
          )}

          {/* Items list */}
          <div className="space-y-3">
            {items.map((item) => {
              const inv = item.inventoryItem
              const belowThresh = item.low
              const out = isOut(inv.product_id)
              // Not on the catalogue (no Office read for it): the old sync-based note, as before.
              const offCatalogue = officeView?.available[inv.product_id] === undefined
              const sug = out ? officeView?.suggestions[inv.product_id] : undefined
              return (
                <div
                  key={inv.product_id}
                  data-testid="restock-item"
                  data-sku={inv.product?.sku ?? ''}
                  data-out={out ? 'true' : 'false'}
                  className={cn(
                    'rounded-xl shadow-sm p-4 border-2 transition-all',
                    out ? 'bg-gray-100' : 'bg-white',
                    item.included && !out ? 'border-[#FFD700]' : 'border-transparent',
                  )}
                >
                  <div className={cn('flex items-start gap-3', out && 'opacity-60')}>
                    {/* Checkbox */}
                    <button
                      type="button"
                      onClick={() => toggleItem(inv.product_id)}
                      disabled={out}
                      aria-label={out ? `${inv.product?.sku ?? ''} ${OFFICE_OUT_LABEL}` : `Select ${inv.product?.sku ?? ''}`}
                      data-testid="item-toggle"
                      className={cn(
                        'w-5 h-5 mt-0.5 rounded border-2 flex items-center justify-center shrink-0 transition-all',
                        out
                          ? 'bg-gray-200 border-gray-300 cursor-not-allowed'
                          : item.included
                            ? 'bg-[#FFD700] border-[#FFD700]'
                            : 'bg-white border-gray-300',
                      )}
                    >
                      {item.included && (
                        <svg className="w-3 h-3 text-[#0A0A0A]" fill="none" viewBox="0 0 12 12">
                          <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </button>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-bold text-[#0A0A0A]">{inv.product?.name}</p>
                        {out && (
                          <span className="text-[10px] font-bold bg-gray-200 text-red-700 px-1.5 py-0.5 rounded-full" data-testid="office-out">
                            {OFFICE_OUT_LABEL}
                          </span>
                        )}
                        {item.added && (
                          <span className="text-[10px] font-bold bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">
                            New colour for your store
                          </span>
                        )}
                        {offCatalogue && hqOut.has(inv.product_id) && (
                          <span className="text-[10px] font-bold bg-gray-200 text-red-700 px-1.5 py-0.5 rounded-full">
                            Currently unavailable
                          </span>
                        )}
                        {offCatalogue && hqOut.has(inv.product_id) && (similar[inv.product_id]?.length ?? 0) > 0 && (
                          <span className="text-[11px] text-gray-500">Similar: {similar[inv.product_id].join(' · ')}</span>
                        )}
                        {belowThresh && (
                          <span className="text-[10px] font-bold bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">
                            Low Stock
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {item.added ? (
                          <>{inv.product?.sku} · Swapped in from a similar colour</>
                        ) : (
                          <>{inv.product?.sku} · In stock: <strong className="text-gray-600">{inv.quantity_on_hand}</strong> · Low at {item.threshold} or fewer</>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Similar colours Office has (codes, names and photos only) */}
                  {sug && sug.product_ids.length > 0 && officeView && (
                    <div className="mt-3" data-testid="suggestions" data-kind={sug.kind}>
                      <p className="text-xs font-semibold text-gray-700 mb-2">
                        {sug.kind === 'similar' ? 'Similar colours in stock:' : 'Closest available:'}
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        {sug.product_ids.map((pid) => {
                          const c = officeView.colours[pid]
                          if (!c) return null
                          return (
                            <SuggestionTile
                              key={pid}
                              sku={c.sku}
                              name={c.name}
                              photo={c.photo}
                              flush={c.flush}
                              onPick={() => swapTo(inv.product_id, pid)}
                            />
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Quantity input — only when included */}
                  {item.included && !out && (
                    <div className="mt-3 flex items-center gap-3">
                      <span className="text-xs text-gray-500 font-medium shrink-0">Request qty:</span>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => updateQty(inv.product_id, item.requestQty - 1)}
                          className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center text-lg font-bold hover:bg-gray-200 transition-colors"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min={1}
                          value={item.requestQty}
                          onChange={(e) => updateQty(inv.product_id, parseInt(e.target.value) || 1)}
                          className="w-16 h-8 text-center border border-gray-200 rounded-lg text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
                        />
                        <button
                          onClick={() => updateQty(inv.product_id, item.requestQty + 1)}
                          className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center text-lg font-bold hover:bg-gray-200 transition-colors"
                        >
                          +
                        </button>
                      </div>
                      <span className="text-xs text-gray-400">pairs</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Note for ops team <span className="text-gray-400 font-normal">(optional)</span>
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Any special requests or urgency notes…"
              rows={3}
              className="w-full px-4 py-3 rounded-xl border border-gray-200 text-sm text-[#0A0A0A] resize-none focus:outline-none focus:ring-2 focus:ring-[#FFD700] placeholder:text-gray-400"
            />
          </div>

          {/* Summary + submit */}
          <div className="space-y-3 pb-4">
            {includedItems.length > 0 && (
              <div className="bg-gray-50 rounded-xl p-3 flex justify-between items-center">
                <span className="text-sm text-gray-600">{includedItems.length} product{includedItems.length !== 1 ? 's' : ''} selected</span>
                <span className="text-sm font-bold text-[#0A0A0A]">{totalRequested} pairs total</span>
              </div>
            )}

            <button
              onClick={handleSubmit}
              disabled={submitting || includedItems.length === 0 || belowMinimum}
              className={cn(
                'w-full h-14 rounded-xl bg-[#0A0A0A] text-[#FFD700] font-bold text-base flex items-center justify-center gap-2',
                (submitting || includedItems.length === 0 || belowMinimum)
                  ? 'opacity-50 cursor-not-allowed'
                  : 'hover:opacity-90 active:scale-95 transition-all',
              )}
            >
              {submitting ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  Submitting…
                </>
              ) : (
                'Submit Restock Request'
              )}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function SuggestionTile({ sku, name, photo, flush, onPick }: {
  sku: string; name: string; photo: string | null; flush: boolean; onPick: () => void
}) {
  const [broken, setBroken] = useState(false)
  const showPhoto = !!photo && !broken
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid="suggestion"
      data-sku={sku}
      data-flush={flush ? 'true' : 'false'}
      aria-label={`Request ${sku} ${name} instead`}
      className="min-w-0 text-left rounded-lg border border-gray-200 bg-white p-1.5 hover:border-[#FFD700] active:scale-95 transition-all"
    >
      <div className={cn('relative aspect-square overflow-hidden rounded border border-gray-100', !showPhoto && 'bg-gray-200')}>
        {showPhoto ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo!} alt={`${sku} ${name}`} loading="lazy" className="w-full h-full object-contain" onError={() => setBroken(true)} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-1 text-center text-[11px] leading-tight text-gray-500 break-words">{name}</div>
        )}
        {flush && (
          <span className="absolute top-1 left-1 bg-amber-700 text-white text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded">Flush</span>
        )}
      </div>
      <p className="mt-1 text-center text-xs font-semibold text-gray-900 truncate">{sku}</p>
    </button>
  )
}
