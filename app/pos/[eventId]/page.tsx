'use client'

// Xocks Event POS — phone only, no XCMS login. Part-timer taps their tile,
// enters a 4-digit PIN, then sells from THIS event's XCMS stock location.
// Everything goes through /api/pos/[eventId]/*; prices, discount and stock
// are re-checked on the server for every sale.
//
// What a part-timer sees: their own sales and daily bonus tiers (RM20 / RM50 /
// RM100 per person per day), the team leaderboard (names and sales), and the
// team goal AMOUNT with whether it is reached (and RM still to go). Bonuses show
// "Pending" until the team goal is hit, then "Unlocked". A part-timer never sees
// event profit, fixed cost, the unlock amount, costs or anything about the MVP:
// the APIs don't return those fields (see lib/pos/pt-views.ts).
//
// Before the event's start date sign-in and browsing work, but selling is locked
// (banner + the sale API refuses).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import Image from 'next/image'
import { Search, ScanLine, X, Minus, Plus, Delete, ChevronLeft, ChevronDown, Check, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import BarcodeScanner, { primeScannerAudio } from '@/components/scanner/BarcodeScanner'
import { findByBarcode } from '@/lib/barcode/normalize'
import { POS_CHIPS, chipMatches, remainingFor, type PosChip, type PosProduct } from '@/lib/pos/catalog'
import { cartTotals, evaluateDiscount, type DiscountLine, type PosDiscount } from '@/lib/pos/discounts'
import { WriteoffScreen } from '@/components/pos/WriteoffScreen'
import { bonusStatusLabel, tierProgressLine, rmText } from '@/lib/pos/bonus'
import { sellingOpensText } from '@/lib/pos/selling'

type Staff = { id: string; name: string }
type Phase = 'loading' | 'notfound' | 'closed' | 'who' | 'pin' | 'sell'
type Pay = 'cash' | 'card' | 'qr'

interface TeamGoalView { amount: number; reached: boolean; to_go: number }
interface MeDay {
  day: string; label: string; sales: number; tiers: [number, number, number] | null
  progress: number; tier: 0 | 1 | 2 | 3; bonus: number; next: { tier: number; more: number } | null
}
interface MeData {
  today: string
  selling: { open: boolean; opens_on: string }
  today_summary: { sales_count: number; pairs: number; total: number; discounts: number; split: { cash: number; card: number; qr: number } }
  bonus_amounts: [number, number, number]
  days: MeDay[]
  team_goal: TeamGoalView | null
}
interface TeamData {
  scope: 'today' | 'all'; today: string; me_id: string; team_total: number
  rows: { rank: number; staff_id: string; name: string; sales: number; days: number; average: number }[]
  team_goal: TeamGoalView | null
}
interface MySale {
  id: string; sale_no: number; event_day: string; payment_method: Pay; subtotal: number; discount_label: string | null
  discount_amount: number; total: number; voided: boolean; created_at: string
  items: { name: string; sku: string; qty: number; unit_price: number; is_pair: boolean }[]
}
interface MySalesData { today: string; day: string; days: string[]; totals: { count: number; pairs: number; total: number; discounts: number }; sales: MySale[] }

const rm = (n: number) => `RM${n.toFixed(2)}`
const PAY_LABEL: Record<Pay, string> = { cash: 'Cash', card: 'Card', qr: 'QR' }
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-MY', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const timeMY = (iso: string) => new Date(iso).toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' })
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)

/** "Plain Series - Ankle - Black" → title "Ankle - Black", series "Plain Series". */
function splitName(name: string) {
  const parts = name.split(' - ')
  return parts.length > 1 ? { title: parts.slice(1).join(' - '), series: parts[0] } : { title: name, series: '' }
}

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: T & { error?: string } }> {
  try {
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) }, cache: 'no-store' })
    const body = await res.json().catch(() => ({ error: `Server error (${res.status}) — try again` }))
    return { ok: res.ok, status: res.status, body }
  } catch {
    return { ok: false, status: 0, body: { error: 'No connection — check the internet and try again' } as T & { error: string } }
  }
}

