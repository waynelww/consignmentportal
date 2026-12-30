'use client'

// Offline sales: one page, phone first, for /admin/offline-sales. Reads only.
// One big number and its chart, then where, what, when, who and how paid. Tapping a place or a day
// narrows the whole page to it. Rules and sources: lib/offline-sales/facts.ts.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, RefreshCcw, X } from 'lucide-react'
import { cmFetch, ErrorBanner, INPUT } from '@/components/admin/central-market/ui'
import { cn } from '@/lib/utils'
import { addDays } from '@/lib/cm/range'
import { cmBusinessDay } from '@/lib/cm/day'
import { CM_TILL_START } from '@/lib/cm/pt-pay-config'
import type { Payment } from '@/lib/offline-sales/facts'
import { PRESETS, presetRange, type Preset } from '@/lib/offline-sales/periods'
import { ALL_STORES, type OfflineSummary } from '@/lib/offline-sales/summary'
import { Bar, dayLong, dayShort, groupColour, HourChart, PaymentSplit, rangeLabel, rm0, rm2, TimeChart } from './charts'
import { InstallCard } from './InstallCard'

type Data = OfflineSummary & {
  updated_at: string
  shopify_synced_at: string | null
  shopify_from: string | null
  till_live: boolean
  not_linked: { label: string; note: string }[]
}

