'use client'

// Catalogue photos (admin + ops): upload or replace one photo per SKU, or bulk
// upload a zip of files named <SKU>.jpg (e.g. A6.jpg). The zip is opened in the
// browser and each photo is resized and sent on its own (Vercel's 4.5 MB body cap).
// Order the catalogue uses: uploaded photo -> Shopify variant image -> grey tile.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { unzipSync } from 'fflate'
import { FileArchive, RefreshCw, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { compressImage } from '@/lib/photos/compress'

interface Item { sku: string; label: string; name: string; flush: boolean; shopifyImage: string | null }
interface Section { key: string; title: string; items: Item[] }
interface Uploaded { key: string; sku: string; updated_at: string; url: string | null }
interface ListResponse { ready: boolean; shopifyError: string | null; sections: Section[]; uploaded: Uploaded[] }

const SCREEN_SIDE = 600
const SCREEN_BYTES = 350 * 1024
const PDF_SIDE = 320
const PDF_BYTES = 90 * 1024

/** "a06.JPG" -> "A6" (same rule as the server). */
export function skuKeyFromName(name: string): string | null {
  const base = name.split('/').pop() ?? ''
  if (!/\.(jpe?g|png|webp)$/i.test(base) || base.startsWith('.')) return null
  const s = base.replace(/\.(jpe?g|png|webp)$/i, '').trim().toUpperCase()
  const m = /^([AHCKV])0*(\d{1,2})$/.exec(s)
  if (m) return `${m[1]}${Number(m[2])}`
  return /^[A-Z0-9-]{1,20}$/.test(s) ? s : null
}

function mimeFor(name: string): string {
  if (/\.png$/i.test(name)) return 'image/png'
  if (/\.webp$/i.test(name)) return 'image/webp'
  return 'image/jpeg'
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try { return (await res.json()) as Record<string, unknown> } catch { return null }
}

async function uploadOne(sku: string, file: Blob, via: 'single' | 'zip'): Promise<{ ok: true; action: string } | { ok: false; error: string }> {
  let image: string, pdfImage: string
  try {
    image = await compressImage(file, SCREEN_SIDE, SCREEN_BYTES)
    pdfImage = await compressImage(file, PDF_SIDE, PDF_BYTES)
  } catch {
    return { ok: false, error: 'not a readable image' }
  }
  try {
    const res = await fetch('/api/admin/catalogue-photos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sku, image, pdfImage, via }),
    })
    const json = await readJson(res)
    if (!res.ok || !json?.ok) return { ok: false, error: (json?.error as string) || `upload failed (${res.status})` }
    return { ok: true, action: String(json.action) }
  } catch {
    return { ok: false, error: 'network error' }
  }
}

