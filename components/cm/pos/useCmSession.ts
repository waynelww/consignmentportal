'use client'

// Everything the /cm phone needs: cached session + catalogue, online state, the
// offline queue, and the action submitters. Taps never wait on the network:
// when online and nothing is waiting the server is tried directly (short timeout),
// otherwise the action is written to the queue and sent in order in the background.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NET_EVENT, cmCall } from '@/lib/cm/client-api'
import { cachePut, cacheGet, photoAll, photoPut, queueAll, salesAll, salesDelete, salesPut, type CachedValues } from '@/lib/cm/offline-queue'
import { applySuccess, enqueue, flushQueue, newId, requeue, sendItem, QUEUE_EVENT } from '@/lib/cm/sync'
import { formatRm, fromSen, toSen } from '@/lib/cm/money'
import type { CashBreakdown } from '@/lib/cm/cash-count'
import type {
  CmCartLine, CmCatalog, CmPayment, CmStaff, CmState, EndPayload, LastResult, QueueItem, QueueKind,
  QueuePayload, RefillPayload, SalePayload, SaleRecord, VoidPayload, WriteoffPayload, ExchangePayload,
} from '@/lib/cm/client-types'
import type { HandoverArgs } from './Handover'

export type Outcome =
  | { state: 'done'; data: Record<string, unknown> }
  | { state: 'queued' }
  | { state: 'refused'; message: string }

const DIRECT_TIMEOUT_MS = 8000
const SYNC_TICK_MS = 15000
const PHOTO_WORKERS = 3

