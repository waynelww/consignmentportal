'use client'

// The Settings tabs for a kiosk (Central Market, Sunway Pyramid; the URL picks it). Staff/PINs
// and discounts are shared by every kiosk. Each tab loads its own data and reports every failure
// from the API in a banner or toast.
import { useMemo, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { TillLinkCard } from '@/components/admin/central-market/till-link-card'
import { Copy, KeyRound, Pencil } from 'lucide-react'
import {
  BTN, BTN_DARK, BTN_LINE, Badge, Card, CsvLink, Empty, ErrorBanner, INPUT, TABLE_WRAP, TD, TH, cmFetch, fmtTime, rm, useAdminKiosk, useCmData,
} from './ui'
import { StockListPanel, type StockListLineIn } from '@/components/stock/StockListReader'
import { tillPath } from '@/lib/cm/kiosks'
import { DISCOUNT_PARAM_FIELDS, DISCOUNT_TYPES, type CmDiscountType } from '@/lib/cm/discount-rules'
import { buildPinMessage, whatsappDigits, whatsappPinUrl } from '@/lib/cm/pin-message'
import { cn } from '@/lib/utils'
import { ResponsiveTable } from '@/components/shared/mobile'

// ─── Opening count ──────────────────────────────────────────────────────────

interface OpeningRow {
  product_id: string; sku: string; name: string; category: string; group: string; on_list: boolean
  xcms_qty: number; display: number; back: number
  pt_display: number | null; pt_back: number | null; counted_by: string | null; counted_at: string | null
  prev_display: number | null; prev_back: number | null; prev_total: number | null; difference: number | null
}
interface OpeningData {
  live: boolean
  baseline_at: string | null
  confirmed: { at: string; by_name: string | null } | null
  draft: { counted: number; total: number; started: boolean; last_saved_at: string | null; by: { name: string; skus: number }[] }
  rows: OpeningRow[]
}

export function OpeningTab() {
  const kiosk = useAdminKiosk()
  const { data, error, loading, reload } = useCmData<OpeningData>('/api/admin/cm/opening')
  const [draft, setDraft] = useState<Record<string, { display: string; back: string }>>({})
  const [busy, setBusy] = useState(false)
  const [onlyDiff, setOnlyDiff] = useState(false)

  if (loading && !data) return <div className="h-40 bg-gray-100 animate-pulse rounded-lg" />
  if (!data) return <ErrorBanner message={error ?? 'Could not load the opening count'} />

  const onList = data.rows.filter((r) => r.on_list)
  // Admin boxes start from what the PTs typed on the till; the admin can change them.
  const valueOf = (r: OpeningRow, key: 'display' | 'back') =>
    draft[r.product_id]?.[key] ?? (key === 'display' ? (r.pt_display ?? '') : (r.pt_back ?? '')).toString()
  const filled = onList.filter((r) => valueOf(r, 'display').trim() !== '' && valueOf(r, 'back').trim() !== '').length
  const allFilled = onList.length > 0 && filled === onList.length

  function set(r: OpeningRow, key: 'display' | 'back', value: string) {
    setDraft((prev) => {
      const cur = prev[r.product_id] ?? { display: valueOf(r, 'display'), back: valueOf(r, 'back') }
      return { ...prev, [r.product_id]: { ...cur, [key]: value } }
    })
  }

  async function confirm() {
    const rows = onList.map((r) => ({ product_id: r.product_id, display: Number(valueOf(r, 'display')), back: Number(valueOf(r, 'back')) }))
    if (rows.some((r) => !Number.isInteger(r.display) || !Number.isInteger(r.back) || r.display < 0 || r.back < 0)) {
      toast.error('Every count must be a whole number, 0 or more')
      return
    }
    if (!window.confirm(`Confirm the go-live opening count for ${rows.length} SKUs?\n\nThis runs ONCE. After it, PTs can sell and this count cannot be changed here.`)) return
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/opening', { method: 'POST', body: JSON.stringify({ rows }) })
      toast.success(`Opening count confirmed. ${kiosk.name} is live.`)
      setDraft({})
      reload()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (data.live) {
    const confirmed = data.rows.filter((r) => r.prev_total != null)
    const shown = onlyDiff ? confirmed.filter((r) => (r.difference ?? 0) !== 0) : confirmed
    const diffs = confirmed.filter((r) => (r.difference ?? 0) !== 0).length
    return (
      <div className="space-y-4">
        <ErrorBanner message={error} />
        <div data-testid="opening-confirmed" className="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm px-4 py-3">
          Go-live opening count confirmed {fmtTime(data.baseline_at)}{data.confirmed?.by_name ? ` by ${data.confirmed.by_name}` : ''}. {kiosk.name} is live.
          Changes now go through Stock → Manual adjustment.
        </div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-sm font-semibold text-gray-900">Opening count vs previous XCMS qty</p>
            <p className="text-xs text-gray-500">Admins only. The difference is the &lsquo;opening&rsquo; adjustment. {diffs} of {confirmed.length} SKUs changed.</p>
          </div>
          <div className="flex gap-2 items-center">
            <label className="text-xs text-gray-600 flex items-center gap-1.5 min-h-[40px]">
              <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} data-testid="opening-only-diff" /> Only differences
            </label>
            <CsvLink href="/api/admin/cm/opening?format=csv" />
          </div>
        </div>
        <div className={TABLE_WRAP}>
          <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100" data-testid="opening-vs-table">
            <thead className="bg-gray-50">
              <tr>
                <th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Previous XCMS</th>
                <th className={TH}>Display</th><th className={TH}>Back</th><th className={TH}>Opening total</th><th className={TH}>Difference</th><th className={TH}>Counted by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.map((r) => (
                <tr key={r.product_id}>
                  <td className={TD + ' font-medium'}>{r.sku}</td>
                  <td className={TD}>{r.name}</td>
                  <td className={TD + ' tabular-nums'}>{r.prev_total}</td>
                  <td className={TD + ' tabular-nums'}>{r.pt_display}</td>
                  <td className={TD + ' tabular-nums'}>{r.pt_back}</td>
                  <td className={TD + ' tabular-nums'}>{(r.pt_display ?? 0) + (r.pt_back ?? 0)}</td>
                  <td className={cn(TD, 'tabular-nums font-semibold', (r.difference ?? 0) > 0 ? 'text-emerald-700' : (r.difference ?? 0) < 0 ? 'text-red-700' : 'text-gray-400')}>
                    {(r.difference ?? 0) > 0 ? `+${r.difference}` : r.difference}
                  </td>
                  <td className={TD + ' text-xs text-gray-500'}>{r.counted_by ?? '—'}{r.counted_at ? ` · ${fmtTime(r.counted_at)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table></ResponsiveTable>
        </div>
        {confirmed.length === 0 && <Empty>No per-SKU record for this opening count (it was confirmed before the till count shipped).</Empty>}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} />
      <div className="rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-sm px-4 py-3">
        <p className="font-medium">The PT on duty does this on the till ({tillPath(kiosk.code)}) on the first day.</p>
        <p className="mt-1">They count every listed SKU into Display and Back, blind, then confirm with their PIN. You can also confirm it here, or paste a list below. It runs once.</p>
      </div>

      <OpeningPaste rows={onList} onDone={reload} />

      <div data-testid="opening-draft-progress" className="rounded-lg border border-gray-200 bg-white text-sm px-4 py-3">
        <p className="font-semibold text-gray-900">PT count on the till: {data.draft.counted} of {data.draft.total} counted</p>
        {data.draft.started ? (
          <p className="text-gray-600 mt-1">
            {data.draft.by.length ? data.draft.by.map((b) => `${b.name} (${b.skus})`).join(', ') : 'No SKU finished yet'}
            {data.draft.last_saved_at ? ` · last saved ${fmtTime(data.draft.last_saved_at)}` : ''}
          </p>
        ) : <p className="text-gray-500 mt-1">Not started yet.</p>}
      </div>

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-gray-600">{`Ready to confirm: ${filled} of ${onList.length} listed SKUs`}</p>
        <div className="flex gap-2">
          <CsvLink href="/api/admin/cm/opening?format=csv" />
          <button onClick={confirm} disabled={!allFilled || busy} className={BTN_DARK}>
            {busy ? 'Confirming…' : 'Confirm opening count'}
          </button>
        </div>
      </div>

      <div className={TABLE_WRAP}>
        <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
          <thead className="bg-gray-50">
            <tr>
              <th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>On list</th>
              <th className={TH}>XCMS qty</th><th className={TH}>Display</th><th className={TH}>Back</th><th className={TH}>Counted by</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {data.rows.map((r) => (
              <tr key={r.product_id} className={cn(!r.on_list && 'text-gray-400')}>
                <td className={TD + ' font-medium'}>{r.sku}</td>
                <td className={TD}>{r.name}</td>
                <td className={TD}>{r.on_list ? 'Yes' : 'No'}</td>
                <td className={TD + ' tabular-nums'}>{r.xcms_qty}</td>
                <td className={TD}>
                  {r.on_list ? <CountInput value={valueOf(r, 'display')} onChange={(v) => set(r, 'display', v)} /> : <span>—</span>}
                </td>
                <td className={TD}>
                  {r.on_list ? <CountInput value={valueOf(r, 'back')} onChange={(v) => set(r, 'back', v)} /> : <span>—</span>}
                </td>
                <td className={TD + ' text-xs text-gray-500'}>{r.counted_by ? `${r.counted_by}${r.counted_at ? ` · ${fmtTime(r.counted_at)}` : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></ResponsiveTable>
      </div>
      {data.rows.length === 0 && <Empty>No products are set up for {kiosk.name} yet.</Empty>}
    </div>
  )
}

interface PastePreview {
  preview: true; zone: 'display' | 'back'
  skus_with_stock: number; skus_at_zero: number; skus_on_list: number; pairs: number
  lines: { product_id: string; sku: string; name: string; display: number; back: number }[]
}

/**
 * Go-live opening from a pasted list (SKU + qty, like Add stock): every pasted SKU goes into
 * Display or Back, every other on-list SKU is set to 0. Preview first, then confirm (runs once).
 */
function OpeningPaste({ rows, onDone }: { rows: OpeningRow[]; onDone: () => void }) {
  const kiosk = useAdminKiosk()
  const [open, setOpen] = useState(false)
  const [read, setRead] = useState<StockListLineIn[]>([])
  const [zone, setZone] = useState<'display' | 'back'>('back')
  const [preview, setPreview] = useState<PastePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null)
  const products = useMemo(() => rows.map((r) => ({ id: r.product_id, sku: r.sku, name: r.name })), [rows])
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const missingQty = read.some((l) => l.quantity <= 0)

  function changed(next: StockListLineIn[]) {
    setRead(next.filter((l) => byId.has(l.product_id)))
    setPreview(null)
  }

  async function send(confirm: boolean) {
    setBusy(confirm ? 'confirm' : 'preview')
    try {
      const body = { paste: read.map((l) => ({ product_id: l.product_id, quantity: l.quantity })), zone, preview: !confirm }
      if (!confirm) {
        setPreview(await cmFetch<PastePreview>('/api/admin/cm/opening', { method: 'POST', body: JSON.stringify(body) }))
        return
      }
      if (!preview) return
      if (!window.confirm(`Confirm the ${kiosk.name} go-live opening count?\n\n${preview.pairs} pairs in ${preview.skus_with_stock} SKUs (${zone === 'display' ? 'Display' : 'Back'}); ${preview.skus_at_zero} other SKUs set to 0.\n\nThis runs ONCE.`)) return
      await cmFetch('/api/admin/cm/opening', { method: 'POST', body: JSON.stringify(body) })
      toast.success(`Opening count confirmed. ${kiosk.name} is live.`)
      setRead([]); setPreview(null); setOpen(false)
      onDone()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card title="Paste the opening stock list" action={
      <button type="button" className={BTN_LINE} onClick={() => setOpen((o) => !o)} data-testid="opening-paste-toggle">{open ? 'Close' : 'Paste a list'}</button>
    }>
      {!open ? (
        <p className="text-xs text-gray-500">For a new kiosk stocked from a packing list: paste SKU + qty, choose Display or Back, preview, then confirm. Every SKU not in the list is set to 0.</p>
      ) : (
        <div className="space-y-3" data-testid="opening-paste">
          <StockListPanel products={products} items={read} onApply={changed}
            label={`Paste the ${kiosk.name} opening list (SKU + qty), or add a photo of it`}
            placeholder={'A27, 6 / ankle black 6 / Teddy Brown = 4 (one per line)'} aiScope="event" allowTextFile />
          <div className="flex items-center gap-3 flex-wrap text-sm">
            <span className="text-gray-600">Put the pasted pairs in</span>
            {(['display', 'back'] as const).map((z) => (
              <label key={z} className="flex items-center gap-1.5 min-h-[40px]">
                <input type="radio" name="opening-zone" checked={zone === z} onChange={() => { setZone(z); setPreview(null) }} data-testid={`opening-zone-${z}`} />
                {z === 'display' ? 'Display' : 'Back'}
              </label>
            ))}
          </div>
          {read.length > 0 && missingQty && <p className="text-xs text-red-600">Some lines have no quantity. Fix the list first.</p>}
          <div className="flex gap-2 flex-wrap">
            <button type="button" className={BTN_LINE} disabled={read.length === 0 || missingQty || !!busy} onClick={() => send(false)} data-testid="opening-paste-preview">
              {busy === 'preview' ? 'Checking…' : `Preview (${read.length} SKU${read.length === 1 ? '' : 's'})`}
            </button>
            <button type="button" className={BTN_DARK} disabled={!preview || !!busy} onClick={() => send(true)} data-testid="opening-paste-confirm">
              {busy === 'confirm' ? 'Confirming…' : 'Confirm opening count'}
            </button>
          </div>
          {preview && (
            <div className="rounded-lg border border-gray-200 bg-white p-3 space-y-2" data-testid="opening-paste-summary">
              <p className="text-sm font-semibold text-gray-900">
                {preview.pairs} pairs in {preview.skus_with_stock} SKUs into {preview.zone === 'display' ? 'Display' : 'Back'} · {preview.skus_at_zero} of {preview.skus_on_list} listed SKUs set to 0
              </p>
              <div className="max-h-56 overflow-y-auto space-y-1">
                {preview.lines.map((l) => (
                  <div key={l.product_id} className="flex items-center gap-2 text-xs px-2 py-1.5 rounded bg-gray-50">
                    <span className="font-mono text-gray-600 w-24 truncate shrink-0">{l.sku}</span>
                    <span className="flex-1 min-w-0 truncate text-gray-700">{l.name}</span>
                    <span className="tabular-nums font-semibold">{l.display + l.back}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

function CountInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input type="number" min={0} value={value} onChange={(e) => onChange(e.target.value)} className={cn(INPUT, 'w-24 tabular-nums')} />
}

// ─── SKU list ───────────────────────────────────────────────────────────────

interface SkuRow { product_id: string; sku: string; name: string; category: string; selling_price: number; on_list: boolean }

export function SkusTab() {
  const kiosk = useAdminKiosk()
  const { data, error, loading, reload } = useCmData<{ rows: SkuRow[] }>('/api/admin/cm/skus')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  async function toggle(r: SkuRow) {
    setBusy(r.product_id)
    try {
      await cmFetch('/api/admin/cm/skus', { method: 'POST', body: JSON.stringify({ product_id: r.product_id, on: !r.on_list }) })
      toast.success(`${r.sku} ${r.on_list ? 'taken off' : 'put on'} the ${kiosk.name} list`)
      reload()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const rows = (data?.rows ?? []).filter((r) => !q || `${r.sku} ${r.name}`.toLowerCase().includes(q.toLowerCase()))

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} />
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU or name" className={cn(INPUT, 'w-64')} />
        <CsvLink href="/api/admin/cm/skus?format=csv" />
      </div>
      <p className="text-xs text-gray-500">Only active products that can be sold at {kiosk.name} are listed. Taking a SKU off keeps its stock so it still reconciles.</p>
      {loading && !data ? <div className="h-40 bg-gray-100 animate-pulse rounded-lg" /> : (
        <div className={TABLE_WRAP}>
          <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
            <thead className="bg-gray-50"><tr>
              <th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Category</th><th className={TH}>Price</th><th className={TH}>On list</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.product_id}>
                  <td className={TD + ' font-medium'}>{r.sku}</td>
                  <td className={TD}>{r.name}</td>
                  <td className={TD}>{r.category || '—'}</td>
                  <td className={TD + ' tabular-nums'}>{rm(r.selling_price)}</td>
                  <td className={TD}>
                    <button onClick={() => toggle(r)} disabled={busy === r.product_id}
                      className={cn(BTN, r.on_list ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
                      {r.on_list ? 'On' : 'Off'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></ResponsiveTable>
        </div>
      )}
      {!loading && data && rows.length === 0 && <Empty>No SKUs match.</Empty>}
    </div>
  )
}

// ─── Par and defaults ───────────────────────────────────────────────────────

interface StockRowLite { product_id: string; sku: string; name: string; on_list: boolean; display: number; par: number }

export function ParTab() {
  const settings = useCmData<{ default_float: number; default_par: number }>('/api/admin/cm/settings')
  const stock = useCmData<{ rows: StockRowLite[] }>('/api/admin/cm/stock')
  const [float, setFloat] = useState<string | null>(null)
  const [par, setPar] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const floatValue = float ?? String(settings.data?.default_float ?? '')
  const parValue = par ?? String(settings.data?.default_par ?? '')

  async function saveDefaults(e: FormEvent) {
    e.preventDefault()
    const f = Number(floatValue)
    const p = Number(parValue)
    if (!(f >= 0) || !Number.isInteger(p) || p < 0) { toast.error('Float must be 0 or more and par a whole number'); return }
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/settings', { method: 'PUT', body: JSON.stringify({ default_float: f, default_par: p }) })
      toast.success('Defaults saved')
      setFloat(null); setPar(null)
      settings.reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function savePar(r: StockRowLite, value: string) {
    const n = Number(value)
    if (!Number.isInteger(n) || n < 0 || n > 999) { toast.error('Par must be a whole number from 0 to 999'); return }
    try {
      await cmFetch('/api/admin/cm/stock', { method: 'PATCH', body: JSON.stringify({ product_id: r.product_id, par: n }) })
      toast.success(`Par for ${r.sku} saved`)
      stock.reload()
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  return (
    <div className="space-y-6">
      <ErrorBanner message={settings.error ?? stock.error} />
      <Card title="Defaults">
        <form onSubmit={saveDefaults} className="flex items-end gap-4 flex-wrap">
          <label className="text-xs text-gray-500">Default opening float (RM)
            <input type="number" min={0} step="0.01" value={floatValue} onChange={(e) => setFloat(e.target.value)} className={cn(INPUT, 'block mt-1 w-36 tabular-nums')} />
          </label>
          <label className="text-xs text-gray-500">Default par for new SKUs
            <input type="number" min={0} step={1} value={parValue} onChange={(e) => setPar(e.target.value)} className={cn(INPUT, 'block mt-1 w-28 tabular-nums')} />
          </label>
          <button type="submit" disabled={busy || settings.loading} className={BTN_DARK}>{busy ? 'Saving…' : 'Save defaults'}</button>
        </form>
        <p className="text-xs text-gray-500 mt-3">The float is the cash a PT starts the first shift of the day with. Later shifts use the counted cash from the shift before.</p>
      </Card>

      <Card title="Par per SKU" action={<CsvLink href="/api/admin/cm/stock?format=csv" />}>
        <p className="text-xs text-gray-500 mb-3">Par is the display level a SKU should be refilled to. Set every SKU at once on the Stock page.</p>
        {stock.loading && !stock.data ? <div className="h-32 bg-gray-100 animate-pulse rounded-lg" /> : (
          <div className={TABLE_WRAP}>
            <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
              <thead className="bg-gray-50"><tr>
                <th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Display</th><th className={TH}>Par</th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {(stock.data?.rows ?? []).filter((r) => r.on_list).map((r) => (
                  <ParRow key={r.product_id} row={r} onSave={savePar} />
                ))}
              </tbody>
            </table></ResponsiveTable>
          </div>
        )}
      </Card>
    </div>
  )
}

function ParRow({ row, onSave }: { row: StockRowLite; onSave: (r: StockRowLite, v: string) => void }) {
  const [value, setValue] = useState(String(row.par))
  const dirty = value !== String(row.par)
  return (
    <tr>
      <td className={TD + ' font-medium'}>{row.sku}</td>
      <td className={TD}>{row.name}</td>
      <td className={TD + ' tabular-nums'}>{row.display}</td>
      <td className={TD}>
        <div className="flex items-center gap-1.5">
          <input type="number" min={0} max={999} value={value} onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && dirty) onSave(row, value) }} className={cn(INPUT, 'w-20 tabular-nums')} />
          {dirty && <button onClick={() => onSave(row, value)} className={BTN_DARK}>Save</button>}
        </div>
      </td>
    </tr>
  )
}

// ─── Staff and PINs ─────────────────────────────────────────────────────────

interface StaffRow { id: string; name: string; phone: string | null; active: boolean; is_test: boolean; has_pin: boolean }

export function StaffTab() {
  const { data, error, loading, reload } = useCmData<{ rows: StaffRow[] }>('/api/admin/cm/staff')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  // The PIN lives only in this dialog's state: never stored, logged, or shown again.
  const [shown, setShown] = useState<{ name: string; pin: string; phone: string | null; isTest: boolean } | null>(null)
  const [phoneEdit, setPhoneEdit] = useState<{ id: string; value: string } | null>(null)

  async function savePhone(r: StaffRow, value: string) {
    try {
      await cmFetch('/api/admin/cm/staff', { method: 'PATCH', body: JSON.stringify({ id: r.id, phone: value.trim() || null }) })
      toast.success(`Phone saved for ${r.name}`)
      setPhoneEdit(null)
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) { toast.error('Name is required'); return }
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/staff', { method: 'POST', body: JSON.stringify({ name: name.trim(), phone: phone.trim() || null }) })
      toast.success(`${name.trim()} added. Reset their PIN to give them one.`)
      setName(''); setPhone('')
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleActive(r: StaffRow) {
    try {
      await cmFetch('/api/admin/cm/staff', { method: 'PATCH', body: JSON.stringify({ id: r.id, active: !r.active }) })
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  async function toggleTest(r: StaffRow) {
    const msg = r.is_test
      ? `Take ${r.name} out of test mode? Their future shifts and sales count as real.`
      : `Mark ${r.name} as a test PT? They practise in the sandbox, and their activity is kept out of every real report.`
    if (!window.confirm(msg)) return
    try {
      await cmFetch('/api/admin/cm/staff', { method: 'PATCH', body: JSON.stringify({ id: r.id, is_test: !r.is_test }) })
      toast.success(r.is_test ? `${r.name} is a real PT now` : `${r.name} is a test PT`)
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  async function resetPin(r: StaffRow) {
    if (!window.confirm(`Reset the PIN for ${r.name}? Their current PIN stops working straight away.`)) return
    try {
      const res = await cmFetch<{ pin: string }>('/api/admin/cm/staff/pin', { method: 'PUT', body: JSON.stringify({ staff_id: r.id }) })
      setShown({ name: r.name, pin: res.pin, phone: r.phone, isTest: r.is_test })
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  return (
    <div className="space-y-6">
      <ErrorBanner message={error} />

      <TillLinkCard />

      {shown && (() => {
        const message = buildPinMessage({ name: shown.name, pin: shown.pin, isTest: shown.isTest })
        const hasPhone = whatsappDigits(shown.phone) !== null
        return (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-5">
            <p className="text-sm font-medium text-amber-900">New PIN for {shown.name}</p>
            <p className="text-xs text-amber-800 mt-1">Shown once. Send it to them now, or write it down. It cannot be seen again; reset again if it is lost.</p>
            <div className="mt-3 flex items-center gap-3 flex-wrap">
              <span className="font-mono text-3xl tracking-[0.3em] bg-white rounded-lg px-4 py-2 border border-amber-200">{shown.pin}</span>
              <a href={whatsappPinUrl(shown.phone, message)} target="_blank" rel="noopener noreferrer" className={BTN_DARK}>Send on WhatsApp</a>
              <button onClick={() => { navigator.clipboard.writeText(message).then(() => toast.success('Message copied'), () => toast.error('Could not copy. Write it down.')) }}
                className={BTN_LINE}><Copy size={14} className="inline mr-1" />Copy message</button>
              <button onClick={() => { navigator.clipboard.writeText(shown.pin).then(() => toast.success('PIN copied'), () => toast.error('Could not copy. Write it down.')) }}
                className={BTN_LINE}>Copy PIN only</button>
              <button onClick={() => setShown(null)} className={BTN_LINE}>Done</button>
            </div>
            {!hasPhone && <p className="text-xs text-amber-800 mt-2">Add their phone number to send it straight to them. WhatsApp will open with no one selected until then.</p>}
          </div>
        )
      })()}

      <Card title="PTs" action={<CsvLink href="/api/admin/cm/staff?format=csv" />}>
        <p className="text-xs text-gray-500 mb-4">
          A <span className="font-medium text-orange-700">Test</span> PT practises in the sandbox. Their shifts, sales and counts are kept out of every real report.
        </p>
        {loading && !data ? <div className="h-32 bg-gray-100 animate-pulse rounded-lg" /> :
          !data || data.rows.length === 0 ? <Empty>No PTs yet. Add one below.</Empty> : (
            <div className={TABLE_WRAP}>
              <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
                <thead className="bg-gray-50"><tr>
                  <th className={TH}>Name</th><th className={TH}>Phone</th><th className={TH}>PIN</th><th className={TH}>Active</th><th className={TH}>Test PT</th><th className={TH}></th>
                </tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {data.rows.map((r) => (
                    <tr key={r.id} className={cn(!r.active && 'text-gray-400')}>
                      <td className={TD + ' font-medium'}>{r.name}{r.is_test && <span className="ml-2 align-middle"><Badge tone="warn">Test</Badge></span>}</td>
                      <td className={TD}>
                        {phoneEdit?.id === r.id ? (
                          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); savePhone(r, phoneEdit.value) }}>
                            <input autoFocus value={phoneEdit.value} maxLength={30} onChange={(e) => setPhoneEdit({ id: r.id, value: e.target.value })}
                              className={cn(INPUT, 'w-36')} />
                            <button type="submit" className={BTN_DARK}>Save</button>
                            <button type="button" onClick={() => setPhoneEdit(null)} className={BTN_LINE}>Cancel</button>
                          </form>
                        ) : (
                          <span className="inline-flex items-center gap-2">
                            {r.phone || '—'}
                            <button onClick={() => setPhoneEdit({ id: r.id, value: r.phone ?? '' })} className={BTN_LINE}><Pencil size={12} className="inline mr-1" />Edit</button>
                          </span>
                        )}
                      </td>
                      <td className={TD}>{r.has_pin ? <Badge tone="ok">Set</Badge> : <Badge tone="warn">No PIN</Badge>}</td>
                      <td className={TD}>
                        <button onClick={() => toggleActive(r)} className={cn(BTN, r.active ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
                          {r.active ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      <td className={TD}>
                        <button onClick={() => toggleTest(r)} className={BTN_LINE}>{r.is_test ? 'Make real' : 'Make test'}</button>
                      </td>
                      <td className={TD}>
                        <button onClick={() => resetPin(r)} className={BTN_LINE}><KeyRound size={13} className="inline mr-1" />Reset PIN</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></ResponsiveTable>
            </div>
          )}
      </Card>

      <Card title="Add a PT">
        <form onSubmit={add} className="flex items-end gap-3 flex-wrap">
          <label className="text-xs text-gray-500">Name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className={cn(INPUT, 'block mt-1 w-56')} />
          </label>
          <label className="text-xs text-gray-500">Phone (optional)
            <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} className={cn(INPUT, 'block mt-1 w-44')} />
          </label>
          <button type="submit" disabled={busy} className={BTN_DARK}>{busy ? 'Adding…' : 'Add PT'}</button>
        </form>
      </Card>
    </div>
  )
}

// ─── Discounts ──────────────────────────────────────────────────────────────

interface DiscountRow { id: string; label: string; type: CmDiscountType; params: Record<string, number>; active: boolean; sort: number }

const TYPE_LABEL: Record<CmDiscountType, string> = {
  free_cheapest: 'Free cheapest pair(s)',
  percent: 'Percent off',
  free_then_percent: 'Free pair(s), then percent off',
  bundle_price: 'Bundle price',
  group_percent: 'Percent off Design socks',
  addon_free: 'Free with patches',
  per_pair_off: 'RM off each pair',
}

function describe(type: CmDiscountType, p: Record<string, number>): string {
  switch (type) {
    case 'free_cheapest': return `Buy ${p.min_pairs}, ${p.free} free`
    case 'percent': return `${p.pct}% off`
    case 'free_then_percent': return `Buy ${p.min_pairs}, ${p.free} free, then ${p.pct}% off`
    case 'bundle_price': return `${p.pairs} pairs for RM${p.price}`
    case 'group_percent': return `${p.pct}% off Design socks`
    case 'addon_free': return `${p.patches} patches, the cheapest free`
    case 'per_pair_off': return `RM${p.amount} off each RM${p.unit_price} pair`
  }
}

export function DiscountsTab() {
  const { data, error, loading, reload } = useCmData<{ rows: DiscountRow[] }>('/api/admin/cm/discounts')
  const [label, setLabel] = useState('')
  const [type, setType] = useState<CmDiscountType>('percent')
  const [params, setParams] = useState<Record<string, string>>({})
  const [sort, setSort] = useState('0')
  const [busy, setBusy] = useState(false)

  const fields = DISCOUNT_PARAM_FIELDS[type]
  const valueOf = (key: string, fallback: number) => params[key] ?? String(fallback)

  async function add(e: FormEvent) {
    e.preventDefault()
    const body: Record<string, unknown> = {
      label: label.trim(),
      type,
      params: Object.fromEntries(fields.map((f) => [f.key, Number(valueOf(f.key, f.defaultValue))])),
      sort: Number(sort) || 0,
      active: true,
    }
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/discounts', { method: 'POST', body: JSON.stringify(body) })
      toast.success('Discount added')
      setLabel(''); setParams({}); setSort('0')
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function toggle(r: DiscountRow) {
    try {
      await cmFetch('/api/admin/cm/discounts', { method: 'PATCH', body: JSON.stringify({ id: r.id, active: !r.active }) })
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  return (
    <div className="space-y-6">
      <ErrorBanner message={error} />
      <Card title="Discounts" action={<CsvLink href="/api/admin/cm/discounts?format=csv" />}>
        <p className="text-xs text-gray-500 mb-3">One discount per sale, the PT picks it. Switch one off rather than deleting it.</p>
        {loading && !data ? <div className="h-32 bg-gray-100 animate-pulse rounded-lg" /> :
          !data || data.rows.length === 0 ? <Empty>No discounts yet.</Empty> : (
            <div className={TABLE_WRAP}>
              <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
                <thead className="bg-gray-50"><tr>
                  <th className={TH}>Order</th><th className={TH}>Label</th><th className={TH}>Type</th><th className={TH}>Rule</th><th className={TH}>Active</th>
                </tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {data.rows.map((r) => (
                    <tr key={r.id} className={cn(!r.active && 'text-gray-400')}>
                      <td className={TD + ' tabular-nums'}>{r.sort}</td>
                      <td className={TD + ' font-medium'}>{r.label}</td>
                      <td className={TD}>{TYPE_LABEL[r.type] ?? r.type}</td>
                      <td className={TD}>{describe(r.type, r.params)}</td>
                      <td className={TD}>
                        <button onClick={() => toggle(r)} className={cn(BTN, r.active ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
                          {r.active ? 'On' : 'Off'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></ResponsiveTable>
            </div>
          )}
      </Card>

      <Card title="Add a discount">
        <form onSubmit={add} className="grid gap-3 md:grid-cols-3">
          <label className="text-xs text-gray-500">Label
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} className={cn(INPUT, 'block mt-1 w-full')} />
          </label>
          <label className="text-xs text-gray-500">Type
            <select value={type} onChange={(e) => { setType(e.target.value as CmDiscountType); setParams({}) }} className={cn(INPUT, 'block mt-1 w-full')}>
              {DISCOUNT_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-500">Order in the list
            <input type="number" min={0} value={sort} onChange={(e) => setSort(e.target.value)} className={cn(INPUT, 'block mt-1 w-full tabular-nums')} />
          </label>
          {fields.map((f) => (
            <label key={f.key} className="text-xs text-gray-500">{f.label}
              <input type="number" min={0} step={f.step} value={valueOf(f.key, f.defaultValue)}
                onChange={(e) => setParams((p) => ({ ...p, [f.key]: e.target.value }))}
                className={cn(INPUT, 'block mt-1 w-full tabular-nums')} />
            </label>
          ))}
          <div className="md:col-span-3">
            <button type="submit" disabled={busy || !label.trim()} className={BTN_DARK}>{busy ? 'Adding…' : 'Add discount'}</button>
          </div>
        </form>
      </Card>
    </div>
  )
}

// ─── Flags ──────────────────────────────────────────────────────────────────

interface FlagRow { id: string; sale_no: number | null; business_day: string | null; sku: string; name: string; shortfall: number; created_at: string }

export function FlagsTab() {
  const { data, error, loading, reload } = useCmData<{ rows: FlagRow[] }>('/api/admin/cm/flags')
  const [busy, setBusy] = useState<string | null>(null)

  async function resolve(r: FlagRow) {
    setBusy(r.id)
    try {
      await cmFetch('/api/admin/cm/flags', { method: 'POST', body: JSON.stringify({ id: r.id }) })
      toast.success('Flag resolved')
      reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card title="Open shortfalls from offline sales" action={<CsvLink href="/api/admin/cm/flags?format=csv" />}>
      <p className="text-xs text-gray-500 mb-3">
        A sale made offline ran past Display when it synced. The sale stands; check the shortfall with the PT, then resolve it.
      </p>
      <ErrorBanner message={error} />
      {loading && !data ? <div className="h-24 bg-gray-100 animate-pulse rounded-lg" /> :
        !data || data.rows.length === 0 ? <Empty>No open flags.</Empty> : (
          <div className={TABLE_WRAP}>
            <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
              <thead className="bg-gray-50"><tr>
                <th className={TH}>Day</th><th className={TH}>Sale</th><th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Shortfall</th><th className={TH}>Flagged</th><th className={TH}></th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className={TD}>{r.business_day ?? '—'}</td>
                    <td className={TD + ' tabular-nums'}>{r.sale_no ? `#${r.sale_no}` : '—'}</td>
                    <td className={TD + ' font-medium'}>{r.sku}</td>
                    <td className={TD}>{r.name}</td>
                    <td className={TD + ' tabular-nums text-red-600'}>{r.shortfall}</td>
                    <td className={TD}>{fmtTime(r.created_at)}</td>
                    <td className={TD}>
                      <button onClick={() => resolve(r)} disabled={busy === r.id} className={BTN_DARK}>Resolve</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></ResponsiveTable>
          </div>
        )}
    </Card>
  )
}

// ─── Gift set ───────────────────────────────────────────────────────────────

interface GiftSettings { gift_set_enabled: boolean; gift_set_price: number; gift_set_bundle_price: number; gift_set_patches: string[] }

/**
 * Gift set for this kiosk: on/off, the set price, the 3-set price and the patch designs the till
 * offers. Saved on cm_kiosks; the till picks it up the next time it loads the catalogue.
 */
export function GiftSetTab() {
  const kiosk = useAdminKiosk()
  const settings = useCmData<GiftSettings>('/api/admin/cm/settings')
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [price, setPrice] = useState<string | null>(null)
  const [bundle, setBundle] = useState<string | null>(null)
  const [patches, setPatches] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const d = settings.data
  const on = enabled ?? d?.gift_set_enabled ?? false
  const priceValue = price ?? String(d?.gift_set_price ?? '')
  const bundleValue = bundle ?? String(d?.gift_set_bundle_price ?? '')
  const patchesValue = patches ?? (d?.gift_set_patches ?? []).join('\n')

  async function save(e: FormEvent) {
    e.preventDefault()
    const p = Number(priceValue)
    const b = Number(bundleValue)
    if (!(p > 0) || !(b > 0)) { toast.error('Prices must be more than 0'); return }
    if (Math.round(b * 100) > 3 * Math.round(p * 100)) { toast.error('The 3-set price cannot be more than 3 single sets'); return }
    const list = patchesValue.split('\n').map((x) => x.trim()).filter(Boolean)
    if (list.some((x) => x.length > 40)) { toast.error('Each patch name must be 40 characters or fewer'); return }
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/settings', { method: 'PUT', body: JSON.stringify({
        gift_set_enabled: on, gift_set_price: p, gift_set_bundle_price: b, gift_set_patches: list,
      }) })
      toast.success('Gift set saved')
      setEnabled(null); setPrice(null); setBundle(null); setPatches(null)
      settings.reload()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <ErrorBanner message={settings.error} />
      <Card title={`Gift set · ${kiosk.name}`}>
        <form onSubmit={save} className="space-y-4" data-testid="gift-set-settings">
          <label className="flex items-center gap-2 text-sm text-gray-800">
            <input type="checkbox" checked={on} onChange={(e) => setEnabled(e.target.checked)} className="w-4 h-4" aria-label="Gift set on at this kiosk" />
            <span>Gift set on at {kiosk.name} (shows the &quot;Gift set&quot; tile on the till)</span>
          </label>
          <div className="flex items-end gap-4 flex-wrap">
            <label className="text-xs text-gray-500">Price per set (RM)
              <input type="number" min={0.01} step="0.01" value={priceValue} onChange={(e) => setPrice(e.target.value)} className={cn(INPUT, 'block mt-1 w-32 tabular-nums')} aria-label="Price per set" />
            </label>
            <label className="text-xs text-gray-500">Price for 3 sets (RM)
              <input type="number" min={0.01} step="0.01" value={bundleValue} onChange={(e) => setBundle(e.target.value)} className={cn(INPUT, 'block mt-1 w-32 tabular-nums')} aria-label="Price for 3 sets" />
            </label>
          </div>
          <label className="block text-xs text-gray-500">Patch designs on the till (one per line; empty = the PT types the patch)
            <textarea value={patchesValue} onChange={(e) => setPatches(e.target.value)} rows={6} className={cn(INPUT, 'block mt-1 w-full max-w-md')} aria-label="Patch designs" placeholder={'Tapir\nHornbill\nDurian'} />
          </label>
          <button type="submit" disabled={busy || settings.loading} className={BTN_DARK}>{busy ? 'Saving…' : 'Save gift set'}</button>
        </form>
        <p className="text-xs text-gray-500 mt-3">
          One set = 1 pair (any sock on this kiosk&apos;s list) + gift box + card + 1 patch. Every 3 sets in one sale cost the 3-set price.
          Set pairs come off display like a normal sale; box, card and patch are not stock. Normal discounts and the Xocks Card never apply to sets.
        </p>
      </Card>
    </div>
  )
}