export function CataloguePhotosManager() {
  const [data, setData] = useState<ListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [keptOnly, setKeptOnly] = useState(false)
  const [busySku, setBusySku] = useState<string | null>(null)
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null)
  const [report, setReport] = useState<{ uploaded: string[]; replaced: string[]; unknown: string[]; failed: string[] } | null>(null)
  const zipInput = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const res = await fetch('/api/admin/catalogue-photos', { cache: 'no-store' })
      const json = await readJson(res)
      if (!res.ok || !json) { setLoadError((json?.error as string) || 'Could not load photos. Try again.'); return }
      setData(json as unknown as ListResponse)
    } catch {
      setLoadError('Could not load photos. Try again.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const uploadedByKey = useMemo(() => new Map((data?.uploaded ?? []).map((u) => [u.key, u])), [data])
  const knownKeys = useMemo(() => {
    const m = new Map<string, string>()
    for (const s of data?.sections ?? []) for (const i of s.items) { const k = skuKeyFromName(`${i.sku}.jpg`); if (k) m.set(k, i.sku) }
    return m
  }, [data])

  async function onSingle(item: Item, file: File | undefined) {
    if (!file) return
    const key = skuKeyFromName(`${item.sku}.jpg`) ?? item.sku
    setBusySku(item.sku)
    const r = await uploadOne(key, file, 'single')
    setBusySku(null)
    if (r.ok) { toast.success(`${item.label}: photo ${r.action}`); load() }
    else toast.error(`${item.label}: ${r.error}`)
  }

  async function onRemove(item: Item) {
    const key = skuKeyFromName(`${item.sku}.jpg`) ?? item.sku
    if (!window.confirm(`Remove the uploaded photo for ${item.label}? The Shopify photo will show instead.`)) return
    setBusySku(item.sku)
    try {
      const res = await fetch(`/api/admin/catalogue-photos?sku=${encodeURIComponent(key)}`, { method: 'DELETE' })
      const json = await readJson(res)
      if (!res.ok || !json?.ok) toast.error((json?.error as string) || 'Could not remove the photo.')
      else { toast.success(`${item.label}: photo removed`); load() }
    } catch {
      toast.error('Could not remove the photo.')
    } finally {
      setBusySku(null)
    }
  }

  async function onZip(file: File | undefined) {
    if (!file) return
    let entries: Record<string, Uint8Array>
    try {
      entries = unzipSync(new Uint8Array(await file.arrayBuffer()))
    } catch {
      toast.error('That file is not a zip that can be opened.')
      return
    }
    const jobs: { name: string; key: string; blob: Blob }[] = []
    const unknown: string[] = []
    for (const [name, bytes] of Object.entries(entries)) {
      if (name.endsWith('/') || name.includes('__MACOSX/') || (name.split('/').pop() ?? '').startsWith('.')) continue
      const key = skuKeyFromName(name)
      const base = name.split('/').pop() ?? name
      if (!key || !knownKeys.has(key)) { unknown.push(base); continue }
      jobs.push({ name: base, key, blob: new Blob([bytes as BlobPart], { type: mimeFor(base) }) })
    }
    const result = { uploaded: [] as string[], replaced: [] as string[], unknown, failed: [] as string[] }
    setReport(null)
    setBulk({ done: 0, total: jobs.length })
    let done = 0
    const queue = [...jobs]
    async function worker() {
      for (let j = queue.shift(); j; j = queue.shift()) {
        const r = await uploadOne(j.key, j.blob, 'zip')
        if (r.ok) (r.action === 'replaced' ? result.replaced : result.uploaded).push(j.key)
        else result.failed.push(`${j.name} (${r.error})`)
        setBulk({ done: ++done, total: jobs.length })
      }
    }
    await Promise.all([worker(), worker(), worker()])
    setBulk(null)
    setReport(result)
    if (zipInput.current) zipInput.current.value = ''
    load()
  }

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/admin/catalogue" className="text-sm text-gray-600 underline">← Colour Catalogue</Link>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-sm text-gray-700 select-none">
            <input type="checkbox" className="h-4 w-4 accent-[#0A0A0A]" checked={keptOnly} onChange={(e) => setKeptOnly(e.target.checked)} />
            Kept colours only
          </label>
          <label className={cn('inline-flex items-center gap-1.5 text-sm font-semibold bg-[#0A0A0A] text-[#FFD700] px-3 py-2 rounded-lg cursor-pointer', (bulk || !data?.ready || !!data?.shopifyError) && 'opacity-50 pointer-events-none')}>
            <FileArchive size={16} /> Bulk upload (zip)
            <input ref={zipInput} type="file" accept=".zip,application/zip" className="hidden" data-testid="zip-input" onChange={(e) => onZip(e.target.files?.[0])} />
          </label>
        </div>
      </div>

      <p className="text-xs text-gray-500">
        One photo per SKU. Zip files must be named after the SKU, e.g. A6.jpg, H13.jpg, C27.jpg (A06.jpg works too).
        Photos are resized in your browser before upload. Order shown: uploaded photo, then the Shopify photo, then a grey tile.
      </p>

      {data && !data.ready && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          The catalogue photo store is not set up yet (migration not applied). Uploads are off until it is.
        </p>
      )}
      {bulk && <p className="text-sm font-medium" role="status">Uploading {bulk.done} of {bulk.total}…</p>}
      {report && (
        <div className="text-sm bg-white border border-gray-200 rounded-lg p-3 space-y-1" data-testid="zip-report">
          <p>Uploaded: {report.uploaded.length} · Replaced: {report.replaced.length}</p>
          {report.unknown.length > 0 && <p className="text-amber-700">Skipped (name is not a catalogue SKU): {report.unknown.join(', ')}</p>}
          {report.failed.length > 0 && <p className="text-red-700">Failed: {report.failed.join(', ')}</p>}
        </div>
      )}

      {loading && !data && <p className="text-sm text-gray-500 py-10 text-center">Loading…</p>}
      {loadError && (
        <div className="text-center py-8">
          <p className="text-sm text-red-700">{loadError}</p>
          <button type="button" onClick={load} className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold bg-[#0A0A0A] text-[#FFD700] px-4 py-2 rounded-lg"><RefreshCw size={16} /> Retry</button>
        </div>
      )}
      {data?.shopifyError && (
        <div className="text-center py-4">
          <p className="text-sm text-red-700">{data.shopifyError}</p>
          <button type="button" onClick={load} className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold bg-[#0A0A0A] text-[#FFD700] px-4 py-2 rounded-lg"><RefreshCw size={16} /> Retry</button>
        </div>
      )}

      {data?.sections.map((s) => {
        const items = s.items.filter((i) => !keptOnly || !i.flush)
        if (items.length === 0) return null
        return (
          <section key={s.key} className="bg-white rounded-xl border border-gray-100 p-4">
            <h3 className="font-bold mb-3">{s.title}</h3>
            <div className="grid grid-cols-4 max-sm:grid-cols-2 gap-3">
              {items.map((i) => {
                const up = uploadedByKey.get(skuKeyFromName(`${i.sku}.jpg`) ?? i.sku)
                const src = up?.url ?? i.shopifyImage
                const source = up ? 'Uploaded' : i.shopifyImage ? 'Shopify' : 'No photo'
                const busy = busySku === i.sku
                return (
                  <div key={i.sku} data-photo-tile={i.label} className={cn(i.flush && 'opacity-70')}>
                    <div className="relative aspect-square border border-gray-200 bg-gray-200 overflow-hidden">
                      {src ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={src} alt={i.label} loading="lazy" className="w-full h-full object-contain bg-white" />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center p-2 text-center text-sm text-gray-500">{i.name}</div>
                      )}
                      <span className={cn('absolute bottom-1 left-1 text-[10px] font-semibold px-1.5 py-0.5 rounded', up ? 'bg-green-600 text-white' : 'bg-white/90 text-gray-700')} data-source>{source}</span>
                      {i.flush && <span className="absolute top-1 left-1 bg-amber-700 text-white text-[10px] font-bold uppercase px-1.5 py-0.5 rounded">Flush</span>}
                    </div>
                    <p className="mt-1 text-center text-sm font-semibold">{i.label}</p>
                    <div className="mt-1 flex items-center justify-center gap-1">
                      <label className={cn('inline-flex items-center gap-1 text-xs font-medium border border-gray-300 rounded-md px-2 py-1 cursor-pointer hover:bg-gray-50', (busy || !data.ready) && 'opacity-50 pointer-events-none')}>
                        <Upload size={12} /> {busy ? 'Saving…' : up ? 'Replace' : 'Upload'}
                        <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" data-upload={i.label} onChange={(e) => { onSingle(i, e.target.files?.[0]); e.target.value = '' }} />
                      </label>
                      {up && (
                        <button type="button" onClick={() => onRemove(i)} disabled={busy} aria-label={`Remove ${i.label} photo`} className="inline-flex items-center text-xs text-red-700 border border-red-200 rounded-md px-2 py-1 hover:bg-red-50 disabled:opacity-50">
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