export default function EventPosPage() {
  const { eventId } = useParams<{ eventId: string }>()
  const base = `/api/pos/${eventId}`

  const [phase, setPhase] = useState<Phase>('loading')
  const [eventName, setEventName] = useState('')
  const [staff, setStaff] = useState<Staff[]>([])
  const [me, setMe] = useState<Staff | null>(null)
  const [picked, setPicked] = useState<Staff | null>(null)

  const [products, setProducts] = useState<PosProduct[]>([])
  const [discounts, setDiscounts] = useState<PosDiscount[]>([])
  const [cart, setCart] = useState<Record<string, number>>({})
  const [cartOrder, setCartOrder] = useState<string[]>([])
  const [discountId, setDiscountId] = useState<string | null>(null)
  const [droppedNote, setDroppedNote] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [chip, setChip] = useState<PosChip>('all')
  const [view, setView] = useState<'grid' | 'cart' | 'me' | 'team' | 'writeoff'>('grid')
  const [selling, setSelling] = useState<{ open: boolean; opens_on: string } | null>(null)
  // Bumped after every saved sale so the Me and Team screens reload their numbers.
  const [meKey, setMeKey] = useState(0)
  const locked = selling != null && !selling.open
  const [discountPicker, setDiscountPicker] = useState(false)
  const [checkout, setCheckout] = useState(false)
  const [scanning, setScanning] = useState(false)

  // ── Load ───────────────────────────────────────────────────────────────
  const loadState = useCallback(async () => {
    const r = await api<{ closed?: boolean; event?: { name: string }; staff?: Staff[]; me?: Staff | null; selling?: { open: boolean; opens_on: string } }>(`${base}/state`)
    if (r.status === 404) { setPhase('notfound'); return }
    if (!r.ok) { setPhase('notfound'); toast.error(r.body.error ?? 'Could not load'); return }
    setEventName(r.body.event?.name ?? '')
    setSelling(r.body.selling ?? null)
    if (r.body.closed) { setPhase('closed'); return }
    setStaff(r.body.staff ?? [])
    if (r.body.me) { setMe(r.body.me); setPhase('sell') } else setPhase('who')
  }, [base])

  const loadCatalog = useCallback(async () => {
    const r = await api<{ products: PosProduct[]; discounts: PosDiscount[] }>(`${base}/catalog`)
    if (r.status === 401) { setMe(null); loadState(); return }
    if (!r.ok) { toast.error(r.body.error ?? 'Could not load products'); return }
    setProducts(r.body.products); setDiscounts(r.body.discounts)
  }, [base, loadState])

  useEffect(() => { loadState() }, [loadState])
  useEffect(() => { if (phase === 'sell') loadCatalog() }, [phase, loadCatalog])
  useEffect(() => {
    if (phase !== 'sell') return
    const onFocus = () => { if (document.visibilityState === 'visible') loadCatalog() }
    document.addEventListener('visibilitychange', onFocus)
    return () => document.removeEventListener('visibilitychange', onFocus)
  }, [phase, loadCatalog])

  // ── Cart maths (same rules as the server) ─────────────────────────────
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const lines: DiscountLine[] = useMemo(() => cartOrder.flatMap((id) => {
    const p = byId.get(id); const qty = cart[id] ?? 0
    return p && qty > 0 ? [{ unit_price: p.price, qty, is_pair: p.is_pair, is_patch: p.is_patch, design: p.design }] : []
  }), [cartOrder, cart, byId])
  const discount = discounts.find((d) => d.id === discountId) ?? null
  const totals = useMemo(() => cartTotals(lines, discount), [lines, discount])
  const itemCount = Object.values(cart).reduce((a, b) => a + b, 0)

  // A discount that stops qualifying is dropped, with a note.
  useEffect(() => {
    if (!discount) return
    const res = evaluateDiscount(discount, lines)
    if (!res.qualifies) {
      setDroppedNote(`${discount.label} removed — ${res.note}`)
      setDiscountId(null)
    }
  }, [lines, discount])

  function add(p: PosProduct, n = 1): boolean {
    if (locked && selling) { toast.error(sellingOpensText(selling.opens_on)); return false }
    const left = remainingFor(p, cart, products)
    if (left < n) { toast.error(left <= 0 ? `No more ${splitName(p.name).title} left` : `Only ${left} more left`); return false }
    setCart((c) => ({ ...c, [p.id]: (c[p.id] ?? 0) + n }))
    setCartOrder((o) => (o.includes(p.id) ? o : [...o, p.id]))
    return true
  }
  function dec(id: string) {
    setCart((c) => {
      const next = { ...c, [id]: (c[id] ?? 0) - 1 }
      if (next[id] <= 0) { delete next[id]; setCartOrder((o) => o.filter((x) => x !== id)) }
      return next
    })
  }
  function clearCart() { setCart({}); setCartOrder([]); setDiscountId(null); setDroppedNote(null) }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return products.filter((p) => chipMatches(p, chip === 'combos' ? 'all' : chip) &&
      (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)))
  }, [products, chip, query])

  // ── Session ───────────────────────────────────────────────────────────
  async function switchPerson() {
    if (itemCount > 0) { toast.error('Finish or clear the cart before switching person'); return }
    await api(`${base}/logout`, { method: 'POST' })
    setMe(null); setPicked(null); setView('grid'); setPhase('who'); loadState()
  }

  // ── Screens ───────────────────────────────────────────────────────────
  if (phase === 'loading') return <Centered><p className="text-gray-400 text-sm">Loading…</p></Centered>
  if (phase === 'notfound') return <Centered><p className="text-lg font-semibold">POS link not found</p><p className="text-sm text-gray-500 mt-1">Check the link with your supervisor.</p></Centered>
  if (phase === 'closed') return (
    <Centered>
      <Lock className="w-10 h-10 text-gray-300 mx-auto mb-3" />
      <p className="text-lg font-semibold text-gray-900">This event is closed</p>
      {eventName && <p className="text-sm text-gray-500 mt-1">{eventName}</p>}
    </Centered>
  )

  if (phase === 'who') return (
    <div className="min-h-[100dvh] bg-white px-4 pt-10 pb-8">
      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide text-center">{eventName}</p>
      <h1 className="text-2xl font-bold text-gray-900 text-center mt-1 mb-6">Who&apos;s selling?</h1>
      {staff.length === 0 ? (
        <p className="text-sm text-gray-500 text-center">No part-timers on this event yet. Ask the admin to add you.</p>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {staff.map((s) => (
            <button key={s.id} onClick={() => { setPicked(s); setPhase('pin') }}
              className="rounded-2xl border border-gray-200 bg-gray-50 active:bg-gray-100 py-6 px-3 flex flex-col items-center gap-2">
              <span className="w-12 h-12 rounded-full bg-[#008060] text-white text-lg font-bold flex items-center justify-center">{s.name.slice(0, 1).toUpperCase()}</span>
              <span className="text-sm font-semibold text-gray-900 text-center leading-tight">{s.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )

  if (phase === 'pin' && picked) return (
    <PinPad
      name={picked.name}
      onBack={() => { setPicked(null); setPhase('who') }}
      onSubmit={async (pin) => {
        const r = await api<{ me: Staff }>(`${base}/login`, { method: 'POST', body: JSON.stringify({ staff_id: picked.id, pin }) })
        if (r.ok) { setMe(r.body.me); setPhase('sell'); return null }
        if ((r.body as { closed?: boolean }).closed) { setPhase('closed'); return null }
        return r.body.error ?? 'Could not sign in'
      }}
    />
  )

  if (!me) return null

  // ── Sell ──────────────────────────────────────────────────────────────
  return (
    <div className="min-h-[100dvh] bg-gray-100 pb-28">
      {/* Header */}
      <div className="sticky top-0 z-20 bg-white border-b border-gray-200">
        <div className="flex items-center justify-between px-3 pt-3 pb-2 gap-2">
          <button onClick={switchPerson} className="flex items-center gap-2 min-w-0 active:opacity-60" aria-label="Switch person">
            <span className="w-8 h-8 rounded-full bg-[#008060] text-white text-sm font-bold flex items-center justify-center shrink-0">{me.name.slice(0, 1).toUpperCase()}</span>
            <span className="min-w-0 text-left">
              <span className="block text-sm font-semibold text-gray-900 truncate">{me.name}</span>
              <span className="block text-[11px] text-gray-400 truncate">{eventName} · tap to switch</span>
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            <button onClick={() => setView('writeoff')} className="h-9 px-3 rounded-lg bg-amber-50 active:bg-amber-100 text-amber-800 text-sm font-medium">⚠️ Damaged</button>
            <button onClick={() => setView('me')} className="h-9 px-3 rounded-lg bg-gray-100 active:bg-gray-200 text-sm font-medium">🧾 Me</button>
            <button onClick={() => setView('team')} className="h-9 px-3 rounded-lg bg-gray-100 active:bg-gray-200 text-sm font-medium">🏆 Team</button>
          </div>
        </div>
        <div className="px-3 pb-2 flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or SKU"
              className="w-full h-10 rounded-lg bg-gray-100 pl-9 pr-8 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
            {query && <button onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400"><X className="w-4 h-4" /></button>}
          </div>
          <button onClick={() => { primeScannerAudio(); setScanning(true) }} className="h-10 w-11 rounded-lg bg-gray-100 active:bg-gray-200 flex items-center justify-center" aria-label="Scan barcode">
            <ScanLine className="w-5 h-5 text-gray-700" />
          </button>
        </div>
        <div className="flex gap-2 overflow-x-auto px-3 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {POS_CHIPS.map((c) => (
            <button key={c.key} onClick={() => setChip(c.key)}
              className={cn('shrink-0 h-8 px-3.5 rounded-full text-sm font-medium border',
                chip === c.key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200')}>
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      {locked && selling && (
        <div className="mx-3 mt-3 rounded-xl bg-amber-100 border border-amber-300 px-4 py-3 text-amber-900">
          <p className="text-base font-bold">{sellingOpensText(selling.opens_on)}</p>
          <p className="text-xs mt-0.5">Look around and check the prices. Sales start on the first day.</p>
        </div>
      )}
      {chip === 'combos' ? (
        <div className="p-3">
          <DiscountList discounts={discounts} lines={lines} selected={discountId}
            onPick={(id) => { setDiscountId(id === discountId ? null : id); setDroppedNote(null) }} />
        </div>
      ) : (
        <div className="p-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
          {shown.length === 0 && <p className="col-span-full text-center text-sm text-gray-400 py-10">{products.length ? 'Nothing matches' : 'No stock at this event yet'}</p>}
          {shown.map((p) => {
            const left = remainingFor(p, cart, products)
            // Patches have no stock at events: never sold out, no "N left".
            const out = !p.unlimited && (p.left <= 0 || (left <= 0 && !(cart[p.id] > 0)))
            const inCart = cart[p.id] ?? 0
            const n = splitName(p.name)
            return (
              <button key={p.id} disabled={out || locked} onClick={() => add(p)}
                className={cn('relative bg-white rounded-xl overflow-hidden text-left border border-gray-200 active:scale-[0.98] transition-transform', out && 'opacity-40 grayscale')}>
                <div className="aspect-square bg-gray-50">
                  {p.image_url
                    ? <img src={p.image_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                    : <div className="w-full h-full flex items-center justify-center text-3xl text-gray-300">🧦</div>}
                </div>
                {inCart > 0 && <span className="absolute top-2 right-2 min-w-7 h-7 px-1.5 rounded-full bg-[#008060] text-white text-sm font-bold flex items-center justify-center shadow">{inCart}</span>}
                <div className="p-2.5">
                  <p className="text-[13px] font-semibold text-gray-900 leading-tight line-clamp-2">{n.title}</p>
                  {n.series && <p className="text-[11px] text-gray-400 truncate">{n.series}</p>}
                  <p className="text-[11px] text-gray-400 font-mono truncate">{p.sku}</p>
                  <div className="flex items-baseline justify-between mt-1">
                    <span className="text-sm font-bold text-gray-900">{p.price === 0 ? 'FREE' : rm(p.price)}</span>
                    {!p.unlimited && (
                      <span className={cn('text-[11px] font-medium', out ? 'text-red-500' : left <= 2 ? 'text-amber-600' : 'text-gray-500')}>
                        {out ? 'Sold out' : `${left} left`}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* View cart bar */}
      {itemCount > 0 && view === 'grid' && !checkout && (
        <div className="fixed bottom-0 inset-x-0 z-30 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-gray-100 via-gray-100/90">
          <button onClick={() => setView('cart')} className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base flex items-center justify-between px-5 shadow-lg">
            <span>View cart · {totals.pairs} pair{totals.pairs === 1 ? '' : 's'}</span>
            <span>{rm(totals.total)}</span>
          </button>
        </div>
      )}

      {/* Cart */}
      {view === 'cart' && (
        <FullScreen title="Cart" onBack={() => setView('grid')}
          right={itemCount > 0 ? <button onClick={() => { if (confirm('Clear the cart?')) clearCart() }} className="text-sm font-medium text-red-600 px-2">Clear</button> : null}>
          {itemCount === 0 ? <p className="text-center text-gray-400 text-sm py-16">Cart is empty</p> : (
            <>
              <div className="bg-white divide-y divide-gray-100">
                {cartOrder.map((id) => {
                  const p = byId.get(id); const qty = cart[id] ?? 0
                  if (!p || !qty) return null
                  const n = splitName(p.name)
                  return (
                    <div key={id} className="flex items-center gap-3 px-4 py-3">
                      <div className="w-12 h-12 rounded-lg bg-gray-50 overflow-hidden shrink-0">
                        {p.image_url ? <img src={p.image_url} alt="" className="w-full h-full object-cover" /> : <div className="w-full h-full flex items-center justify-center">🧦</div>}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate">{n.title}</p>
                        <p className="text-xs text-gray-400 truncate">{p.sku} · {p.price === 0 ? 'FREE' : rm(p.price)}{!p.is_pair ? ' · add-on' : ''}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button onClick={() => dec(id)} className="w-9 h-9 rounded-full border border-gray-300 flex items-center justify-center active:bg-gray-100"><Minus className="w-4 h-4" /></button>
                        <span className="w-6 text-center font-semibold tabular-nums">{qty}</span>
                        <button onClick={() => add(p)} className="w-9 h-9 rounded-full border border-gray-300 flex items-center justify-center active:bg-gray-100"><Plus className="w-4 h-4" /></button>
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="px-4 pt-4">
                <button onClick={() => setDiscountPicker(true)} className="w-full h-11 rounded-lg border border-dashed border-gray-300 bg-white text-sm font-medium text-gray-700 active:bg-gray-50">
                  {discount ? `Discount: ${discount.label} · change` : '+ Add discount'}
                </button>
                {droppedNote && <p className="mt-2 text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">{droppedNote}</p>}
              </div>

              <div className="bg-white mt-4 px-4 py-3 space-y-1.5 text-sm">
                <Row label={`Subtotal · ${totals.pairs} pair${totals.pairs === 1 ? '' : 's'}`} value={rm(totals.subtotal)} />
                {discount && <Row label={discount.label} value={`−${rm(totals.discount_amount)}`} green action={<button onClick={() => setDiscountId(null)} className="ml-2 text-gray-400"><X className="w-3.5 h-3.5" /></button>} />}
                <div className="flex justify-between text-lg font-bold pt-1.5 border-t border-gray-100"><span>Total</span><span>{rm(totals.total)}</span></div>
              </div>
              <div className="h-24" />
              <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
                <button onClick={() => setCheckout(true)} className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base">
                  Checkout · {rm(totals.total)}
                </button>
              </div>
            </>
          )}
        </FullScreen>
      )}

      {discountPicker && (
        <Sheet title="Add discount" onClose={() => setDiscountPicker(false)}>
          <DiscountList discounts={discounts} lines={lines} selected={discountId}
            onPick={(id) => { setDiscountId(id === discountId ? null : id); setDroppedNote(null); setDiscountPicker(false) }} />
        </Sheet>
      )}

      {checkout && (
        <CheckoutSheet
          total={totals.total}
          onClose={() => setCheckout(false)}
          onSubmit={async (method, cash, key) => {
            const r = await api<{ sale_no: number; total: number; change: number | null }>(`${base}/sale`, {
              method: 'POST',
              body: JSON.stringify({
                idempotency_key: key,
                items: cartOrder.filter((id) => cart[id] > 0).map((id) => ({ id, qty: cart[id] })),
                discount_id: discountId,
                payment_method: method,
                cash_received: method === 'cash' ? cash : null,
              }),
            })
            if (r.status === 401) { toast.error('Signed out — sign in again'); setMe(null); setCheckout(false); loadState(); return null }
            if (!r.ok) {
              if (r.status === 409) loadCatalog()
              if (r.status === 403) loadState()
              return { error: r.body.error ?? 'Sale failed' }
            }
            setMeKey((k) => k + 1)
            return { sale_no: r.body.sale_no, total: r.body.total, change: r.body.change }
          }}
          onDone={() => { clearCart(); setCheckout(false); setView('grid'); setQuery(''); loadCatalog() }}
        />
      )}

      {view === 'me' && <MeScreen base={base} refreshKey={meKey} onBack={() => setView('grid')} />}
      {view === 'team' && <TeamScreen base={base} refreshKey={meKey} onBack={() => setView('grid')} />}
      {view === 'writeoff' && <WriteoffScreen base={base} products={products} onBack={() => setView('grid')} onDone={() => { setView('grid'); loadCatalog() }} />}

      <BarcodeScanner
        open={scanning}
        mode="continuous"
        title="Scan to add"
        hint="Point at the barcode on the tag"
        onClose={() => setScanning(false)}
        onDetect={(code) => {
          const p = findByBarcode(products.filter((x) => x.barcode), code)
          if (!p) return { tone: 'error', title: 'Not at this event', detail: code }
          const ok = add(p)
          return ok
            ? { tone: 'ok', title: splitName(p.name).title, detail: `${rm(p.price)} · added`, imageUrl: p.image_url }
            : { tone: 'warn', title: splitName(p.name).title, detail: 'No more left at this event', imageUrl: p.image_url }
        }}
      />
    </div>
  )
}

// ── Pieces ───────────────────────────────────────────────────────────────

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="min-h-[100dvh] bg-white flex items-center justify-center px-6 text-center"><div>{children}</div></div>
}

function Row({ label, value, green, action }: { label: string; value: string; green?: boolean; action?: React.ReactNode }) {
  return (
    <div className={cn('flex justify-between items-center', green ? 'text-[#008060]' : 'text-gray-600')}>
      <span className="flex items-center">{label}{action}</span><span>{value}</span>
    </div>
  )
}

function FullScreen({ title, onBack, right, children }: { title: string; onBack: () => void; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 bg-gray-100 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-white border-b border-gray-200 h-14 flex items-center justify-between px-2">
        <button onClick={onBack} className="flex items-center gap-0.5 text-[#008060] font-medium px-2 h-10"><ChevronLeft className="w-5 h-5" /> Back</button>
        <h2 className="text-base font-semibold text-gray-900">{title}</h2>
        <div className="min-w-[64px] flex justify-end">{right}</div>
      </div>
      {children}
    </div>
  )
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-gray-50 rounded-t-2xl max-h-[88dvh] overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="sticky top-0 bg-gray-50 flex items-center justify-between px-4 h-14 border-b border-gray-200">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} className="p-2 -mr-2 text-gray-500"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-3">{children}</div>
      </div>
    </div>
  )
}

function DiscountList({ discounts, lines, selected, onPick }: { discounts: PosDiscount[]; lines: DiscountLine[]; selected: string | null; onPick: (id: string) => void }) {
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
            <span className={cn('text-xs mt-1 font-medium', isSel ? 'text-[#008060]' : r.qualifies ? 'text-[#008060]' : 'text-gray-400')}>
              {isSel ? `✓ Applied · ${r.note}` : r.qualifies ? `Qualifies · ${r.note}` : r.note}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function PinPad({ name, onBack, onSubmit }: { name: string; onBack: () => void; onSubmit: (pin: string) => Promise<string | null> }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submitted = useRef(false)

  useEffect(() => {
    if (pin.length !== 4 || submitted.current) return
    submitted.current = true
    setBusy(true)
    onSubmit(pin).then((err) => {
      setBusy(false); submitted.current = false
      if (err) { setError(err); setPin('') }
    })
  }, [pin, onSubmit])

  const press = (k: string) => { if (busy) return; setError(null); setPin((p) => (p.length < 4 ? p + k : p)) }
  return (
    <div className="min-h-[100dvh] bg-white flex flex-col px-6 pt-4 pb-8">
      <button onClick={onBack} className="self-start flex items-center gap-0.5 text-[#008060] font-medium h-10"><ChevronLeft className="w-5 h-5" /> Back</button>
      <div className="flex-1 flex flex-col items-center justify-center">
        <span className="w-14 h-14 rounded-full bg-[#008060] text-white text-xl font-bold flex items-center justify-center">{name.slice(0, 1).toUpperCase()}</span>
        <p className="mt-3 text-lg font-semibold text-gray-900">{name}</p>
        <p className="text-sm text-gray-500">Enter your 4-digit PIN</p>
        <div className="flex gap-4 my-6">
          {[0, 1, 2, 3].map((i) => <span key={i} className={cn('w-4 h-4 rounded-full border-2', i < pin.length ? 'bg-gray-900 border-gray-900' : 'border-gray-300')} />)}
        </div>
        <p className={cn('h-5 text-sm', error ? 'text-red-600' : 'text-gray-400')}>{error ?? (busy ? 'Checking…' : '')}</p>
      </div>
      <div className="grid grid-cols-3 gap-3 max-w-xs mx-auto w-full">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button key={k} onClick={() => press(k)} className="h-16 rounded-2xl bg-gray-100 active:bg-gray-200 text-2xl font-semibold">{k}</button>
        ))}
        <span />
        <button onClick={() => press('0')} className="h-16 rounded-2xl bg-gray-100 active:bg-gray-200 text-2xl font-semibold">0</button>
        <button onClick={() => !busy && setPin((p) => p.slice(0, -1))} className="h-16 rounded-2xl active:bg-gray-100 flex items-center justify-center" aria-label="Delete"><Delete className="w-6 h-6 text-gray-600" /></button>
      </div>
    </div>
  )
}

type SubmitResult = { sale_no: number; total: number; change: number | null } | { error: string } | null

function CheckoutSheet({ total, onClose, onSubmit, onDone }: {
  total: number
  onClose: () => void
  onSubmit: (method: Pay, cash: number | null, key: string) => Promise<SubmitResult>
  onDone: () => void
}) {
  const [method, setMethod] = useState<Pay>('cash')
  const [cash, setCash] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ sale_no: number; total: number; change: number | null } | null>(null)
  const [qrFull, setQrFull] = useState(false)

  // Keep the screen awake while the customer is scanning the full-screen QR.
  // Wake Lock isn't supported everywhere; any failure is ignored silently.
  useEffect(() => {
    if (!qrFull) return
    type Lock = { release: () => Promise<void> }
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Lock> } }).wakeLock
    if (!wl) return
    let lock: Lock | null = null
    let active = true
    const acquire = () => {
      wl.request('screen').then((l) => { if (active) lock = l; else l.release().catch(() => {}) }).catch(() => {})
    }
    const onVis = () => { if (document.visibilityState === 'visible') acquire() }
    acquire()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVis)
      lock?.release().catch(() => {})
    }
  }, [qrFull])
  // One key per checkout: a double tap or a retry after a dropped connection
  // can never record the sale twice.
  const key = useRef(newKey())

  const cashNum = Number(cash) || 0
  const enough = cashNum + 0.0001 >= total
  const quick = useMemo(() => {
    const opts = new Set<number>([Math.round(total * 100) / 100])
    for (const step of [10, 50, 100]) opts.add(Math.ceil(total / step) * step)
    return [...opts].filter((v) => v >= total).sort((a, b) => a - b).slice(0, 4)
  }, [total])

  async function complete() {
    if (busy) return
    setBusy(true); setError(null)
    const r = await onSubmit(method, method === 'cash' ? cashNum : null, key.current)
    setBusy(false)
    if (!r) return
    if ('error' in r) { setError(r.error); return }
    setDone(r)
  }

  if (done) return (
    <div className="fixed inset-0 z-50 bg-white flex flex-col items-center justify-center px-6 text-center">
      <span className="w-20 h-20 rounded-full bg-[#008060] flex items-center justify-center"><Check className="w-10 h-10 text-white" strokeWidth={3} /></span>
      <h2 className="text-2xl font-bold text-gray-900 mt-5">Sale complete</h2>
      <p className="text-gray-500 mt-1">Sale #{done.sale_no} · {rm(done.total)} · {PAY_LABEL[method]}</p>
      {method === 'cash' && done.change != null && (
        <div className="mt-6 rounded-2xl bg-yellow-50 px-8 py-4">
          <p className="text-sm text-gray-600">Change to give</p>
          <p className="text-4xl font-extrabold text-gray-900">{rm(done.change)}</p>
        </div>
      )}
      <button onClick={onDone} className="mt-10 w-full max-w-sm h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base">New sale</button>
    </div>
  )

  return (
    <Sheet title="Checkout" onClose={() => !busy && onClose()}>
      <div className="text-center py-2">
        <p className="text-sm text-gray-500">Total</p>
        <p className="text-4xl font-extrabold text-gray-900">{rm(total)}</p>
      </div>
      <div className="grid grid-cols-3 gap-2 mt-3">
        {(['cash', 'card', 'qr'] as Pay[]).map((m) => (
          <button key={m} onClick={() => { setMethod(m); setError(null) }}
            className={cn('h-12 rounded-xl border-2 font-semibold', method === m ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 bg-white text-gray-700')}>
            {m === 'cash' ? '💵 Cash' : m === 'card' ? '💳 Card' : '📱 QR'}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {method === 'cash' && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-2">
              {quick.map((v) => (
                <button key={v} onClick={() => setCash(v.toFixed(2))} className="h-11 rounded-lg bg-white border border-gray-200 text-sm font-semibold active:bg-gray-100">
                  {v === total ? 'Exact' : `RM${v}`}
                </button>
              ))}
            </div>
            <label className="block">
              <span className="text-xs font-medium text-gray-500">Cash received (RM)</span>
              <input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00"
                className="mt-1 w-full h-12 rounded-lg border border-gray-300 px-3 text-xl font-semibold text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
            </label>
            <div className="flex justify-between text-base">
              <span className="text-gray-600">Change</span>
              <span className={cn('font-bold', enough ? 'text-gray-900' : 'text-gray-300')}>{enough ? rm(cashNum - total) : '—'}</span>
            </div>
          </div>
        )}
        {method === 'card' && <p className="rounded-lg bg-white border border-gray-200 p-4 text-sm text-gray-700">Charge <b>{rm(total)}</b> on the terminal, then tap <b>Payment received</b>.</p>}
        {method === 'qr' && (
          <div className="space-y-3">
            <div className="flex flex-col items-center text-center rounded-lg bg-white border border-gray-200 p-4">
              <p className="text-3xl font-extrabold text-gray-900">Pay {rm(total)}</p>
              <button type="button" onClick={() => setQrFull(true)} aria-label="Show QR full screen" className="mt-3 rounded-xl bg-white p-2 shadow-[0_0_0_1px_#e5e7eb] active:opacity-80">
                <Image src="/wayne-group-qr.jpg" alt="Wayne Group Holding DuitNow QR" width={260} height={260} className="w-[260px] max-w-full h-auto object-contain" priority />
              </button>
              <p className="mt-2 text-sm font-medium text-gray-700">DuitNow QR · Wayne Group Holding Sdn Bhd</p>
              <p className="text-xs text-gray-400">Tap QR to show full screen</p>
            </div>
            <p className="rounded-lg bg-white border border-gray-200 p-4 text-sm text-gray-700">Check <b>{rm(total)}</b> arrived, then tap <b>Payment received</b>.</p>
          </div>
        )}
        {method === 'qr' && qrFull && (
          <div className="fixed inset-0 z-[60] bg-white flex flex-col items-center justify-center px-6 text-center" onClick={() => setQrFull(false)}>
            <p className="text-5xl font-extrabold text-gray-900">Pay {rm(total)}</p>
            <Image src="/wayne-group-qr.jpg" alt="Wayne Group Holding DuitNow QR" width={600} height={600} className="mt-6 w-full max-w-[min(90vw,70dvh)] h-auto object-contain" priority />
            <p className="mt-4 text-base font-medium text-gray-700">DuitNow QR · Wayne Group Holding Sdn Bhd</p>
            <p className="mt-6 text-sm text-gray-400">Tap anywhere to close</p>
          </div>
        )}
      </div>

      {error && <p className="mt-3 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</p>}

      <button onClick={complete} disabled={busy || (method === 'cash' && !enough)}
        className="mt-4 w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
        {busy ? 'Recording…' : method === 'cash' ? 'Complete sale' : 'Payment received'}
      </button>
    </Sheet>
  )
}

// ── Me (merged "My sales" + "My shift") ───────────────────────────────────

/** Bar fill colour by tier reached: none, Tier 1, Tier 2, Tier 3. */
const TIER_FILL = ['#9ca3af', '#f59e0b', '#16a34a', '#7c3aed'] as const
const TIER_NAME = ['', 'Tier 1', 'Tier 2', 'Tier 3'] as const
/** "RM4,260" — whole ringgit plainly, cents only when there are cents. */
const fmtRM = rmText

function TeamGoalLine({ goal }: { goal: TeamGoalView | null }) {
  if (!goal) return <div className="rounded-xl bg-white px-4 py-3 text-sm text-gray-500">Team goal not set yet</div>
  return (
    <div className={cn('rounded-xl px-4 py-3 text-sm font-semibold flex items-center justify-between gap-2',
      goal.reached ? 'bg-green-50 text-[#008060]' : 'bg-white text-gray-900')}>
      <span className="tabular-nums">Team goal {fmtRM(goal.amount)} · {goal.reached ? 'Reached ✓' : `${fmtRM(goal.to_go)} to go`}</span>
    </div>
  )
}

/** One day's bar: all three tiers, a "You" marker that slides, fill colour per tier. */
function TierBar({ row, bonuses, goalReached }: { row: MeDay; bonuses: readonly number[]; goalReached: boolean }) {
  const marks = row.tiers ?? [0, 0, 0]
  // 12% headroom so the top marker's labels stay on screen.
  const top = Math.max(...marks, row.progress, 1) * 1.12
  const target = Math.min(100, (row.progress / top) * 100)
  const [pos, setPos] = useState(0)
  // Start at 0 and move to the real figure on the next frame, so the marker
  // slides on first show and again on every change (CSS transition below).
  useEffect(() => {
    const id = requestAnimationFrame(() => setPos(target))
    return () => cancelAnimationFrame(id)
  }, [target])

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <p className="text-xs text-gray-500">Sales that count toward bonus</p>
        <p className="text-3xl font-extrabold text-gray-900 tabular-nums">{fmtRM(row.progress)}</p>
      </div>
      <div className="relative mt-10 mb-10">
        <div className="relative h-7 rounded-full bg-gray-200">
          <div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-out" style={{ width: `${pos}%`, background: TIER_FILL[row.tier] }} />
          {marks.map((m, i) => m > 0 && (
            <div key={i} className="absolute top-0 h-7" style={{ left: `${(m / top) * 100}%` }}>
              <div className="w-[3px] h-7 bg-gray-800 -translate-x-1/2" />
              <div className={cn('absolute -top-7 -translate-x-1/2 text-sm font-extrabold whitespace-nowrap', row.tier >= i + 1 ? 'text-[#008060]' : 'text-gray-800')}>
                {row.tier >= i + 1 ? '✓ ' : ''}RM{bonuses[i]}
              </div>
              <div className="absolute top-8 -translate-x-1/2 text-xs text-gray-600 whitespace-nowrap">{fmtRM(m)}</div>
            </div>
          ))}
          <div className="absolute top-1/2 transition-[left] duration-700 ease-out" style={{ left: `${pos}%` }}>
            <span className="absolute -translate-x-1/2 -translate-y-1/2 px-2.5 py-1 rounded-full bg-gray-900 text-white text-xs font-bold whitespace-nowrap shadow ring-2 ring-white">You</span>
          </div>
        </div>
      </div>
      <p className="text-base font-semibold text-gray-900 text-center">
        {tierProgressLine(row.progress, { label: row.label, tiers: [marks[0], marks[1], marks[2]] }, bonuses)}
      </p>
      {row.tier > 0 && (
        <div className="rounded-lg bg-yellow-50 px-4 py-3 flex justify-between items-center gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-gray-800">Bonus earned · {TIER_NAME[row.tier]}</p>
            <p className="text-[11px] text-gray-600">{bonusStatusLabel(goalReached)}</p>
          </div>
          <span className="text-xl font-extrabold text-gray-900 tabular-nums shrink-0">RM{row.bonus}</span>
        </div>
      )}
    </div>
  )
}

function MeScreen({ base, refreshKey, onBack }: { base: string; refreshKey: number; onBack: () => void }) {
  const [me, setMe] = useState<MeData | null>(null)
  const [sales, setSales] = useState<MySalesData | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [openSale, setOpenSale] = useState<string | null>(null)
  const barRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api<MeData>(`${base}/me`).then((r) => { if (r.ok) setMe(r.body); else toast.error(r.body.error ?? 'Could not load') })
    api<MySalesData>(`${base}/my-sales`).then((r) => { if (r.ok) setSales(r.body) })
  }, [base, refreshKey])

  // Cash / Card / QR for today's live sales (voided excluded). UI only.
  const breakdown = useMemo(() => {
    const b: Record<Pay, { total: number; count: number }> = { cash: { total: 0, count: 0 }, card: { total: 0, count: 0 }, qr: { total: 0, count: 0 } }
    for (const s of sales?.sales ?? []) {
      if (s.voided) continue
      b[s.payment_method].total += s.total
      b[s.payment_method].count += 1
    }
    for (const k of Object.keys(b) as Pay[]) b[k].total = Math.round(b[k].total * 100) / 100
    return b
  }, [sales])

  const today = me?.today ?? ''
  const day = selected ?? today
  const row = me?.days.find((d) => d.day === day) ?? null
  const goalReached = !!me?.team_goal?.reached

  function pick(d: string) {
    setSelected(d)
    setTimeout(() => barRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
  }

  return (
    <FullScreen title="🧾 Me" onBack={onBack}>
      {!me ? <p className="text-center text-sm text-gray-400 py-10">Loading…</p> : (
        <div className="p-3 space-y-3">
          <TotalCard
            label="Total sales · Today"
            total={me.today_summary.total}
            breakdown={(['cash', 'card', 'qr'] as Pay[]).map((k) => ({ label: PAY_LABEL[k], total: breakdown[k].total, count: breakdown[k].count }))}
          />
          <div className="grid grid-cols-3 gap-2">
            <Tile label="Sales" value={String(me.today_summary.sales_count)} />
            <Tile label="Pairs" value={String(me.today_summary.pairs)} />
            <Tile label="Discounts given" value={rm(me.today_summary.discounts)} money />
          </div>

          <TeamGoalLine goal={me.team_goal} />

          <div ref={barRef} className="bg-white rounded-xl p-4 space-y-3 scroll-mt-24">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-gray-900">{day === today ? 'Today · ' : ''}{dayLabel(day)}</p>
              {selected && selected !== today && (
                <button onClick={() => setSelected(null)} className="text-xs font-semibold text-[#008060] active:opacity-60">Back to today</button>
              )}
            </div>
            {row && row.tiers ? (
              <TierBar row={row} bonuses={me.bonus_amounts} goalReached={goalReached} />
            ) : (
              <p className="text-sm text-gray-500 text-center py-4">No bonus target for this day.</p>
            )}
          </div>

          <div className="bg-white rounded-xl overflow-hidden">
            <p className="px-4 pt-3 pb-2 text-sm font-semibold text-gray-900">Days so far</p>
            {me.days.length === 0 && <p className="px-4 pb-4 text-sm text-gray-400">The event has not started yet.</p>}
            <div className="divide-y divide-gray-100">
              {[...me.days].reverse().map((d) => {
                const active = d.day === day
                return (
                  <button key={d.day} onClick={() => pick(d.day)}
                    className={cn('w-full grid grid-cols-[1fr_auto_auto] gap-x-3 items-center px-4 py-3 text-left', active ? 'bg-green-50' : 'active:bg-gray-50')}>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-gray-900">{dayLabel(d.day)}{d.day === today ? ' · today' : ''}</span>
                      <span className="block text-xs text-gray-500 tabular-nums">{d.tiers ? `Tier ${d.tier} reached` : 'No target'}</span>
                    </span>
                    <span className="text-right text-sm font-bold text-gray-900 tabular-nums whitespace-nowrap">{fmtRM(d.sales)}</span>
                    <span className="text-right text-sm tabular-nums whitespace-nowrap min-w-[4.5rem]">
                      {d.bonus > 0 ? (
                        <>
                          <span className="block font-bold text-gray-900">RM{d.bonus}</span>
                          <span className={cn('block text-[10px] font-semibold', goalReached ? 'text-[#008060]' : 'text-amber-700')}>{goalReached ? 'Unlocked' : 'Pending'}</span>
                        </>
                      ) : <span className="text-gray-400">—</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="bg-white rounded-xl overflow-hidden">
            <p className="px-4 pt-3 pb-2 text-sm font-semibold text-gray-900">Today&apos;s sales ({sales?.sales.filter((s) => !s.voided).length ?? 0})</p>
            {!sales ? <p className="px-4 pb-4 text-sm text-gray-400">Loading…</p> : sales.sales.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-gray-400">No sales yet today</p>
            ) : (
              <div className="divide-y divide-gray-100">
                {sales.sales.map((s) => (
                  <div key={s.id}>
                    <button onClick={() => setOpenSale(openSale === s.id ? null : s.id)} className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left">
                      <div className="min-w-0">
                        <p className={cn('text-sm font-semibold text-gray-900', s.voided && 'line-through text-gray-400')}>#{s.sale_no} · {PAY_LABEL[s.payment_method]}{s.voided ? ' · voided' : ''}</p>
                        <p className="text-xs text-gray-400">{timeMY(s.created_at)} · {pairsLabel(s.items.reduce((a, i) => a + (i.is_pair ? i.qty : 0), 0))}{s.discount_label ? ` · ${s.discount_label}` : ''}</p>
                      </div>
                      <span className={cn('shrink-0 font-semibold tabular-nums', s.voided && 'line-through text-gray-400')}>{rm(s.total)}</span>
                    </button>
                    {openSale === s.id && (
                      <div className="px-4 pb-3 space-y-1">
                        {s.items.map((i, k) => (
                          <div key={k} className="flex justify-between gap-3 text-xs text-gray-600"><span className="min-w-0">{i.qty} × {splitName(i.name).title}</span><span className="shrink-0 tabular-nums">{rm(i.qty * i.unit_price)}</span></div>
                        ))}
                        {s.discount_amount > 0 && <div className="flex justify-between gap-3 text-xs text-[#008060]"><span className="min-w-0">{s.discount_label}</span><span className="shrink-0 tabular-nums">−{rm(s.discount_amount)}</span></div>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </FullScreen>
  )
}

// ── Team leaderboard ──────────────────────────────────────────────────────

function TeamScreen({ base, refreshKey, onBack }: { base: string; refreshKey: number; onBack: () => void }) {
  const [scope, setScope] = useState<'today' | 'all'>('today')
  const [team, setTeam] = useState<TeamData | null>(null)

  useEffect(() => {
    api<TeamData>(`${base}/team?scope=${scope}`).then((r) => { if (r.ok) setTeam(r.body); else toast.error(r.body.error ?? 'Could not load') })
  }, [base, scope, refreshKey])

  return (
    <FullScreen title="🏆 Team" onBack={onBack}>
      {!team ? <p className="text-center text-sm text-gray-400 py-10">Loading…</p> : (
        <div className="p-3 space-y-3">
          <TeamGoalLine goal={team.team_goal} />
          <div className="flex gap-2">
            {([['today', 'Today'], ['all', 'Whole event']] as const).map(([k, label]) => (
              <button key={k} onClick={() => setScope(k)}
                className={cn('h-9 px-4 rounded-full text-sm font-medium border', scope === k ? 'bg-gray-900 text-white border-gray-900' : 'bg-white border-gray-200 text-gray-700')}>
                {label}
              </button>
            ))}
          </div>
          <TotalCard label={`Team total · ${scope === 'today' ? 'Today' : 'Whole event'}`} total={team.team_total} />
          <div className="bg-white rounded-xl overflow-x-auto">
            {team.rows.length === 0 ? <p className="text-center text-sm text-gray-400 py-10">No sales yet</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-[11px] text-gray-500 border-b border-gray-100">
                  <th className="py-2 px-2 text-left font-medium w-8">#</th>
                  <th className="py-2 px-2 text-left font-medium">Name</th>
                  <th className="py-2 px-2 text-right font-medium">Sales</th>
                  <th className="py-2 px-2 text-right font-medium">Days</th>
                  <th className="py-2 px-2 text-right font-medium">Avg / day</th>
                </tr></thead>
                <tbody>
                  {team.rows.map((r) => (
                    <tr key={r.staff_id} className={cn('border-b border-gray-50', r.staff_id === team.me_id && 'bg-green-50 font-semibold')}>
                      <td className="py-2.5 px-2 tabular-nums text-gray-500">{r.rank}</td>
                      <td className="py-2.5 px-2 text-gray-900 [overflow-wrap:anywhere]">{r.name}{r.staff_id === team.me_id ? <span className="text-[10px] text-[#008060]"> (you)</span> : null}</td>
                      <td className="py-2.5 px-2 text-right font-semibold tabular-nums whitespace-nowrap">{fmtRM(r.sales)}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums">{r.days}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap">{fmtRM(r.average)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </FullScreen>
  )
}

const pairsLabel = (n: number) => `${n} pair${n === 1 ? '' : 's'}`

/** "RM1234.50" with a smaller "RM" so amounts fit narrow tiles. Never truncated. */
function Money({ value }: { value: string }) {
  const m = value.match(/^(−?)RM(.*)$/)
  if (!m) return <>{value}</>
  return <>{m[1]}<span className="text-[0.7em] font-semibold mr-px">RM</span>{m[2]}</>
}

/** Small stat box. Values wrap rather than being cut off with "…". */
function Tile({ label, value, money }: { label: string; value: string; money?: boolean }) {
  return (
    <div className="bg-white rounded-xl px-2.5 py-2.5 min-w-0">
      <p className="text-[11px] text-gray-500 leading-tight">{label}</p>
      <p className="mt-0.5 text-[15px] leading-tight font-bold text-gray-900 tabular-nums [overflow-wrap:anywhere]">
        {money ? <Money value={value} /> : value}
      </p>
    </div>
  )
}

/** Full-width total. With a breakdown it taps open to show Cash / Card / QR. */
function TotalCard({ label, total, breakdown }: { label: string; total: number; breakdown?: { label: string; total: number; count: number }[] }) {
  const [open, setOpen] = useState(false)
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-gray-500">{label}</p>
        {breakdown && (
          <span className="shrink-0 flex items-center gap-0.5 text-[11px] text-gray-400">
            {open ? 'Hide breakdown' : 'Tap for breakdown'}
            <ChevronDown className={cn('w-4 h-4 transition-transform', open && 'rotate-180')} />
          </span>
        )}
      </div>
      <p className="mt-1 text-3xl font-extrabold text-gray-900 tabular-nums [overflow-wrap:anywhere]">{rm(total)}</p>
      {breakdown && open && (
        <div className="mt-3 pt-3 border-t border-gray-100 space-y-1.5">
          {breakdown.map((b) => (
            <div key={b.label} className="flex justify-between gap-3 text-sm">
              <span className="text-gray-600">{b.label} <span className="text-gray-400">· {b.count} sale{b.count === 1 ? '' : 's'}</span></span>
              <span className="shrink-0 font-semibold text-gray-900 tabular-nums">{rm(b.total)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
  if (!breakdown) return <div className="bg-white rounded-xl px-4 py-3.5">{body}</div>
  return (
    <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
      className="w-full text-left bg-white rounded-xl px-4 py-3.5 active:bg-gray-50">
      {body}
    </button>
  )
}
