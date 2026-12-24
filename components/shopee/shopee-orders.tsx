'use client'

// /admin/shopee — Shopee orders, read live from Shopee (read-only). Tabs by status, 15-day windows
// (Older/Newer, back to 90 days), Load more, search (an exact order SN asks Shopee; anything else
// filters the loaded rows only).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ChevronRight, Loader2, Search, Settings, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MAX_STEP, TABS, fmtMyt, fmtRm, looksLikeOrderSn, type ShopeeTab } from '@/lib/shopee/status'
import { MobileCard, MobileCardList, ResponsiveTable } from '@/components/shared/mobile'
import { ErrorBox, StatusChip, TestBanner, api, btnDark, btnLight, input, type ApiError } from './shared'

interface Item { name: string; variation: string | null; sku: string | null; qty: number; price: number | null }
interface Row { order_sn: string; status: string; create_time: number | null; buyer_username: string | null; items: Item[]; total: number | null; currency: string | null; tracking_no: string | null }
interface ListRes { rows: Row[]; nextCursor: string | null; window: { from: number; to: number; step: number; anchor: number } | null; env: string; sellerUrl: string }

const itemsLine = (items: Item[]) => {
  const first = items.slice(0, 2).map((i) => `${i.name}${i.variation ? ` (${i.variation})` : ''} ×${i.qty}`).join(', ')
  return items.length > 2 ? `${first} +${items.length - 2} more` : first || '—'
}

