'use client'

// /admin/tiktok — TikTok Shop orders, read live from TikTok (read-only). Tabs by status, 15-day windows
// (Older/Newer, back to 90 days), Load more, search (an exact order id asks TikTok; anything else
// filters the loaded rows only: TikTok's order search has no buyer-name filter).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ChevronRight, Loader2, Search, Settings, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MAX_STEP, TABS, fmtMyt, fmtRm, looksLikeOrderId, type TikTokTab } from '@/lib/tiktok/status'
import { MobileCard, MobileCardList, ResponsiveTable } from '@/components/shared/mobile'
import { ErrorBox, StatusChip, api, btnDark, btnLight, input, type ApiError } from './shared'

interface Item { name: string; variation: string | null; sku: string | null; qty: number; price: number | null }
interface Row { order_id: string; status: string; create_time: number | null; buyer_name: string | null; items: Item[]; total: number | null; currency: string | null; tracking_no: string | null }
interface ListRes { rows: Row[]; nextCursor: string | null; window: { from: number; to: number; step: number; anchor: number } | null; sellerUrl: string }

const itemsLine = (items: Item[]) => {
  const first = items.slice(0, 2).map((i) => `${i.name}${i.variation ? ` (${i.variation})` : ''} ×${i.qty}`).join(', ')
  return items.length > 2 ? `${first} +${items.length - 2} more` : first || '—'
}