export function useCmSession() {
  const [booted, setBooted] = useState(false)
  const [netUp, setNetUp] = useState(true)
  const netRef = useRef(true)
  const [me, setMe] = useState<CmStaff | null>(null)
  const [state, setState] = useState<CmState | null>(null)
  const [catalog, setCatalog] = useState<CmCatalog | null>(null)
  const [staffList, setStaffList] = useState<CmStaff[]>([])
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [sales, setSales] = useState<SaleRecord[]>([])
  const [lastResult, setLastResult] = useState<LastResult | null>(null)
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const [needSignIn, setNeedSignIn] = useState(false)
  const knownPhotos = useRef(new Set<string>())

  const setNet = useCallback((up: boolean) => { netRef.current = up; setNetUp(up) }, [])
  // Storage can be unavailable: a failed read keeps what is on screen rather than crashing.
  const refreshQueue = useCallback(async () => { try { setQueue(await queueAll()) } catch { /* keep last */ } }, [])
  const refreshSales = useCallback(async () => { try { setSales(await salesAll()) } catch { /* keep last */ } }, [])

  const refreshStaff = useCallback(async (): Promise<boolean> => {
    const r = await cmCall<{ staff: CmStaff[] }>('/api/cm/staff')
    if (r.ok) {
      setStaffList(r.data.staff)
      void cachePut('staff', r.data.staff)
      return true
    }
    return false
  }, [])

  const refreshState = useCallback(async (): Promise<boolean> => {
    const r = await cmCall<CmState>('/api/cm/state')
    if (r.ok) {
      setState(r.data)
      setMe(r.data.staff)
      void cachePut('state', r.data)
      void cachePut('me', r.data.staff)
      return true
    }
    if (r.status === 401) {
      setMe(null)
      void cachePut('me', null)
    }
    return false
  }, [])

  const cachePhotos = useCallback(async (urls: string[]) => {
    const todo = [...new Set(urls)].filter((u) => !knownPhotos.current.has(u))
    let next = 0
    const worker = async () => {
      while (next < todo.length) {
        const url = todo[next++]
        try {
          const res = await fetch(url)
          if (!res.ok) continue
          const blob = await res.blob()
          await photoPut(url, blob)
          knownPhotos.current.add(url)
          const objectUrl = URL.createObjectURL(blob)
          setPhotos((p) => ({ ...p, [url]: objectUrl }))
        } catch {
          // No CORS or no connection: the raw URL is used and shows once online.
        }
      }
    }
    await Promise.all(Array.from({ length: PHOTO_WORKERS }, worker))
  }, [])

  const refreshCatalog = useCallback(async (): Promise<boolean> => {
    const r = await cmCall<CmCatalog>('/api/cm/catalog')
    if (r.ok) {
      setCatalog(r.data)
      void cachePut('catalog', r.data)
      const urls = [...r.data.tiles.map((t) => t.image_url), ...r.data.zones.map((z) => z.image_url)]
      void cachePhotos(urls.filter((u): u is string => Boolean(u)))
      return true
    }
    if (r.status === 401) {
      setMe(null)
      void cachePut('me', null)
    }
    return false
  }, [cachePhotos])

  /** Flush the queue; afterwards refresh what the server may have changed. */
  const syncNow = useCallback(async () => {
    const res = await flushQueue()
    await refreshQueue()
    await refreshSales()
    setNeedSignIn(res.result === 'signin')
    if (res.result === 'network') setNet(false)
    if (res.synced > 0) {
      setLastResult((await cacheGet<LastResult>('lastResult')) ?? null)
      await refreshState()
      await refreshCatalog()
    }
  }, [refreshQueue, refreshSales, refreshState, refreshCatalog, setNet])

  // Boot: show the cached till at once, then talk to the server.
  useEffect(() => {
    let cancelled = false
    const onNet = (e: Event) => {
      const up = (e as CustomEvent<{ up: boolean }>).detail.up
      setNet(up)
      if (up) void syncNow()
    }
    const onQueue = () => { void refreshQueue(); void refreshSales() }
    const onOnline = () => { setNet(true); void syncNow() }
    const onOffline = () => setNet(false)
    window.addEventListener(NET_EVENT, onNet)
    window.addEventListener(QUEUE_EVENT, onQueue)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    const tick = window.setInterval(async () => {
      const waiting = (await queueAll()).length
      if (waiting > 0 || !netRef.current) await refreshStaff()
    }, SYNC_TICK_MS)

    ;(async () => {
      // IndexedDB can be unavailable (some private modes): then the till works online only.
      const [cMe, cState, cCatalog, cStaff, cLast] = await Promise.all([
        cacheGet<CachedValues['me']>('me').catch(() => undefined),
        cacheGet<CachedValues['state']>('state').catch(() => undefined),
        cacheGet<CachedValues['catalog']>('catalog').catch(() => undefined),
        cacheGet<CachedValues['staff']>('staff').catch(() => undefined),
        cacheGet<CachedValues['lastResult']>('lastResult').catch(() => undefined),
      ])
      const stored = await photoAll().catch(() => [])
      if (cancelled) return
      const urls: Record<string, string> = {}
      for (const row of stored) {
        knownPhotos.current.add(row.url)
        urls[row.url] = URL.createObjectURL(row.blob)
      }
      setPhotos(urls)
      setMe(cMe ?? null)
      setState(cState ?? null)
      setCatalog(cCatalog ?? null)
      setStaffList(cStaff ?? [])
      setLastResult(cLast ?? null)
      await refreshQueue().catch(() => undefined)
      await refreshSales().catch(() => undefined)
      setBooted(true)

      if (typeof navigator !== 'undefined' && !navigator.onLine) return
      if (await refreshStaff()) {
        if (cMe) {
          await refreshState()
          await refreshCatalog()
        }
      }
      await syncNow().catch(() => undefined)
    })()

    return () => {
      cancelled = true
      window.removeEventListener(NET_EVENT, onNet)
      window.removeEventListener(QUEUE_EVENT, onQueue)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.clearInterval(tick)
    }
  }, [syncNow, refreshQueue, refreshSales, refreshStaff, refreshState, refreshCatalog, setNet])

  // ── Session ────────────────────────────────────────────────────────────
  const signIn = useCallback(async (staffId: string, pin: string): Promise<string | null> => {
    const r = await cmCall<{ ok: boolean; staff: CmStaff }>('/api/cm/login', { method: 'POST', body: { staff_id: staffId, pin } })
    if (!r.ok) return r.error
    setMe(r.data.staff)
    void cachePut('me', r.data.staff)
    await refreshState()
    await refreshCatalog()
    await syncNow()
    return null
  }, [refreshState, refreshCatalog, syncNow])

  /**
   * Remove one PT from the device (a helper leaves the shift; the owner is refused by the
   * server). Returns the server's message, or null when the PT is gone. Needs a connection.
   */
  const logoutPt = useCallback(async (staffId: string): Promise<string | null> => {
    const r = await cmCall<{ ok: boolean }>('/api/cm/logout', { method: 'POST', body: { staff_id: staffId } })
    if (!r.ok) {
      if (r.network) setNet(false)
      return r.error
    }
    await refreshState()
    return null
  }, [refreshState, setNet])

  /** Log out the signed-in PT. Refused while items are waiting: they need this PT's session to send. */
  const signOut = useCallback(async (): Promise<string | null> => {
    if ((await queueAll()).some((q) => q.status === 'pending')) return 'Items from this phone are still waiting to sync. Wait for the connection first.'
    if (!me) return null
    return logoutPt(me.id)
  }, [me, logoutPt])

  // ── Actions ────────────────────────────────────────────────────────────
  /** Direct when online and nothing is waiting, otherwise queued (never blocks on stock). */
  const submit = useCallback(async (kind: QueueKind, payload: QueuePayload, summary: string, extra?: { total?: number; payment?: CmPayment }): Promise<Outcome> => {
    const shiftId = 'shift_id' in payload ? payload.shift_id : null
    // A Xocks Card sale is never queued: its code is checked against the live database at the moment of
    // sale, so it must go straight through or be refused. Nothing is recorded on refusal.
    const cardSale = kind === 'sale' && Boolean((payload as SalePayload).voucher_code)
    const cardRefused: Outcome = { state: 'refused', message: 'A Xocks Card sale needs a connection. Nothing was recorded. Try again when the till is online.' }
    try {
      const waiting = (await queueAll()).some((q) => q.status === 'pending')
      if (cardSale && (waiting || !netRef.current)) return cardRefused
      if (!waiting && netRef.current) {
        const out = await sendItem(kind, payload, DIRECT_TIMEOUT_MS)
        if (out.ok) {
          await applySuccess(kind, payload, out.data).catch(() => undefined)
          return { state: 'done', data: out.data }
        }
        if (out.reason === 'refused') return { state: 'refused', message: out.message }
        if (out.reason === 'network') setNet(false)
      }
      if (cardSale) return cardRefused
      await enqueue(kind, payload, shiftId, summary, extra)
    } catch {
      // Storage failed: nothing was saved, so tell the PT rather than pretend it was.
      return { state: 'refused', message: 'This phone could not save the action. Check the device storage and try again.' }
    }
    await refreshQueue().catch(() => undefined)
    void syncNow()
    return { state: 'queued' }
  }, [refreshQueue, setNet, syncNow])

  const recordSale = useCallback(async (input: {
    clientId: string; shiftId: string; payment: CmPayment; lines: { key: string; name: string; qty: number }[]
    discountId: string | null; voucherCode?: string | null; cashReceived: number | null; total: number
  }): Promise<Outcome> => {
    if (!me) return { state: 'refused', message: 'Sign in with your PIN first.' }
    const lines: CmCartLine[] = input.lines.map(({ key, qty }) => ({ key, qty }))
    const payload: SalePayload = {
      client_id: input.clientId, shift_id: input.shiftId, staff_id: me.id, payment: input.payment, lines,
      discount_id: input.discountId, voucher_code: input.voucherCode ?? null, cash_received: input.cashReceived, offline: false,
    }
    // This device's record of the sale (for the void list). Never blocks the till.
    await salesPut({
      client_id: input.clientId, shiftId: input.shiftId, saleId: null, saleNo: null, total: input.total,
      payment: input.payment, lines: input.lines, createdAt: Date.now(),
    }).catch(() => undefined)
    const count = input.lines.reduce((s, l) => s + l.qty, 0)
    const out = await submit('sale', payload, `Sale ${formatRm(input.total)} · ${input.payment} · ${count} item${count === 1 ? '' : 's'}`, { total: input.total, payment: input.payment })
    if (out.state === 'refused') await salesDelete(input.clientId).catch(() => undefined)
    if (out.state === 'done') void refreshState()
    await refreshSales().catch(() => undefined)
    return out
  }, [me, submit, refreshSales, refreshState])

  const submitRefill = useCallback(async (items: { product_id: string; qty: number }[]): Promise<Outcome> => {
    const shift = state?.open_shift
    if (!shift) return { state: 'refused', message: 'There is no open shift. Start a shift first.' }
    const total = items.reduce((s, i) => s + i.qty, 0)
    if (!me) return { state: 'refused', message: 'Sign in with your PIN first.' }
    const payload: RefillPayload = { client_id: newId(), shift_id: shift.id, staff_id: me.id, items }
    const out = await submit('refill', payload, `Refill ${total} unit${total === 1 ? '' : 's'} (${items.length} SKU${items.length === 1 ? '' : 's'})`)
    if (out.state !== 'refused') void refreshCatalog()
    return out
  }, [me, state, submit, refreshCatalog])

  const submitVoid = useCallback(async (sale: SaleRecord, reason: string): Promise<Outcome> => {
    const shift = state?.open_shift
    if (!shift || !sale.saleId) return { state: 'refused', message: 'Sync this sale first, then void it.' }
    if (!me) return { state: 'refused', message: 'Sign in with your PIN first.' }
    const payload: VoidPayload = { client_id: newId(), shift_id: shift.id, staff_id: me.id, sale_id: sale.saleId, reason }
    const out = await submit('void', payload, `Void ${sale.saleNo ? `#${sale.saleNo}` : 'sale'}: ${reason}`)
    await refreshSales()
    if (out.state === 'done') void refreshState()
    return out
  }, [me, state, submit, refreshSales, refreshState])

  /** Damaged-sock write-off. Queued when offline (photo included); idempotent on client_id. */
  const submitWriteoff = useCallback(async (input: Omit<WriteoffPayload, 'client_id' | 'shift_id' | 'staff_id' | 'offline'> & { sku: string }): Promise<Outcome> => {
    const shift = state?.open_shift
    if (!shift) return { state: 'refused', message: 'There is no open shift. Start a shift first.' }
    if (!me) return { state: 'refused', message: 'Sign in with your PIN first.' }
    const { sku, ...rest } = input
    const payload: WriteoffPayload = { ...rest, client_id: newId(), shift_id: shift.id, staff_id: me.id, offline: false }
    const out = await submit('writeoff', payload, `Damaged sock · ${sku} ×${input.qty} (${input.zone})`)
    if (out.state !== 'refused') void refreshCatalog()
    return out
  }, [me, state, submit, refreshCatalog])

  /** Online exchange. Queued when offline (photo included); idempotent on client_id. */
  const submitExchange = useCallback(async (input: Omit<ExchangePayload, 'client_id' | 'shift_id' | 'staff_id' | 'offline'>): Promise<Outcome> => {
    const shift = state?.open_shift
    if (!shift) return { state: 'refused', message: 'There is no open shift. Start a shift first.' }
    if (!me) return { state: 'refused', message: 'Sign in with your PIN first.' }
    const payload: ExchangePayload = { ...input, client_id: newId(), shift_id: shift.id, staff_id: me.id, offline: false }
    const pairs = input.given.reduce((n, l) => n + l.qty, 0)
    const out = await submit('exchange', payload, `Online exchange · ${input.customer_name} · ${pairs} pair${pairs === 1 ? '' : 's'}`)
    if (out.state !== 'refused') void refreshCatalog()
    return out
  }, [me, state, submit, refreshCatalog])

  /** End of day (no incoming PT): blind DISPLAY and BACK, cash, card. Queued when offline. */
  const submitEnd = useCallback(async (args: {
    display: { product_id: string; counted: number }[]
    back: { product_id: string; counted: number }[]
    cashCounted: number
    cashBreakdown: CashBreakdown
    cardTotal: number
  }): Promise<Outcome> => {
    const shift = state?.open_shift
    if (!shift) return { state: 'refused', message: 'There is no open shift.' }
    const payload: EndPayload = {
      client_id: newId(), shift_id: shift.id, outgoing_staff_id: shift.staff_id,
      incoming_staff_id: null, display: args.display, back: args.back,
      cash_counted: args.cashCounted, cash_breakdown: args.cashBreakdown, card_terminal_total: args.cardTotal,
      flags: [], recounts: [], keep_helper: false,
    }
    const out = await submit('end_shift', payload, `End of day · cash counted ${formatRm(args.cashCounted)}`)
    if (out.state !== 'refused' && state) {
      const next: CmState = { ...state, open_shift: null, handover: { shift_id: shift.id, ended_at: new Date().toISOString() } }
      setState(next)
      void cachePut('state', next)
    }
    if (out.state === 'done') {
      setLastResult((await cacheGet<LastResult>('lastResult')) ?? null)
      void refreshState()
    }
    return out
  }, [state, submit, refreshState])

  /**
   * The handover with an incoming PT. Online only and never queued: the outgoing count,
   * the incoming PT's flags and the recounts are one request. Waits for queued items first
   * so the shift does not close with sales still on this phone.
   */
  const submitHandover = useCallback(async (args: HandoverArgs): Promise<Outcome> => {
    const shift = state?.open_shift
    if (!shift) return { state: 'refused', message: 'There is no open shift.' }
    if (!netRef.current) return { state: 'refused', message: 'Handover needs a connection. Try again when online.' }
    await syncNow()
    if ((await queueAll()).some((q) => q.status === 'pending')) {
      return { state: 'refused', message: 'Items from this phone are still waiting to sync. Wait for them, then hand over.' }
    }
    const payload: EndPayload = {
      client_id: args.clientId, shift_id: shift.id, outgoing_staff_id: shift.staff_id,
      incoming_staff_id: args.incomingStaffId, display: args.display, back: null,
      cash_counted: args.cashCounted, cash_breakdown: args.cashBreakdown, card_terminal_total: args.cardTotal,
      flags: args.flags, recounts: args.recounts, keep_helper: args.keepHelper,
    }
    const r = await cmCall<Record<string, unknown>>('/api/cm/shift/handover', { method: 'POST', timeoutMs: 30000, body: payload })
    if (!r.ok) {
      if (r.network) {
        setNet(false)
        return { state: 'refused', message: 'Handover needs a connection. Try again when online.' }
      }
      return { state: 'refused', message: r.error }
    }
    await applySuccess('end_shift', payload, r.data).catch(() => undefined)
    await refreshState()
    return { state: 'done', data: r.data }
  }, [state, syncNow, refreshState, setNet])

  /** Opens the FIRST shift of the day only. Later shifts start through the handover. */
  const startShift = useCallback(async (body: {
    client_id: string; opening_float: number
  }): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!me) return { ok: false, message: 'Sign in with your PIN first.' }
    if (state?.open_shift) return { ok: false, message: 'A shift is open. Start it with a handover.' }
    if (!state?.first_of_day) return { ok: false, message: 'Today\'s shifts are closed.' }
    if (!netRef.current) return { ok: false, message: 'Starting a shift needs a connection. Try again when online.' }
    await syncNow()
    if ((await queueAll()).some((q) => q.status === 'pending')) {
      return { ok: false, message: 'Items from this phone are still waiting to sync. Wait for them, then start the shift.' }
    }
    const r = await cmCall<{ shift_id: string }>('/api/cm/shift/open', {
      method: 'POST', timeoutMs: 15000,
      body: { client_id: body.client_id, staff_id: me.id, opening_float: body.opening_float },
    })
    if (r.ok) {
      await refreshState()
      return { ok: true }
    }
    if (r.network) {
      setNet(false)
      return { ok: false, message: 'Starting a shift needs a connection. Try again when online.' }
    }
    if (r.status === 401) {
      setMe(null)
      void cachePut('me', null)
      return { ok: false, message: 'Sign in again to start the shift.' }
    }
    return { ok: false, message: r.error }
  }, [me, state, syncNow, refreshState, setNet])

  const retryItem = useCallback(async (id: string) => {
    await requeue(id)
    await syncNow()
  }, [syncNow])

  const dismissLastResult = useCallback(async () => {
    setLastResult(null)
    await cachePut('lastResult', null)
  }, [])

  // ── Derived ────────────────────────────────────────────────────────────
  /** Today's figures from the server plus sales still waiting on this phone. */
  const today = useMemo(() => {
    if (!state) return null
    const t = state.today
    let count = t.sales_count
    let total = toSen(t.total)
    const byPay = { cash: toSen(t.cash), card: toSen(t.card), qr: toSen(t.qr) }
    for (const q of queue) {
      if (q.kind !== 'sale' || q.status !== 'pending') continue
      const amount = toSen(q.total ?? 0)
      count += 1
      total += amount
      byPay[q.payment ?? 'cash'] += amount
    }
    return {
      business_day: t.business_day, sales_count: count, total: fromSen(total),
      cash: fromSen(byPay.cash), card: fromSen(byPay.card), qr: fromSen(byPay.qr), voided_count: t.voided_count,
    }
  }, [state, queue])

  const waiting = queue.filter((q) => q.status === 'pending').length
  const attention = queue.filter((q) => q.status === 'needs_attention').length

  return {
    booted, online: netUp, me, state, catalog, staffList, queue, sales, lastResult, photos, needSignIn,
    today, openShift: state?.open_shift ?? null, waiting, attention,
    signIn, signOut, logoutPt, refreshStaff, recordSale, submitRefill, submitVoid, submitWriteoff, submitExchange, submitEnd, submitHandover, startShift,
    retryItem, dismissLastResult, syncNow,
  }
}

export type CmSession = ReturnType<typeof useCmSession>