const REFRESH_MS = 60_000
const PAY_LABEL: Record<Payment, string> = { cash: 'Cash', card: 'Card', qr: 'QR', other: 'Mixed', unknown: '' }
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()
const clockHm = (hm: string) => { const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}` }
const plural = (n: number, one: string) => `${n.toLocaleString('en-MY')} ${one}${n === 1 ? '' : 's'}`

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
      <h2 className="text-base font-semibold text-gray-900">{title}</h2>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
      <div className="mt-3">{children}</div>
    </section>
  )
}

function Fold({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-gray-100 bg-white shadow-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-gray-900 [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="flex items-center gap-2 font-normal text-gray-500">{count}<ChevronDown size={16} className="transition-transform group-open:rotate-180" /></span>
      </summary>
      <div className="border-t border-gray-100 px-4 py-3 text-sm">{children}</div>
    </details>
  )
}

export default function OfflineSales() {
  const [preset, setPreset] = useState<Preset>('7d')
  const [range, setRange] = useState(() => presetRange('7d', cmBusinessDay()))
  const [back, setBack] = useState<{ preset: Preset; range: { from: string; to: string } } | null>(null)
  const [place, setPlace] = useState('')
  const [fromStores, setFromStores] = useState(false)
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const [openType, setOpenType] = useState<string | null>(null)

  const query = `from=${range.from}&to=${range.to}${place ? `&place=${encodeURIComponent(place)}` : ''}`
  useEffect(() => {
    let alive = true
    setLoading(true)
    cmFetch<Data>(`/api/admin/offline-sales?${query}`)
      .then((d) => { if (alive) { setData(d); setError(null) } })
      .catch((e: Error) => { if (alive) setError(navigator.onLine ? e.message : 'No connection. These are the last numbers loaded.') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [query, tick])

  // Live: every minute while the page is on screen, and at once when the app is opened again.
  // A new day moves "Today", "7 days" and so on forward by itself.
  const refresh = useCallback(() => {
    setTick((t) => t + 1)
    setRange((r) => { if (preset === 'custom') return r; const n = presetRange(preset, cmBusinessDay()); return n.from === r.from && n.to === r.to ? r : n })
  }, [preset])
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') refresh() }
    const t = setInterval(onShow, REFRESH_MS)
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [refresh])

  // Shopify days hold no payment type in XCMS: read it from Shopify, after the page is up.
  const [shopPay, setShopPay] = useState<{ query: string; payments: Data['payments'] } | null>(null)
  const needPay = data != null && !loading && data.payments.unknown > 0 && shopPay?.query !== query
  useEffect(() => {
    if (!needPay) return
    let alive = true
    cmFetch<{ payments: Data['payments'] }>(`/api/admin/offline-sales/payments?${query}`)
      .then((r) => { if (alive) setShopPay({ query, payments: r.payments }) })
      .catch(() => { /* the split keeps "Not recorded" */ })
    return () => { alive = false }
  }, [needPay, query])
  const payments = shopPay?.query === query ? shopPay.payments : data?.payments

  const choose = (p: Preset) => { setBack(null); setPreset(p); if (p !== 'custom') setRange(presetRange(p, cmBusinessDay())) }
  const openRange = (from: string, to: string) => { setBack({ preset, range }); setPreset('custom'); setRange({ from, to }); document.querySelector('main')?.scrollTo({ top: 0 }) }
  const openPlace = (key: string) => { setFromStores(place === ALL_STORES); setPlace(key); setOpenType(null); document.querySelector('main')?.scrollTo({ top: 0 }) }

  const change = useMemo(() => {
    if (!data || data.prev_rm <= 0) return null
    const pct = Math.round(((data.rm - data.prev_rm) / data.prev_rm) * 100)
    return { pct, up: data.rm >= data.prev_rm }
  }, [data])

  const maxPlace = data ? Math.max(0, ...data.places.map((p) => Math.max(p.rm, p.target ?? 0))) : 0
  const maxType = data ? Math.max(0, ...data.types.map((t) => t.rm)) : 0
  const maxStaff = data ? Math.max(0, ...data.staff.map((s) => s.rm)) : 0
  const oldShopify = data?.shopify_synced_at ? Date.now() - Date.parse(data.shopify_synced_at) > 24 * 3600_000 : true
  const showPlaces = place === '' || place === ALL_STORES

  return (
    <div className="mx-auto max-w-5xl space-y-3 pb-20 sm:space-y-4">
      <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]" role="group" aria-label="Period">
        {PRESETS.map((p) => (
          <button key={p.key} type="button" aria-pressed={preset === p.key} onClick={() => choose(p.key)}
            className={cn('shrink-0 rounded-full px-4 text-sm font-medium', preset === p.key ? 'bg-[#0A0A0A] text-white' : 'border border-gray-200 bg-white text-gray-700')}>
            {p.label}
          </button>
        ))}
      </div>

      {preset === 'custom' && (
        <div className="flex flex-wrap items-center gap-2">
          {back && <button type="button" onClick={() => { setPreset(back.preset); setRange(back.range); setBack(null) }} className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700"><ChevronLeft size={16} />Back</button>}
          <input aria-label="From" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} className={cn(INPUT, 'min-w-0 flex-1')} />
          <input aria-label="To" type="date" value={range.to} min={range.from} max={cmBusinessDay()} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} className={cn(INPUT, 'min-w-0 flex-1')} />
        </div>
      )}

      {place && (
        <button type="button" onClick={() => { setPlace(fromStores && place !== ALL_STORES ? ALL_STORES : ''); setFromStores(false) }}
          className="inline-flex max-w-full items-center gap-2 rounded-full bg-[#FFD700] px-4 text-sm font-semibold text-[#0A0A0A]">
          <span className="truncate">Only {data?.scope === place ? data.scope_label : '…'}</span><X size={16} className="shrink-0" aria-label="Show everything" />
        </button>
      )}

      <ErrorBanner message={error} />
      {!data && loading && <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-56 animate-pulse rounded-xl bg-gray-200/70" />)}</div>}

      {data && (
        <div className={cn('space-y-3 transition-opacity sm:space-y-4', loading && (data.scope !== place || data.from !== range.from || data.to !== range.to) && 'opacity-50')}>
          <section className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-gray-600">{data.scope_label}, {rangeLabel(data.from, data.to)}</p>
                <p data-testid="total" className="mt-1 text-4xl font-bold tracking-tight text-gray-900">{rm0(data.rm)}</p>
              </div>
              <button type="button" onClick={refresh} aria-label="Refresh" className="flex h-10 items-center gap-1.5 whitespace-nowrap text-xs text-gray-500">
                <RefreshCcw size={14} className={cn(loading && 'animate-spin')} />{clock(data.updated_at)}
              </button>
            </div>
            <p className="mt-1 text-sm text-gray-600">{plural(data.sales, 'sale')}, {plural(data.pairs, 'pair')}{data.today_rm != null && <>. <b className="text-gray-900">{rm0(data.today_rm)} today</b></>}</p>
            <p className="mt-1 flex flex-wrap items-center gap-1 text-sm">
              {change
                ? <><span className={cn('inline-flex items-center gap-0.5 font-semibold', change.pct === 0 ? 'text-gray-700' : change.up ? 'text-emerald-700' : 'text-red-700')}>{change.pct === 0 ? 'About the same' : <>{change.up ? <ArrowUp size={14} /> : <ArrowDown size={14} />}{change.up ? 'Up' : 'Down'} {Math.abs(change.pct)}%</>}</span>
                  <span className="text-gray-500">{change.pct === 0 ? 'as' : 'from'} {rm0(data.prev_rm)}, {rangeLabel(data.prev_from, data.prev_to)}{data.until ? ` (up to ${clockHm(data.until)})` : ''}</span></>
                : <span className="text-gray-500">No sales to compare with in {rangeLabel(data.prev_from, data.prev_to)}</span>}
            </p>
            {data.target != null && (
              <div className="mt-3 text-sm text-gray-600">{Math.round((data.rm / data.target) * 100)}% of the {rm0(data.target)} event target<Bar value={data.rm} max={Math.max(data.rm, data.target)} colour="#0A0A0A" mark={data.target} /></div>
            )}
            {data.chart.length > 1 && <div className="mt-3 border-t border-gray-100 pt-2"><TimeChart data={data.chart} bucket={data.bucket} onOpen={openRange} /></div>}
          </section>

          {data.not_counted.some((x) => x.reason === 'shopify_after_till') && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {data.not_counted.filter((x) => x.reason === 'shopify_after_till').map((x) => (
                <p key={x.label}><b>{x.label}: {rm2(x.rm)} was rung on Shopify after the move to XCMS</b> ({plural(x.count, 'sale')}). It isn&apos;t in the total, in case it was rung twice.</p>
              ))}
            </div>
          )}

          <div className="grid gap-3 sm:gap-4 lg:grid-cols-2 lg:items-start">
            {showPlaces && data.places.length > 0 && (
              <Section title={place === ALL_STORES ? 'Stores' : 'Where it sold'} sub="Tap one to see only that place">
                <ul className="divide-y divide-gray-100">
                  {data.places.map((p) => (
                    <li key={p.key}>
                      <button type="button" onClick={() => openPlace(p.key)} className="block w-full py-2.5 text-left">
                        <span className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate font-medium text-gray-900">{p.label}{p.places != null && <span className="font-normal text-gray-500"> ({p.places})</span>}</span>
                          <span className="inline-flex shrink-0 items-center gap-1 font-semibold tabular-nums text-gray-900">{rm0(p.rm)}<ChevronRight size={14} className="text-gray-400" /></span>
                        </span>
                        <Bar value={p.rm} max={maxPlace} colour={groupColour(p.group)} mark={p.target} />
                        <span className="mt-1 block text-xs text-gray-500">
                          {plural(p.sales, 'sale')}, {plural(p.pairs, 'pair')}. {p.prev_rm > 0 ? `Before: ${rm0(p.prev_rm)}` : 'Nothing in the period before'}
                          {p.target != null && `. Target ${rm0(p.target)}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            {data.types.length > 0 && (
              <Section title="What sold" sub="Tap a type to see its colours">
                <ul className="divide-y divide-gray-100">
                  {data.types.map((t) => {
                    const open = openType === t.key
                    return (
                      <li key={t.key}>
                        <button type="button" aria-expanded={open} onClick={() => setOpenType(open ? null : t.key)} className="block w-full py-2.5 text-left">
                          <span className="flex items-baseline justify-between gap-3 text-sm">
                            <span className="font-medium text-gray-900">{t.label} <span className="font-normal text-gray-500">{t.qty.toLocaleString('en-MY')} sold</span></span>
                            <span className="inline-flex shrink-0 items-center gap-1 font-semibold tabular-nums text-gray-900">{rm0(t.rm)}<ChevronDown size={14} className={cn('text-gray-400 transition-transform', open && 'rotate-180')} /></span>
                          </span>
                          <Bar value={t.rm} max={maxType} colour="#257de0" />
                        </button>
                        {open && (
                          <ul className="pb-3">
                            {t.colours.map((c) => (
                              <li key={c.key} className="flex items-center gap-3 py-1.5 text-sm">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                {c.image ? <img src={c.image} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-md bg-gray-100 object-cover" /> : <span className="h-9 w-9 shrink-0 rounded-md bg-gray-100" />}
                                <span className="min-w-0 flex-1 truncate text-gray-800">{c.colour}{c.sku && <span className="text-gray-500"> {c.sku}</span>}</span>
                                <span className="shrink-0 tabular-nums text-gray-500">{c.qty}</span>
                                <span className="w-20 shrink-0 text-right tabular-nums text-gray-900">{rm0(c.rm)}</span>
                              </li>
                            ))}
                            {t.more > 0 && <li className="pt-1 text-xs text-gray-500">and {plural(t.more, 'more')} below these</li>}
                          </ul>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </Section>
            )}

            <Section title="When it sells" sub={data.untimed_rm > 0 ? 'By hour. Store sales have no time, so they are left out.' : 'By hour'}>
              <HourChart key={query} hours={data.hours} />
            </Section>

            {data.staff.length > 0 && (
              <Section title="Who sold it" sub={data.no_staff_rm > 0 ? `${rm0(data.no_staff_rm)} has no name: stores and Shopify don't record who sold.` : undefined}>
                <ul className="divide-y divide-gray-100">
                  {data.staff.map((s) => (
                    <li key={s.id} className="py-2.5">
                      <span className="flex items-baseline justify-between gap-3 text-sm"><span className="min-w-0 truncate font-medium text-gray-900">{s.name}</span><span className="font-semibold tabular-nums text-gray-900">{rm0(s.rm)}</span></span>
                      <Bar value={s.rm} max={maxStaff} colour="#257de0" />
                      <span className="mt-1 block text-xs text-gray-500">{plural(s.sales, 'sale')} over {plural(s.days, 'day')}, {rm0(s.rm / Math.max(1, s.sales))} a sale{place === '' && `. ${s.places.join(', ')}`}</span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            <Section title="How they paid">{payments && <PaymentSplit payments={payments} />}</Section>
          </div>

          <Fold title="Latest sales" count={data.recent.length ? String(data.recent.length) : 'None'}>
            <ul className="divide-y divide-gray-100">
              {data.recent.map((r) => (
                <li key={r.id} className="py-2">
                  <span className="flex justify-between gap-3"><span className="text-gray-900">{dayLong(r.day)}{r.at && `, ${clock(r.at)}`}</span><span className="font-semibold tabular-nums text-gray-900">{rm2(r.rm)}</span></span>
                  <span className="block text-xs text-gray-600">{r.items || 'No items recorded'}</span>
                  <span className="block text-xs text-gray-500">{[r.label, r.staff, PAY_LABEL[r.payment], r.ref].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
              {data.recent.length === 0 && <li className="text-gray-500">No sales in these dates.</li>}
            </ul>
          </Fold>

          <Fold title="Refunds, cancelled sales and exchanges" count={String(data.issues.length + data.exchanges.count)}>
            {data.exchanges.count > 0 && <p className="mb-2 text-gray-700">{plural(data.exchanges.count, 'online exchange')} at Central Market, {plural(data.exchanges.pairs, 'pair')} given. No money changes hands.</p>}
            <ul className="divide-y divide-gray-100">
              {data.issues.map((i) => (
                <li key={`${i.kind}${i.ref}${i.at}`} className="py-2">
                  <span className="flex justify-between gap-3"><span className="text-gray-900">{i.kind === 'void' ? 'Cancelled' : 'Refunded'}, {dayLong(i.day)}</span><span className="font-semibold tabular-nums text-gray-900">{rm2(i.rm)}</span></span>
                  <span className="block text-xs text-gray-500">{[i.label, i.ref, i.note].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
            </ul>
            {data.issues.length + data.exchanges.count === 0 && <p className="text-gray-500">None in these dates.</p>}
          </Fold>

          <Fold title="What is not in here yet" count={String(data.not_linked.length)}>
            <ul className="space-y-2">{data.not_linked.map((x) => <li key={x.label}><b className="text-gray-900">{x.label}.</b> <span className="text-gray-600">{x.note}</span></li>)}</ul>
          </Fold>

          <Fold title="How this is counted">
            <ul className="space-y-2 text-gray-600">
              <li><b className="text-gray-900">Central Market:</b> Shopify until {dayShort(addDays(CM_TILL_START, -1))}, the XCMS till from {dayShort(CM_TILL_START)}{data.till_live ? '' : ' (the till is not live yet)'}. Only one of the two counts on any day.</li>
              <li><b className="text-gray-900">Events:</b> the XCMS event till, or Shopify on days an event had no XCMS sales.</li>
              <li><b className="text-gray-900">Stores:</b> what shoppers paid, on the date the store keyed in. The store&apos;s commission is still inside.</li>
              <li><b className="text-gray-900">Amounts:</b> after discounts, less refunds. Cancelled and practice sales are left out.</li>
              <li><b className="text-gray-900">Shopify copy:</b> {data.shopify_synced_at ? `last read ${dayShort(new Date(Date.parse(data.shopify_synced_at) + 8 * 3600_000).toISOString().slice(0, 10))}, ${clock(data.shopify_synced_at)}` : 'never read'}{data.shopify_from ? `, from ${dayShort(data.shopify_from)} ${data.shopify_from.slice(0, 4)} on` : ''}.{oldShopify ? ' That is over a day old, so Shopify sales may be missing.' : ''}</li>
            </ul>
          </Fold>

          <InstallCard />
        </div>
      )}
    </div>
  )
}