export function ShopeeOrders() {
  const router = useRouter()
  const [tab, setTab] = useState<ShopeeTab>('all')
  const [step, setStep] = useState(0)
  const [anchor, setAnchor] = useState<number | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [win, setWin] = useState<ListRes['window']>(null)
  const [env, setEnv] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [err, setErr] = useState<ApiError | null>(null)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('')
  const [snResult, setSnResult] = useState<{ sn: string; row: Row | null; err: ApiError | null } | null>(null)
  const [searching, setSearching] = useState(false)
  const seq = useRef(0)

  const load = useCallback(async (opts: { tab: ShopeeTab; step: number; anchor: number | null; cursor?: string | null }) => {
    const my = ++seq.current
    const append = !!opts.cursor
    if (append) setMore(true); else { setLoading(true); setRows([]); setCursor(null) }
    const qs = new URLSearchParams({ tab: opts.tab, step: String(opts.step) })
    if (opts.anchor) qs.set('anchor', String(opts.anchor))
    if (opts.cursor) qs.set('cursor', opts.cursor)
    const r = await api<ListRes>(`/api/admin/shopee/orders?${qs}`)
    if (my !== seq.current) return
    setLoading(false); setMore(false)
    if (r.data.env) setEnv(r.data.env)
    if (!r.ok) { setErr(r.data as ApiError); return }
    setErr(null)
    setRows((prev) => (append ? [...prev, ...r.data.rows.filter((x) => !prev.some((p) => p.order_sn === x.order_sn))] : r.data.rows))
    setCursor(r.data.nextCursor)
    setWin(r.data.window)
    if (r.data.window && !opts.anchor) setAnchor(r.data.window.anchor)
  }, [])

  useEffect(() => { void load({ tab: 'all', step: 0, anchor: null }) }, [load])

  const go = (next: { tab?: ShopeeTab; step?: number }) => {
    const t = next.tab ?? tab
    const s = next.step ?? step
    setTab(t); setStep(s); setSnResult(null)
    void load({ tab: t, step: s, anchor })
  }

  const search = async () => {
    const text = q.trim()
    if (!text) { setFilter(''); setSnResult(null); return }
    if (looksLikeOrderSn(text)) {
      setSearching(true)
      const r = await api<ListRes>(`/api/admin/shopee/orders?sn=${encodeURIComponent(text)}`)
      setSearching(false)
      if (r.data.env) setEnv(r.data.env)
      setFilter('')
      setSnResult({ sn: text.toUpperCase(), row: r.ok ? r.data.rows[0] ?? null : null, err: r.ok ? null : (r.data as ApiError) })
      return
    }
    setSnResult(null)
    setFilter(text)
  }
  const clearSearch = () => { setQ(''); setFilter(''); setSnResult(null) }

  const shown = useMemo(() => {
    if (snResult) return snResult.row ? [snResult.row] : []
    const f = filter.toLowerCase()
    if (!f) return rows
    return rows.filter((r) => (r.buyer_username ?? '').toLowerCase().includes(f) || r.items.some((i) => `${i.name} ${i.variation ?? ''} ${i.sku ?? ''}`.toLowerCase().includes(f)))
  }, [rows, filter, snResult])

  const open = (sn: string) => router.push(`/admin/shopee/${encodeURIComponent(sn)}`)

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-6xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold flex-1">Shopee orders</h1>
        <Link href="/admin/shopee/settings" className={btnLight} data-testid="shopee-link-settings"><Settings className="h-4 w-4" /> Settings</Link>
      </div>
      <TestBanner env={env} />
      <p className="text-xs text-gray-500">Read-only: looked up live from Shopee each time. Nothing here changes an order.</p>

      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Status">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} data-testid={`shopee-tab-${t.key}`}
            className={cn(tab === t.key ? btnDark : btnLight)} onClick={() => go({ tab: t.key })}>{t.label}</button>
        ))}
      </div>

      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <input data-testid="shopee-search" className={cn(input, 'flex-1 min-w-[12rem] w-auto')} placeholder="Order SN, buyer username or item" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" data-testid="shopee-search-go" className={btnDark} disabled={searching}>{searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Search</button>
        {(filter || snResult) && <button type="button" data-testid="shopee-search-clear" className={btnLight} onClick={clearSearch}><X className="h-4 w-4" /> Clear</button>}
      </form>
      {filter && !snResult && <p className="text-xs text-gray-600" data-testid="shopee-search-note">Searching the {rows.length} loaded order{rows.length === 1 ? '' : 's'} only ({win ? `${fmtMyt(win.from, false)} – ${fmtMyt(win.to, false)}` : 'this range'}). Type an exact order SN to ask Shopee.</p>}
      {snResult && (snResult.err
        ? <ErrorBox err={snResult.err} onRetry={() => void search()} />
        : <p className="text-xs text-gray-600" data-testid="shopee-search-note">Order {snResult.sn} from Shopee.</p>)}

      {!snResult && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button data-testid="shopee-newer" className={btnLight} disabled={step === 0 || loading} onClick={() => go({ step: step - 1 })}><ChevronLeft className="h-4 w-4" /> Newer</button>
          <span data-testid="shopee-window" className="text-gray-700">Created {win ? `${fmtMyt(win.from, false)} – ${fmtMyt(win.to, false)}` : '…'} (MYT)</span>
          <button data-testid="shopee-older" className={btnLight} disabled={step >= MAX_STEP || loading} onClick={() => go({ step: step + 1 })}>Older <ChevronRight className="h-4 w-4" /></button>
          {step >= MAX_STEP && <span className="text-xs text-gray-500">Shopee keeps 90 days here.</span>}
        </div>
      )}

      {err && !snResult ? <ErrorBox err={err} onRetry={() => void load({ tab, step, anchor })} /> : loading && !snResult ? (
        <div className="flex items-center gap-2 text-sm text-gray-500 p-4"><Loader2 className="h-4 w-4 animate-spin" /> Loading from Shopee…</div>
      ) : shown.length === 0 ? (
        !snResult?.err && <p data-testid="shopee-empty" className="rounded-lg border bg-white p-4 text-sm text-gray-600">{filter ? 'No loaded order matches.' : 'No Shopee orders in this range.'}</p>
      ) : (
        <ResponsiveTable cards={
          <MobileCardList>
            {shown.map((r) => (
              <div key={r.order_sn} data-testid="shopee-card">
                <MobileCard
                  title={<Link href={`/admin/shopee/${encodeURIComponent(r.order_sn)}`} className="tap underline-offset-2 hover:underline" data-testid="shopee-open">{r.order_sn}</Link>}
                  subtitle={`${fmtMyt(r.create_time)} · ${r.buyer_username ?? '—'}`}
                  badge={<StatusChip status={r.status} />}
                  fields={[{ label: 'Total', value: fmtRm(r.total) }, { label: 'Tracking', value: r.tracking_no ?? '—' }]}
                  more={[{ label: 'Items', value: itemsLine(r.items) }]}
                />
              </div>
            ))}
          </MobileCardList>
        }>
          <table className="w-full text-sm bg-white rounded-xl border" data-testid="shopee-table">
            <thead className="bg-gray-50 text-left text-xs text-gray-500">
              <tr><th className="p-2">Order SN</th><th className="p-2">Date (MYT)</th><th className="p-2">Buyer</th><th className="p-2">Status</th><th className="p-2">Items</th><th className="p-2 text-right">Total</th><th className="p-2">Tracking no</th></tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.order_sn} data-testid="shopee-row" className="border-t hover:bg-gray-50 cursor-pointer" onClick={() => open(r.order_sn)}>
                  <td className="p-2 font-mono"><Link href={`/admin/shopee/${encodeURIComponent(r.order_sn)}`} onClick={(e) => e.stopPropagation()} className="inline-flex min-h-10 items-center underline-offset-2 hover:underline" data-testid="shopee-open">{r.order_sn}</Link></td>
                  <td className="p-2 whitespace-nowrap">{fmtMyt(r.create_time)}</td>
                  <td className="p-2">{r.buyer_username ?? '—'}</td>
                  <td className="p-2"><StatusChip status={r.status} /></td>
                  <td className="p-2 max-w-xs">{itemsLine(r.items)}</td>
                  <td className="p-2 text-right whitespace-nowrap">{fmtRm(r.total)}</td>
                  <td className="p-2 font-mono">{r.tracking_no ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResponsiveTable>
      )}

      {!snResult && !err && !loading && (
        <div className="flex flex-wrap items-center gap-2">
          {cursor ? (
            <button data-testid="shopee-load-more" className={btnLight} disabled={more} onClick={() => void load({ tab, step, anchor, cursor })}>{more && <Loader2 className="h-4 w-4 animate-spin" />}Load more</button>
          ) : rows.length > 0 && <span className="text-xs text-gray-500" data-testid="shopee-all-loaded">All {rows.length} order{rows.length === 1 ? '' : 's'} in this range loaded.</span>}
        </div>
      )}
    </div>
  )
}