export function TikTokOrders() {
  const router = useRouter()
  const [tab, setTab] = useState<TikTokTab>('all')
  const [step, setStep] = useState(0)
  const [anchor, setAnchor] = useState<number | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [win, setWin] = useState<ListRes['window']>(null)
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [err, setErr] = useState<ApiError | null>(null)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('')
  const [idResult, setIdResult] = useState<{ id: string; row: Row | null; err: ApiError | null } | null>(null)
  const [searching, setSearching] = useState(false)
  const seq = useRef(0)

  const load = useCallback(async (opts: { tab: TikTokTab; step: number; anchor: number | null; cursor?: string | null }) => {
    const my = ++seq.current
    const append = !!opts.cursor
    if (append) setMore(true); else { setLoading(true); setRows([]); setCursor(null) }
    const qs = new URLSearchParams({ tab: opts.tab, step: String(opts.step) })
    if (opts.anchor) qs.set('anchor', String(opts.anchor))
    if (opts.cursor) qs.set('cursor', opts.cursor)
    const r = await api<ListRes>(`/api/admin/tiktok/orders?${qs}`)
    if (my !== seq.current) return
    setLoading(false); setMore(false)
    if (!r.ok) { setErr(r.data as ApiError); return }
    setErr(null)
    setRows((prev) => (append ? [...prev, ...r.data.rows.filter((x) => !prev.some((p) => p.order_id === x.order_id))] : r.data.rows))
    setCursor(r.data.nextCursor)
    setWin(r.data.window)
    if (r.data.window && !opts.anchor) setAnchor(r.data.window.anchor)
  }, [])

  useEffect(() => { void load({ tab: 'all', step: 0, anchor: null }) }, [load])

  const go = (next: { tab?: TikTokTab; step?: number }) => {
    const t = next.tab ?? tab
    const s = next.step ?? step
    setTab(t); setStep(s); setIdResult(null)
    void load({ tab: t, step: s, anchor })
  }

  const search = async () => {
    const text = q.trim()
    if (!text) { setFilter(''); setIdResult(null); return }
    if (looksLikeOrderId(text)) {
      setSearching(true)
      const r = await api<ListRes>(`/api/admin/tiktok/orders?id=${encodeURIComponent(text)}`)
      setSearching(false)
      setFilter('')
      setIdResult({ id: text, row: r.ok ? r.data.rows[0] ?? null : null, err: r.ok ? null : (r.data as ApiError) })
      return
    }
    setIdResult(null)
    setFilter(text)
  }
  const clearSearch = () => { setQ(''); setFilter(''); setIdResult(null) }

  const shown = useMemo(() => {
    if (idResult) return idResult.row ? [idResult.row] : []
    const f = filter.toLowerCase()
    if (!f) return rows
    return rows.filter((r) => (r.buyer_name ?? '').toLowerCase().includes(f) || r.items.some((i) => `${i.name} ${i.variation ?? ''} ${i.sku ?? ''}`.toLowerCase().includes(f)))
  }, [rows, filter, idResult])

  const open = (id: string) => router.push(`/admin/tiktok/${encodeURIComponent(id)}`)

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-6xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold flex-1">TikTok orders</h1>
        <Link href="/admin/tiktok/settings" className={btnLight} data-testid="tiktok-link-settings"><Settings className="h-4 w-4" /> Settings</Link>
      </div>
      <p className="text-xs text-gray-500">Live shop · read-only: looked up live from TikTok each time. Nothing here changes an order.</p>

      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Status">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} data-testid={`tiktok-tab-${t.key}`}
            className={cn(tab === t.key ? btnDark : btnLight)} onClick={() => go({ tab: t.key })}>{t.label}</button>
        ))}
      </div>

      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <input data-testid="tiktok-search" className={cn(input, 'flex-1 min-w-[12rem] w-auto')} placeholder="Order id, buyer name or item" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" data-testid="tiktok-search-go" className={btnDark} disabled={searching}>{searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Search</button>
        {(filter || idResult) && <button type="button" data-testid="tiktok-search-clear" className={btnLight} onClick={clearSearch}><X className="h-4 w-4" /> Clear</button>}
      </form>
      {filter && !idResult && <p className="text-xs text-gray-600" data-testid="tiktok-search-note">Searching the {rows.length} loaded order{rows.length === 1 ? '' : 's'} only ({win ? `${fmtMyt(win.from, false)} – ${fmtMyt(win.to, false)}` : 'this range'}). Type an exact order id to ask TikTok (TikTok can't search by buyer name).</p>}
      {idResult && (idResult.err
        ? <ErrorBox err={idResult.err} onRetry={() => void search()} />
        : <p className="text-xs text-gray-600" data-testid="tiktok-search-note">Order {idResult.id} from TikTok.</p>)}

      {!idResult && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button data-testid="tiktok-newer" className={btnLight} disabled={step === 0 || loading} onClick={() => go({ step: step - 1 })}><ChevronLeft className="h-4 w-4" /> Newer</button>
          <span data-testid="tiktok-window" className="text-gray-700">Created {win ? `${fmtMyt(win.from, false)} – ${fmtMyt(win.to, false)}` : '…'} (MYT)</span>
          <button data-testid="tiktok-older" className={btnLight} disabled={step >= MAX_STEP || loading} onClick={() => go({ step: step + 1 })}>Older <ChevronRight className="h-4 w-4" /></button>
          {step >= MAX_STEP && <span className="text-xs text-gray-500">Goes back 90 days here.</span>}
        </div>
      )}

      {err && !idResult ? <ErrorBox err={err} onRetry={() => void load({ tab, step, anchor })} /> : loading && !idResult ? (
        <div className="flex items-center gap-2 text-sm text-gray-500 p-4"><Loader2 className="h-4 w-4 animate-spin" /> Loading from TikTok…</div>
      ) : shown.length === 0 ? (
        !idResult?.err && <p data-testid="tiktok-empty" className="rounded-lg border bg-white p-4 text-sm text-gray-600">{filter ? 'No loaded order matches.' : 'No TikTok orders in this range.'}</p>
      ) : (
        <ResponsiveTable cards={
          <MobileCardList>
            {shown.map((r) => (
              <div key={r.order_id} data-testid="tiktok-card">
                <MobileCard
                  title={<Link href={`/admin/tiktok/${encodeURIComponent(r.order_id)}`} className="tap underline-offset-2 hover:underline" data-testid="tiktok-open">{r.order_id}</Link>}
                  subtitle={`${fmtMyt(r.create_time)} · ${r.buyer_name ?? '—'}`}
                  badge={<StatusChip status={r.status} />}
                  fields={[{ label: 'Total', value: fmtRm(r.total) }, { label: 'Tracking', value: r.tracking_no ?? '—' }]}
                  more={[{ label: 'Items', value: itemsLine(r.items) }]}
                />
              </div>
            ))}
          </MobileCardList>
        }>
          <table className="w-full text-sm bg-white rounded-xl border" data-testid="tiktok-table">
            <thead className="bg-gray-50 text-left text-xs text-gray-500">
              <tr><th className="p-2">Order id</th><th className="p-2">Date (MYT)</th><th className="p-2">Buyer</th><th className="p-2">Status</th><th className="p-2">Items</th><th className="p-2 text-right">Total</th><th className="p-2">Tracking no</th></tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.order_id} data-testid="tiktok-row" className="border-t hover:bg-gray-50 cursor-pointer" onClick={() => open(r.order_id)}>
                  <td className="p-2 font-mono"><Link href={`/admin/tiktok/${encodeURIComponent(r.order_id)}`} onClick={(e) => e.stopPropagation()} className="inline-flex min-h-10 items-center underline-offset-2 hover:underline" data-testid="tiktok-open">{r.order_id}</Link></td>
                  <td className="p-2 whitespace-nowrap">{fmtMyt(r.create_time)}</td>
                  <td className="p-2">{r.buyer_name ?? '—'}</td>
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

      {!idResult && !err && !loading && (
        <div className="flex flex-wrap items-center gap-2">
          {cursor ? (
            <button data-testid="tiktok-load-more" className={btnLight} disabled={more} onClick={() => void load({ tab, step, anchor, cursor })}>{more && <Loader2 className="h-4 w-4 animate-spin" />}Load more</button>
          ) : rows.length > 0 && <span className="text-xs text-gray-500" data-testid="tiktok-all-loaded">All {rows.length} order{rows.length === 1 ? '' : 's'} in this range loaded.</span>}
        </div>
      )}
    </div>
  )
}
