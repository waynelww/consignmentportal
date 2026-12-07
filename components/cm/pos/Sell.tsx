'use client'

// Sell: photo tile grid, category chips, cart, one discount, then payment.
// Totals use the same pricing as the server (lib/cm/pricing.ts). Stock is shown from
// the catalogue, minus sales still waiting on this phone. Offline, a tile is never
// greyed out or blocked: the server flags any shortfall when the queue syncs.
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { Search, X, ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { POS_CHIPS, chipMatches, type PosChip, type PosProduct } from '@/lib/pos/catalog'
import { evaluateDiscount, type DiscountLine, type PosDiscount } from '@/lib/pos/discounts'
import { priceCart } from '@/lib/cm/pricing'
import type { CmCatalog, CmCartLine, CmPayment } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { PaymentSheet, type PaySummary } from './Payment'
import { FullScreen, Sheet, Stepper, TilePhoto, Banner, rm, splitName } from './ui'

export interface CartState {
  counts: Record<string, number>
  order: string[]
  discountId: string | null
}
export const EMPTY_CART: CartState = { counts: {}, order: [], discountId: null }

export type SaleSubmitter = (args: {
  clientId: string
  payment: CmPayment
  cashReceived: number | null
  total: number
  lines: { key: string; name: string; qty: number }[]
  discountId: string | null
}) => Promise<Outcome>

const CHIPS = POS_CHIPS.filter((c) => c.key !== 'combos')

function toDiscountLine(t: PosProduct, qty: number): DiscountLine {
  return {
    unit_price: t.price,
    qty,
    is_pair: t.unlimited ? false : t.is_pair,
    is_patch: t.is_patch,
    design: t.unlimited ? false : t.design,
  }
}

export function Sell({ catalog, cart, setCart, pendingQty, online, onBack, onSale, onDone }: {
  catalog: CmCatalog
  cart: CartState
  setCart: Dispatch<SetStateAction<CartState>>
  pendingQty: Record<string, number>
  online: boolean
  onBack: () => void
  onSale: SaleSubmitter
  onDone: () => void
}) {
  const [query, setQuery] = useState('')
  const [chip, setChip] = useState<PosChip>('all')
  const [cartOpen, setCartOpen] = useState(false)
  const [discountOpen, setDiscountOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)

  const tilesById = useMemo(() => new Map(catalog.tiles.map((t) => [t.id, t])), [catalog.tiles])

  const cartLines: CmCartLine[] = useMemo(
    () => cart.order.map((key) => ({ key, qty: cart.counts[key] ?? 0 })).filter((l) => l.qty > 0),
    [cart.order, cart.counts],
  )
  const discountLines: DiscountLine[] = useMemo(() => cartLines.flatMap((l) => {
    const t = tilesById.get(l.key)
    return t ? [toDiscountLine(t, l.qty)] : []
  }), [cartLines, tilesById])

  const priced = useMemo(() => (
    cartLines.length ? priceCart(catalog.tiles, cartLines, catalog.discounts, cart.discountId) : null
  ), [catalog.tiles, catalog.discounts, cartLines, cart.discountId])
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

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return catalog.tiles.filter((t) => chipMatches(t, chip) && (!q || t.name.toLowerCase().includes(q) || t.sku.toLowerCase().includes(q)))
  }, [catalog.tiles, chip, query])

  function stockLeft(t: PosProduct): number {
    return t.left - (pendingQty[t.id] ?? 0)
  }
  function remaining(t: PosProduct): number {
    return t.unlimited ? Infinity : stockLeft(t) - (cart.counts[t.id] ?? 0)
  }

  function add(t: PosProduct) {
    if (online && !t.unlimited && remaining(t) < 1) {
      toast.error(`No more ${splitName(t.name).title} left`)
      return
    }
    setCart((c) => ({
      ...c,
      counts: { ...c.counts, [t.id]: (c.counts[t.id] ?? 0) + 1 },
      order: c.order.includes(t.id) ? c.order : [...c.order, t.id],
    }))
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

  const summary: PaySummary | null = pricedOk ? {
    subtotal: pricedOk.subtotal,
    discountLabel: pricedOk.discount_label,
    discountAmount: pricedOk.discount_amount,
    total: pricedOk.total,
  } : null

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
        </div>
        <div className="flex gap-2 overflow-x-auto px-3 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {CHIPS.map((c) => (
            <button key={c.key} onClick={() => setChip(c.key)}
              className={cn('shrink-0 h-9 px-3.5 rounded-full text-sm font-medium border',
                chip === c.key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200')}>
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-3 grid grid-cols-2 gap-2.5">
        {shown.length === 0 && (
          <p className="col-span-2 text-center text-sm text-gray-400 py-10">
            {catalog.tiles.length ? 'Nothing matches' : 'Nothing on the Central Market list yet'}
          </p>
        )}
        {shown.map((t) => {
          const inCart = cart.counts[t.id] ?? 0
          const left = remaining(t)
          const greyed = online && !t.unlimited && (stockLeft(t) <= 0 || (left <= 0 && inCart === 0))
          const n = splitName(t.name)
          return (
            <button key={t.id} disabled={greyed} onClick={() => add(t)}
              className={cn('relative bg-white rounded-xl overflow-hidden text-left border border-gray-200 active:scale-[0.98] transition-transform', greyed && 'opacity-40 grayscale')}>
              <TilePhoto url={t.image_url} className="aspect-square" />
              {inCart > 0 && (
                <span className="absolute top-2 right-2 min-w-7 h-7 px-1.5 rounded-full bg-[#008060] text-white text-sm font-bold flex items-center justify-center shadow">{inCart}</span>
              )}
              <div className="p-2.5">
                <p className="text-[13px] font-semibold text-gray-900 leading-tight line-clamp-2">{n.title}</p>
                {n.series && <p className="text-[11px] text-gray-400 truncate">{n.series}</p>}
                <p className="text-[11px] text-gray-400 font-mono truncate">{t.sku}</p>
                <div className="flex items-baseline justify-between mt-1 gap-1">
                  <span className="text-sm font-bold text-gray-900 tabular-nums">{t.price === 0 ? 'FREE' : rm(t.price)}</span>
                  {!t.unlimited && (
                    <span className={cn('text-[11px] font-medium', greyed ? 'text-red-500' : left <= 2 ? 'text-amber-600' : 'text-gray-500')}>
                      {greyed ? 'Sold out' : `${Math.max(0, left)} left`}
                    </span>
                  )}
                </div>
              </div>
            </button>
          )
        })}
      </div>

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
          right={itemCount > 0 ? <button onClick={() => { if (confirm('Clear the cart?')) clearCart() }} className="text-sm font-medium text-red-600 px-2">Clear</button> : null}>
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
                      <Stepper value={qty} onChange={(v) => {
                        if (v > qty && online && !t.unlimited && remaining(t) < 1) {
                          toast.error(`No more ${splitName(t.name).title} left`)
                          return
                        }
                        setQty(key, v)
                      }} />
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

              {pricedOk && (
                <div className="bg-white mt-4 px-4 py-3 space-y-1.5 text-sm">
                  <div className="flex justify-between text-gray-600"><span>Subtotal</span><span className="tabular-nums">{rm(pricedOk.subtotal)}</span></div>
                  {pricedOk.discount_label && (
                    <div className="flex justify-between text-[#008060]">
                      <span className="flex items-center">{pricedOk.discount_label}
                        <button onClick={() => setCart((c) => ({ ...c, discountId: null }))} className="ml-2 text-gray-400" aria-label="Remove discount"><X className="w-3.5 h-3.5" /></button>
                      </span>
                      <span className="tabular-nums">−{rm(pricedOk.discount_amount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-lg font-bold pt-1.5 border-t border-gray-100"><span>Total</span><span className="tabular-nums">{rm(pricedOk.total)}</span></div>
                </div>
              )}
              <div className="h-24" />
              <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
                <button onClick={() => setPayOpen(true)} disabled={!pricedOk}
                  className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
                  Pay {pricedOk ? rm(pricedOk.total) : ''}
                </button>
              </div>
            </>
          )}
        </FullScreen>
      )}

      {discountOpen && (
        <Sheet title="Add discount" onClose={() => setDiscountOpen(false)}>
          <DiscountList discounts={catalog.discounts} lines={discountLines} selected={cart.discountId}
            onPick={(id) => { setCart((c) => ({ ...c, discountId: id === c.discountId ? null : id })); setDiscountOpen(false) }} />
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
            lines: cartLines.map((l) => ({ key: l.key, name: tilesById.get(l.key)?.name ?? l.key, qty: l.qty })),
          })}
        />
      )}
    </div>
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
