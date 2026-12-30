'use client'

// Sell: photo tile grid, category chips, cart, one discount, then payment.
// Totals use the same pricing as the server (lib/cm/pricing.ts). The phone never sees a
// stock number: a tile is greyed out only when online and the server says it is not in
// stock. Quantities are never capped here; the server refuses a short DISPLAY with its
// own message, which the payment sheet shows.
import { useKiosk } from './kiosk'
import { currentKiosk } from '@/lib/cm/client-kiosk'
import { KIOSK_HEADER } from '@/lib/cm/kiosks'
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { Search, ScanLine, X, ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { POS_CHIPS, chipMatches, type PosChip, type PosProduct } from '@/lib/pos/catalog'
import { evaluateDiscount, type DiscountLine, type PosDiscount } from '@/lib/pos/discounts'
import { priceCart } from '@/lib/cm/pricing'
import { addOne, EMPTY_CART, type CartState } from '@/lib/cm/cart'
import { isUnavailable, resolveScan, scanFeedback } from '@/lib/cm/scan'
import type { CmCatalog, CmCartLine, CmPayment, PtTile } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { PaymentSheet, type PaySummary } from './Payment'
import BarcodeScanner, { primeScannerAudio } from '@/components/scanner/BarcodeScanner'
import { HelpButton } from '@/components/cm/guide/Guide'
import { FullScreen, Sheet, Stepper, TilePhoto, Banner, rm, splitName } from './ui'

export { EMPTY_CART, type CartState }

/** The server's answer for a Xocks Card on the current cart. */
interface CardCheck { code: string; label: string; discount_amount: number; total: number; valid_until: string }

export type SaleSubmitter = (args: {
  clientId: string
  payment: CmPayment
  cashReceived: number | null
  total: number
  lines: { key: string; name: string; qty: number }[]
  discountId: string | null
  voucherCode: string | null
}) => Promise<Outcome>

const CHIPS = POS_CHIPS.filter((c) => c.key !== 'combos')

/** The pricing and chip helpers take a PosProduct; `left` is never read by them. */
function asProduct(t: PtTile): PosProduct {
  return { ...t, left: 0 }
}

function toDiscountLine(t: PtTile, qty: number): DiscountLine {
  return {
    unit_price: t.price,
    qty,
    is_pair: t.unlimited ? false : t.is_pair,
    is_patch: t.is_patch,
    design: t.unlimited ? false : t.design,
  }
}

export function Sell({ catalog, cart, setCart, online, staffId, onBack, onSale, onDone }: {
  catalog: CmCatalog
  cart: CartState
  setCart: Dispatch<SetStateAction<CartState>>
  online: boolean
  staffId: string
  onBack: () => void
  onSale: SaleSubmitter
  onDone: () => void
}) {
  const kiosk = useKiosk()
  const [query, setQuery] = useState('')
  const [chip, setChip] = useState<PosChip>('all')
  const [cartOpen, setCartOpen] = useState(false)
  const [discountOpen, setDiscountOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  const [cardCheck, setCardCheck] = useState<CardCheck | null>(null)
  const [cardChecking, setCardChecking] = useState(false)
  const [scanning, setScanning] = useState(false)

  const tilesById = useMemo(() => new Map(catalog.tiles.map((t) => [t.id, t])), [catalog.tiles])
  // priceCart and chipMatches read prices, flags and categories only, never a quantity.
  // The PT tiles carry no quantity, so they are given a placeholder `left` to fit their type.
  const pricingTiles = useMemo(() => catalog.tiles.map(asProduct), [catalog.tiles])

  const cartLines: CmCartLine[] = useMemo(
    () => cart.order.map((key) => ({ key, qty: cart.counts[key] ?? 0 })).filter((l) => l.qty > 0),
    [cart.order, cart.counts],
  )
  const discountLines: DiscountLine[] = useMemo(() => cartLines.flatMap((l) => {
    const t = tilesById.get(l.key)
    return t ? [toDiscountLine(t, l.qty)] : []
  }), [cartLines, tilesById])

  const priced = useMemo(() => (
    cartLines.length ? priceCart(pricingTiles, cartLines, catalog.discounts, cart.discountId) : null
  ), [pricingTiles, catalog.discounts, cartLines, cart.discountId])
  const pricedOk = priced && priced.ok ? priced : null
  const itemCount = cartLines.reduce((s, l) => s + l.qty, 0)

  // A discount that stops qualifying is dropped, with a note (as on the event POS).
  useEffect(() => {
    if (!cart.discountId) return
    const d = catalog.discounts.find((x) => x.id === cart.discountId)
    if (!d) { setCart((c) => ({ ...c, discountId: null })); return }
    const r = evaluateDiscount(d, discountLines)
    if (!r.qualifies) {
      toast.info(`${d.label} removed: ${r.note}`)
      setCart((c) => ({ ...c, discountId: null }))
    }
  }, [discountLines, cart.discountId, catalog.discounts, setCart])

  // Xocks Card: re-check the server price whenever the cart changes. Drop it if it no longer applies.
  const linesKey = JSON.stringify(cartLines)
  useEffect(() => {
    if (!cart.voucherCode) { setCardCheck(null); return }
    if (!cartLines.length) { setCardCheck(null); return }
    let cancelled = false
    setCardChecking(true)
    fetch('/api/cm/xocks-card/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json', [KIOSK_HEADER]: currentKiosk() },
      body: JSON.stringify({ staff_id: staffId, code: cart.voucherCode, lines: cartLines }),
    }).then(async (res) => {
      const json = await res.json().catch(() => null)
      if (cancelled) return
      if (res.ok && json?.ok) { setCardCheck(json as CardCheck) }
      else {
        toast.info(`Xocks Card removed: ${json?.error ?? 'it no longer applies'}`)
        setCardCheck(null)
        setCart((c) => ({ ...c, voucherCode: null }))
      }
    }).catch(() => { if (!cancelled) setCardCheck(null) }).finally(() => { if (!cancelled) setCardChecking(false) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, cart.voucherCode, staffId])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return catalog.tiles.filter((t) => chipMatches(asProduct(t), chip) && (!q || t.name.toLowerCase().includes(q) || t.sku.toLowerCase().includes(q)))
  }, [catalog.tiles, chip, query])

  // Greyed out only when online and the server says the tile is not in stock (lib/cm/scan.ts).
  function unavailable(t: PtTile): boolean {
    return isUnavailable(t, online)
  }

  // The one add. Tiles and barcode scans both come through here.
  function add(t: PtTile) {
    setCart((c) => addOne(c, t.id))
  }

  function setQty(key: string, qty: number) {
    setCart((c) => {
      const counts = { ...c.counts }
      if (qty <= 0) delete counts[key]
      else counts[key] = qty
      return { ...c, counts, order: qty <= 0 ? c.order.filter((k) => k !== key) : c.order }
    })
  }

  function clearCart() {
    setCart(EMPTY_CART)
    setCartOpen(false)
  }

  // A Xocks Card replaces the cart discount (one per sale). Pay waits for the server's figure.
  const cardActive = Boolean(cart.voucherCode)
  const summary: PaySummary | null = pricedOk && !cardActive ? {
    subtotal: pricedOk.subtotal,
    discountLabel: pricedOk.discount_label,
    discountAmount: pricedOk.discount_amount,
    total: pricedOk.total,
  } : pricedOk && cardCheck ? {
    subtotal: pricedOk.subtotal,
    discountLabel: cardCheck.label,
    discountAmount: cardCheck.discount_amount,
    total: cardCheck.total,
  } : null
  const payBlocked = cardActive && (!online || !cardCheck || cardChecking)

  return (
    <div className="min-h-[100dvh] bg-gray-100 pb-28">
      <div className="sticky top-0 z-20 bg-white border-b border-gray-200">
        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <button onClick={onBack} className="h-10 px-3 rounded-lg bg-gray-100 active:bg-gray-200 text-sm font-medium">← Home</button>
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or SKU"
              className="w-full h-10 rounded-lg bg-gray-100 pl-9 pr-8 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
            {query && <button onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400" aria-label="Clear search"><X className="w-4 h-4" /></button>}
          </div>
          <button onClick={() => { primeScannerAudio(); setScanning(true) }} className="h-10 w-11 shrink-0 rounded-lg bg-gray-100 active:bg-gray-200 flex items-center justify-center" aria-label="Scan barcode">
            <ScanLine className="w-5 h-5 text-gray-700" />
          </button>
          <HelpButton />
        </div>
        <div className="flex gap-2 overflow-x-auto px-3 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {CHIPS.map((c) => (
            <button key={c.key} onClick={() => setChip(c.key)}
              className={cn('shrink-0 h-10 px-3.5 rounded-full text-sm font-medium border',
                chip === c.key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200')}>
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
        {shown.length === 0 && (
          <p className="col-span-full text-center text-sm text-gray-400 py-10">
            {catalog.tiles.length ? 'Nothing matches' : `Nothing on the ${kiosk.name} list yet`}
          </p>
        )}
        {shown.map((t) => {
          const inCart = cart.counts[t.id] ?? 0
          const greyed = unavailable(t)
          const n = splitName(t.name)
          return (
            <button key={t.id} disabled={greyed} onClick={() => add(t)}
              className={cn('relative min-h-11 bg-white rounded-xl overflow-hidden text-left border border-gray-200 active:scale-[0.98] transition-transform', greyed && 'opacity-40 grayscale')}>
              <TilePhoto url={t.image_url} className="aspect-square" />
              {inCart > 0 && (
                <span className="absolute top-1.5 right-1.5 min-w-6 h-6 px-1 rounded-full bg-[#008060] text-white text-xs font-bold flex items-center justify-center shadow ring-2 ring-white">{inCart}</span>
              )}
              <div className="p-1.5">
                <p className="text-xs font-semibold text-gray-900 leading-tight line-clamp-2">{n.title}</p>
                <p className="text-xs text-gray-400 font-mono truncate">{t.sku}</p>
                <div className="flex items-baseline justify-between mt-0.5 gap-1 min-w-0">
                  <span className="text-xs font-semibold text-gray-900 tabular-nums truncate">{t.price === 0 ? 'FREE' : rm(t.price)}</span>
                  {greyed && <span className="text-[10px] font-medium text-red-500 truncate">Not on display</span>}
                </div>
              </div>
            </button>
          )
        })}
      </div>

      <BarcodeScanner
        open={scanning}
        mode="continuous"
        title="Scan to add"
        hint="Point at the barcode on the tag"
        onClose={() => setScanning(false)}
        onDetect={(code) => {
          const r = resolveScan(catalog.tiles, code, online)
          // Found and sellable: one pair, through the same add as the tile.
          if (r.state === 'added') add(r.tile)
          return scanFeedback(r, (name) => splitName(name).title)
        }}
      />

      {itemCount > 0 && !cartOpen && !payOpen && (
        <div className="fixed bottom-0 inset-x-0 z-30 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-gray-100 via-gray-100/90">
          <button onClick={() => setCartOpen(true)} className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base flex items-center justify-between px-5 shadow-lg">
            <span>View cart · {itemCount} item{itemCount === 1 ? '' : 's'}</span>
            <span className="tabular-nums">{pricedOk ? rm(pricedOk.total) : '—'}</span>
          </button>
        </div>
      )}

      {cartOpen && (
        <FullScreen title="Cart" onBack={() => setCartOpen(false)}
          right={itemCount > 0 ? <button onClick={() => { if (confirm('Clear the cart?')) clearCart() }} className="h-10 text-sm font-medium text-red-600 px-2">Clear</button> : null}>
          {itemCount === 0 ? <p className="text-center text-gray-400 text-sm py-16">The cart is empty</p> : (
            <>
              {priced && !priced.ok && <div className="p-3"><Banner tone="bad">{priced.error}</Banner></div>}
              <div className="bg-white divide-y divide-gray-100">
                {cart.order.map((key) => {
                  const t = tilesById.get(key)
                  const qty = cart.counts[key] ?? 0
                  if (!t || qty <= 0) return null
                  const n = splitName(t.name)
                  return (
                    <div key={key} className="flex items-center gap-3 px-4 py-3">
                      <TilePhoto url={t.image_url} className="w-14 h-14 rounded-lg shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate">{n.title}</p>
                        <p className="text-xs text-gray-400 truncate">{t.sku} · {t.price === 0 ? 'FREE' : rm(t.price)}{!t.is_pair ? ' · add-on' : ''}</p>
                      </div>
                      <Stepper value={qty} onChange={(v) => setQty(key, v)} />
                    </div>
                  )
                })}
              </div>

              <div className="px-4 pt-4">
                <button onClick={() => setDiscountOpen(true)} className="w-full h-12 rounded-lg border border-dashed border-gray-300 bg-white text-sm font-medium text-gray-700 active:bg-gray-50 flex items-center justify-center gap-1">
                  {cart.discountId ? `Discount: ${catalog.discounts.find((d) => d.id === cart.discountId)?.label ?? ''} · change` : 'Add discount'}
                  <ChevronDown className="w-4 h-4" />
                </button>
              </div>

              <div className="px-4 pt-3">
                <button onClick={() => setCardOpen(true)} className="w-full h-12 rounded-lg border border-dashed border-gray-300 bg-white text-sm font-medium text-gray-700 active:bg-gray-50 flex items-center justify-center gap-1">
                  {cart.voucherCode ? `Xocks Card: ${cart.voucherCode} · change` : 'Xocks Card'}
                  <ChevronDown className="w-4 h-4" />
                </button>
                {cardActive && !online && <p className="mt-2 text-xs text-amber-700">A Xocks Card needs a connection. Wait for the till to come back online.</p>}
              </div>

              {pricedOk && (
                <div className="bg-white mt-4 px-4 py-3 space-y-1.5 text-sm">
                  <div className="flex justify-between text-gray-600"><span>Subtotal</span><span className="tabular-nums">{rm(pricedOk.subtotal)}</span></div>
                  {!cardActive && pricedOk.discount_label && (
                    <div className="flex justify-between text-[#008060]">
                      <span className="flex items-center">{pricedOk.discount_label}
                        <button onClick={() => setCart((c) => ({ ...c, discountId: null }))} className="ml-2 text-gray-400" aria-label="Remove discount"><X className="w-3.5 h-3.5" /></button>
                      </span>
                      <span className="tabular-nums">−{rm(pricedOk.discount_amount)}</span>
                    </div>
                  )}
                  {cardActive && cardCheck && (
                    <div className="flex justify-between text-[#008060]">
                      <span className="flex items-center">{cardCheck.label}
                        <button onClick={() => setCart((c) => ({ ...c, voucherCode: null }))} className="ml-2 text-gray-400" aria-label="Remove Xocks Card"><X className="w-3.5 h-3.5" /></button>
                      </span>
                      <span className="tabular-nums">−{rm(cardCheck.discount_amount)}</span>
                    </div>
                  )}
                  {cardActive && cardChecking && <p className="text-xs text-gray-400">Checking Xocks Card…</p>}
                  <div className="flex justify-between text-lg font-bold pt-1.5 border-t border-gray-100"><span>Total</span><span className="tabular-nums">{rm(summary ? summary.total : pricedOk.total)}</span></div>
                </div>
              )}
              <div className="h-24" />
              <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
                <button onClick={() => setPayOpen(true)} disabled={!pricedOk || !summary || payBlocked}
                  className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
                  Pay {summary ? rm(summary.total) : pricedOk ? rm(pricedOk.total) : ''}
                </button>
              </div>
            </>
          )}
        </FullScreen>
      )}

      {cardOpen && (
        <XocksCardSheet staffId={staffId} online={online} lines={cartLines}
          onClose={() => setCardOpen(false)}
          onApplied={(code) => { setCart((c) => ({ ...c, voucherCode: code, discountId: null })); setCardOpen(false) }} />
      )}

      {discountOpen && (
        <Sheet title="Add discount" onClose={() => setDiscountOpen(false)}>
          <DiscountList discounts={catalog.discounts} lines={discountLines} selected={cart.discountId}
            onPick={(id) => { setCart((c) => ({ ...c, discountId: id === c.discountId ? null : id, voucherCode: null })); setDiscountOpen(false) }} />
        </Sheet>
      )}

      {payOpen && summary && (
        <PaymentSheet
          summary={summary}
          onClose={() => setPayOpen(false)}
          onDone={() => { setPayOpen(false); clearCart(); setQuery(''); onDone() }}
          onSubmit={(clientId, payment, cashReceived) => onSale({
            clientId,
            payment,
            cashReceived,
            total: summary.total,
            discountId: cart.discountId,
            voucherCode: cart.voucherCode,
            lines: cartLines.map((l) => ({ key: l.key, name: tilesById.get(l.key)?.name ?? l.key, qty: l.qty })),
          })}
        />
      )}
    </div>
  )
}

/** The PT types the code; the server checks it and prices the cart. Nothing is marked here. */
function XocksCardSheet({ staffId, online, lines, onClose, onApplied }: {
  staffId: string; online: boolean; lines: CmCartLine[]; onClose: () => void; onApplied: (code: string) => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function apply() {
    setError(null)
    const typed = code.trim().toUpperCase()
    if (!typed) return
    setBusy(true)
    try {
      const res = await fetch('/api/cm/xocks-card/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json', [KIOSK_HEADER]: currentKiosk() },
        body: JSON.stringify({ staff_id: staffId, code: typed, lines }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) { setError(json?.error ?? 'Could not check that code. Try again.'); return }
      onApplied(typed)
    } catch {
      setError('No connection. Try again when the till is online.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet title="Xocks Card" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-gray-600">Type the code on the customer's card. One Xocks Card per sale. Not with another discount.</p>
        <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={40} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          placeholder="XCARD-XXXXXXXX" className="w-full h-14 rounded-lg border border-gray-300 px-4 font-mono text-lg tracking-wider" />
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button onClick={apply} disabled={busy || !online || code.trim().length < 6}
          className="w-full h-14 rounded-xl bg-[#008060] text-white font-semibold disabled:opacity-40">
          {busy ? 'Checking…' : 'Apply Xocks Card'}
        </button>
        {!online && <p className="text-xs text-amber-700">Needs a connection.</p>}
      </div>
    </Sheet>
  )
}

function DiscountList({ discounts, lines, selected, onPick }: {
  discounts: PosDiscount[]; lines: DiscountLine[]; selected: string | null; onPick: (id: string) => void
}) {
  if (!discounts.length) return <p className="text-center text-sm text-gray-400 py-10">No discounts set up</p>
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {discounts.map((d) => {
        const r = evaluateDiscount(d, lines)
        const isSel = selected === d.id
        return (
          <button key={d.id} disabled={!r.qualifies && !isSel} onClick={() => onPick(d.id)}
            className={cn('rounded-xl border-2 p-3 text-left min-h-[84px] flex flex-col justify-between bg-white',
              isSel ? 'border-[#008060] bg-green-50' : r.qualifies ? 'border-gray-200 active:bg-gray-50' : 'border-gray-100 opacity-60')}>
            <span className="text-sm font-bold text-gray-900 leading-tight">{d.label}</span>
            <span className={cn('text-xs mt-1 font-medium', r.qualifies || isSel ? 'text-[#008060]' : 'text-gray-400')}>
              {isSel ? `✓ Applied · ${r.note}` : r.qualifies ? `Qualifies · ${r.note}` : r.note}
            </span>
          </button>
        )
      })}
    </div>
  )
}
