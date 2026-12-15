'use client'

// Shared pieces for the Central Market phone: layout shells, the PIN keypad, photos
// (cached blobs via PhotoContext), category colour codes and money input helpers.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, Delete, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatRm } from '@/lib/cm/money'
import { HelpButton } from '@/components/cm/guide/Guide'

export const rm = formatRm

/** Money typed by a PT: at most two decimals, never rounded. Null if not a valid amount. */
export function parseMoney(text: string): number | null {
  const t = text.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  return Math.round(Number(t) * 100) / 100
}

/** A count typed or tapped: whole numbers 0 to 99999. */
export function parseCount(text: string): number | null {
  const t = text.trim()
  if (!/^\d{1,5}$/.test(t)) return null
  return Number(t)
}

/** "Plain Series - Ankle - Black" → title "Ankle - Black", series "Plain Series". */
export function splitName(name: string) {
  const parts = name.split(' - ')
  return parts.length > 1 ? { title: parts.slice(1).join(' - '), series: parts[0] } : { title: name, series: '' }
}

const CATEGORY: Record<string, { label: string; bar: string }> = {
  ankle: { label: 'Ankle', bar: 'bg-sky-500' },
  half: { label: 'Half', bar: 'bg-amber-500' },
  crew: { label: 'Crew', bar: 'bg-violet-500' },
  no_show: { label: 'No Show', bar: 'bg-rose-500' },
  kids: { label: 'Kids', bar: 'bg-emerald-500' },
  design: { label: 'Design', bar: 'bg-fuchsia-500' },
}
export const CATEGORY_ORDER = ['ankle', 'half', 'crew', 'no_show', 'kids', 'design']

export function categoryLabel(cat: string): string {
  if (!cat) return 'Add-ons and other'
  return CATEGORY[cat]?.label ?? cat.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}
export function categoryBar(cat: string): string {
  return CATEGORY[cat]?.bar ?? 'bg-gray-400'
}
/** Stable sort of categories: the known pairs first in CATEGORY_ORDER, then the rest. */
export function categorySortKey(cat: string): string {
  const i = CATEGORY_ORDER.indexOf(cat)
  return i === -1 ? `z${cat}` : `a${String(i).padStart(2, '0')}`
}

export const timeLabel = (iso: string | number) =>
  new Date(iso).toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' })

export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-white flex flex-col">
      <div className="flex justify-end px-3 pt-2 h-14"><HelpButton /></div>
      <div className="flex-1 flex items-center justify-center px-6 text-center"><div>{children}</div></div>
    </div>
  )
}

export function Banner({ tone, children }: { tone: 'info' | 'warn' | 'bad' | 'ok'; children: ReactNode }) {
  const cls = {
    info: 'bg-sky-50 text-sky-900 border-sky-200',
    warn: 'bg-amber-50 text-amber-900 border-amber-200',
    bad: 'bg-red-50 text-red-800 border-red-200',
    ok: 'bg-green-50 text-green-900 border-green-200',
  }[tone]
  return <div className={cn('rounded-lg border px-3 py-2 text-sm', cls)}>{children}</div>
}

/** True while the device runs test PTs: the TEST MODE banner is on screen. */
export const TestModeContext = createContext(false)

/** Shown at the top of every screen while the device is in test mode. */
export function TestBanner() {
  return (
    <div role="status" className="fixed inset-x-0 top-0 z-[60] h-12 bg-orange-500 text-white flex items-center justify-center text-lg font-bold tracking-wide shadow">
      TEST MODE — nothing is real
    </div>
  )
}

export function FullScreen({ title, onBack, right, children }: { title: string; onBack: () => void; right?: ReactNode; children: ReactNode }) {
  const test = useContext(TestModeContext)
  return (
    <div className={test ? 'fixed inset-x-0 bottom-0 top-12 z-40 bg-gray-100 overflow-y-auto' : 'fixed inset-0 z-40 bg-gray-100 overflow-y-auto'}>
      <div className="sticky top-0 z-10 bg-white border-b border-gray-200 h-14 flex items-center justify-between px-2">
        <button onClick={onBack} className="flex items-center gap-0.5 text-[#008060] font-medium px-2 h-10"><ChevronLeft className="w-5 h-5" /> Back</button>
        <h2 className="text-base font-semibold text-gray-900 truncate px-2">{title}</h2>
        <div className="min-w-[64px] flex items-center justify-end gap-1">{right}<HelpButton /></div>
      </div>
      {children}
    </div>
  )
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-gray-50 rounded-t-2xl max-h-[92dvh] overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="sticky top-0 bg-gray-50 flex items-center justify-between px-4 h-14 border-b border-gray-200">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} className="p-2 -mr-2 text-gray-500" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-3">{children}</div>
      </div>
    </div>
  )
}

/** Photos cached on this device. The map is url → object URL (or the raw URL until cached). */
export const PhotoContext = createContext<Record<string, string>>({})

export function TilePhoto({ url, className, emoji = '🧦' }: { url: string | null; className?: string; emoji?: string }) {
  const photos = useContext(PhotoContext)
  const [failed, setFailed] = useState(false)
  const src = url && !failed ? (photos[url] ?? url) : null
  return (
    <div className={cn('bg-gray-50 overflow-hidden flex items-center justify-center', className)}>
      {src
        ? <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className="w-full h-full object-cover" />
        : <span className="text-2xl text-gray-300">{emoji}</span>}
    </div>
  )
}

export function Stepper({ value, onChange, size = 'md' }: { value: number; onChange: (n: number) => void; size?: 'md' | 'lg' }) {
  const btn = size === 'lg' ? 'w-14 h-14' : 'w-11 h-11'
  return (
    <div className="flex items-center gap-2">
      <button type="button" onClick={() => onChange(Math.max(0, value - 1))} className={cn(btn, 'rounded-full border border-gray-300 bg-white text-xl font-semibold active:bg-gray-100')} aria-label="Less">−</button>
      <span className={cn('min-w-[3ch] text-center font-bold tabular-nums', size === 'lg' ? 'text-3xl' : 'text-xl')}>{value}</span>
      <button type="button" onClick={() => onChange(value + 1)} className={cn(btn, 'rounded-full border border-gray-300 bg-white text-xl font-semibold active:bg-gray-100')} aria-label="More">+</button>
    </div>
  )
}

/** A SKU line on a count or refill screen. Only what the PT needs to find it. */
export interface QtyItem { product_id: string; sku: string; name: string; image_url: string | null; category: string }

export function QtyGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl bg-white border border-gray-200 overflow-hidden">
      <h4 className="px-3 py-2 text-xs font-bold uppercase tracking-wide text-gray-500 bg-gray-50 border-b border-gray-200">{title}</h4>
      <div className="divide-y divide-gray-100">{children}</div>
    </section>
  )
}

/**
 * One number per SKU, typed or stepped. `value` is the text in the box: blank means
 * not entered. There is no default and no maximum, so nothing on screen hints at stock.
 */
export function QtyRow({ item, value, onChange, subline, hint }: {
  item: QtyItem
  value: string
  onChange: (next: string) => void
  subline?: ReactNode
  /** Grey text shown only while the box is empty. It is never a value. */
  hint?: string
}) {
  const n = parseCount(value)
  const set = (next: number) => onChange(String(Math.max(0, next)))
  const n2 = splitName(item.name)
  return (
    <div className={cn('flex items-center gap-3 px-3 py-2.5 border-l-4', categoryBar(item.category).replace('bg-', 'border-'))}>
      <TilePhoto url={item.image_url} className="w-14 h-14 rounded-lg shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-gray-900 truncate">{n2.title}</p>
        <p className="text-xs text-gray-400 font-mono truncate">{item.sku}</p>
        {subline && <div className="text-xs text-gray-600 mt-0.5">{subline}</div>}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button type="button" onClick={() => set((n ?? 0) - 1)}
          className="w-11 h-11 rounded-full border border-gray-300 bg-white text-xl font-semibold active:bg-gray-100" aria-label={`Less ${item.sku}`}>−</button>
        <input inputMode="numeric" value={value} placeholder={hint ?? '—'}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 5))}
          aria-label={`Count ${item.sku}`}
          className="w-16 h-11 rounded-lg border border-gray-300 text-center text-xl font-bold tabular-nums placeholder:text-xs placeholder:font-normal placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#008060]" />
        <button type="button" onClick={() => set((n ?? 0) + 1)}
          className="w-11 h-11 rounded-full border border-gray-300 bg-white text-xl font-semibold active:bg-gray-100" aria-label={`More ${item.sku}`}>+</button>
      </div>
    </div>
  )
}

/**
 * PIN pad, the same behaviour as the event POS: four digits, then onComplete(pin).
 * onComplete returns an error message to show (and clears the PIN), or null when done.
 */
export function PinKeypad({ name, subtitle, onBack, onComplete }: {
  name: string
  subtitle?: string
  onBack: () => void
  onComplete: (pin: string) => Promise<string | null>
}) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submitted = useRef(false)

  useEffect(() => {
    if (pin.length !== 4 || submitted.current) return
    submitted.current = true
    setBusy(true)
    onComplete(pin).then((err) => {
      setBusy(false)
      // On success the parent normally unmounts this pad; keep the guard set so it can't re-submit.
      if (err) {
        submitted.current = false
        setError(err)
        setPin('')
      }
    })
  }, [pin, onComplete])

  const press = (k: string) => { if (busy) return; setError(null); setPin((p) => (p.length < 4 ? p + k : p)) }
  return (
    <div className="min-h-[100dvh] bg-white flex flex-col px-6 pt-4 pb-8">
      <div className="flex items-center justify-between h-10">
        <button onClick={onBack} className="flex items-center gap-0.5 text-[#008060] font-medium h-10"><ChevronLeft className="w-5 h-5" /> Back</button>
        <HelpButton />
      </div>
      <div className="flex-1 flex flex-col items-center justify-center">
        <span className="w-14 h-14 rounded-full bg-[#008060] text-white text-xl font-bold flex items-center justify-center">{name.slice(0, 1).toUpperCase()}</span>
        <p className="mt-3 text-lg font-semibold text-gray-900">{name}</p>
        <p className="text-sm text-gray-500">{subtitle ?? 'Enter your 4-digit PIN'}</p>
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

/** Wake Lock while the QR is on screen (the same code as the event POS). Failures are ignored. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active) return
    type Lock = { release: () => Promise<void> }
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Lock> } }).wakeLock
    if (!wl) return
    let lock: Lock | null = null
    let alive = true
    const acquire = () => {
      wl.request('screen').then((l) => { if (alive) lock = l; else l.release().catch(() => {}) }).catch(() => {})
    }
    const onVis = () => { if (document.visibilityState === 'visible') acquire() }
    acquire()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVis)
      lock?.release().catch(() => {})
    }
  }, [active])
}

/** Zones grouped by category in the same order as the rest of the phone, SKUs sorted within. */
export function groupByCategory<T extends { category: string; sku: string }>(list: T[]): [string, T[]][] {
  const m = new Map<string, T[]>()
  for (const z of list) m.set(z.category, [...(m.get(z.category) ?? []), z])
  return [...m.entries()]
    .sort(([a], [b]) => categorySortKey(a).localeCompare(categorySortKey(b)))
    .map(([cat, items]) => [cat, [...items].sort((a, b) => a.sku.localeCompare(b.sku))])
}
