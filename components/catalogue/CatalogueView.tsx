'use client'

// Colour Catalogue screen, shared by the admin page and the store page.
// Every open (and every Retry / view switch) asks the server for a fresh,
// read-only Shopify read; old numbers are cleared first and never shown as current.
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Download, RefreshCw, Images } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import {
  adminCaption, formatReadAt,
  type AdminCatalogue, type AdminTile, type Block, type Catalogue, type SectionSummary, type StoreTile,
} from '@/lib/catalogue/build'
import { CATALOGUE_TITLE, SHOPIFY_ERROR_MESSAGE } from '@/lib/catalogue/config'

type Mode = 'admin' | 'store'

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try { return (await res.json()) as Record<string, unknown> } catch { return null }
}

export function CatalogueView({ mode }: { mode: Mode }) {
  const [preview, setPreview] = useState(false)
  const view: Mode = mode === 'admin' && !preview ? 'admin' : 'store'
  const [data, setData] = useState<Catalogue | null>(null)
  const [photosReady, setPhotosReady] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)
  const reqId = useRef(0)

  const load = useCallback(async () => {
    const id = ++reqId.current
    setLoading(true)
    setError(null)
    setData(null) // never keep old numbers on screen while reading again
    try {
      const res = await fetch(`/api/catalogue?view=${view}`, { cache: 'no-store' })
      const json = await readJson(res)
      if (id !== reqId.current) return
      if (!res.ok || !json || !Array.isArray(json.sections)) {
        setError((json?.error as string) || SHOPIFY_ERROR_MESSAGE)
        return
      }
      setData(json as unknown as Catalogue)
      if (typeof json.photosReady === 'boolean') setPhotosReady(json.photosReady)
    } catch {
      if (id === reqId.current) setError(SHOPIFY_ERROR_MESSAGE)
    } finally {
      if (id === reqId.current) setLoading(false)
    }
  }, [view])

  useEffect(() => { load() }, [load])

  async function downloadPdf() {
    setDownloading(true)
    try {
      const res = await fetch(`/api/catalogue/pdf?view=${view}`, { cache: 'no-store' })
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/pdf')) {
        const json = await readJson(res)
        toast.error((json?.error as string) || SHOPIFY_ERROR_MESSAGE)
        return
      }
      const blob = await res.blob()
      const name = decodeURIComponent(res.headers.get('x-filename') ?? '') || 'Xocks Colour Catalog.pdf'
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch {
      toast.error(SHOPIFY_ERROR_MESSAGE)
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div className={cn('mx-auto', mode === 'store' ? 'px-4 py-5 max-w-3xl' : 'max-w-5xl')}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        {mode === 'admin' ? (
          <label className="inline-flex items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer select-none">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[#0A0A0A]"
              checked={preview}
              onChange={(e) => setPreview(e.target.checked)}
              data-testid="preview-toggle"
            />
            Preview store view
          </label>
        ) : <span />}
        <div className="flex items-center gap-2">
          {mode === 'admin' && (
            <Link href="/admin/catalogue/photos" className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-700 bg-white border border-gray-200 px-3 py-2 rounded-lg hover:bg-gray-50">
              <Images size={16} /> Catalogue photos
            </Link>
          )}
          <button
            type="button"
            onClick={downloadPdf}
            disabled={downloading || loading || !!error}
            className="inline-flex items-center gap-1.5 text-sm font-semibold bg-[#0A0A0A] text-[#FFD700] px-3 py-2 rounded-lg disabled:opacity-50"
          >
            <Download size={16} /> {downloading ? 'Making PDF…' : 'Download PDF'}
          </button>
        </div>
      </div>

      {mode === 'admin' && preview && (
        <p className="mb-3 text-xs text-gray-500">This is what stores see: codes only, colours with 4 pairs or more.</p>
      )}
      {mode === 'admin' && !photosReady && (
        <p className="mb-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          Catalogue photo store is not set up yet, so Shopify photos are used.
        </p>
      )}

      <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 sm:p-6">
        <h2 className="text-center text-2xl font-bold text-gray-900">{CATALOGUE_TITLE}</h2>

        {loading && (
          <div className="py-16 text-center text-sm text-gray-500" role="status">Reading live stock from Shopify…</div>
        )}

        {!loading && error && (
          <div className="py-12 text-center" role="alert">
            <p className="text-sm font-medium text-red-700">{SHOPIFY_ERROR_MESSAGE}</p>
            <button
              type="button"
              onClick={load}
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold bg-[#0A0A0A] text-[#FFD700] px-4 py-2 rounded-lg"
            >
              <RefreshCw size={16} /> Retry
            </button>
          </div>
        )}

        {!loading && !error && data && (
          <>
            <p className="text-center text-sm text-gray-500 mt-1">Available colours as of {formatReadAt(data.readAt)}</p>
            {data.view === 'admin' && <AdminSummary data={data} />}
            {data.sections.length === 0 && (
              <p className="py-10 text-center text-sm text-gray-500">Nothing in stock</p>
            )}
            {data.sections.map((s) => {
              const empty = s.blocks.every((b) => b.tiles.length === 0)
              return (
                <section key={s.key} className="mt-8" data-section={s.key}>
                  <h3 className="text-center text-xl font-bold underline underline-offset-4 mb-4">{s.title}</h3>
                  {empty ? (
                    <p className="text-center text-sm text-gray-500">Nothing in stock</p>
                  ) : (
                    (s.blocks as Block<AdminTile | StoreTile>[]).map((b) => (
                      <CatalogueBlock key={b.kind} block={b} admin={data.view === 'admin'} />
                    ))
                  )}
                </section>
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}

function CatalogueBlock({ block, admin }: { block: Block<AdminTile | StoreTile>; admin: boolean }) {
  const flush = block.kind === 'flush'
  return (
    <div
      data-block={block.kind}
      className={cn('mb-5', flush && 'bg-amber-50 border border-amber-200 rounded-xl p-3 sm:p-4')}
    >
      {block.heading && (
        <h4 className={cn('font-semibold mb-1', flush ? 'text-amber-800' : 'text-gray-900')}>{block.heading}</h4>
      )}
      {block.note && <p className="text-xs italic text-amber-800/80 mb-3" data-flush-note>{block.note}</p>}
      {block.tiles.length === 0 ? (
        <p className="text-sm text-gray-500">Nothing in stock</p>
      ) : (
        <div className="grid grid-cols-4 max-sm:grid-cols-2 gap-3">
          {block.tiles.map((t) => <Tile key={t.sku} tile={t} flush={flush} admin={admin} />)}
        </div>
      )}
    </div>
  )
}

function Tile({ tile, flush, admin }: { tile: AdminTile | StoreTile; flush: boolean; admin: boolean }) {
  const [broken, setBroken] = useState(false)
  const showPhoto = !!tile.photo && !broken
  const qty = admin && 'qty' in tile ? tile : null
  return (
    <div data-tile={tile.label}>
      <div className={cn('relative aspect-square border border-gray-200 bg-white overflow-hidden', !showPhoto && 'bg-gray-200')}>
        {showPhoto ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={tile.photo!} alt={`${tile.label} ${tile.name}`} loading="lazy" className="w-full h-full object-contain" onError={() => setBroken(true)} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-2 text-center text-sm text-gray-500">{tile.name}</div>
        )}
        {flush && (
          <span className="absolute top-1 left-1 bg-amber-700 text-white text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded">Flush</span>
        )}
      </div>
      <p className={cn('mt-1 text-center text-sm font-semibold', qty?.low ? 'text-red-600' : 'text-gray-900')}>
        {qty ? adminCaption(qty) : tile.label}
      </p>
    </div>
  )
}

function codes(list: { label: string; qty: number }[]): string {
  return list.length ? list.map((c) => `${c.label} (${c.qty})`).join(', ') : 'none'
}

function AdminSummary({ data }: { data: AdminCatalogue }) {
  return (
    <div className="mt-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3" data-summary>
      {data.sections.map((s) => <SummaryCard key={s.key} title={s.title} s={s.summary} split={s.key !== 'K'} />)}
    </div>
  )
}

function SummaryCard({ title, s, split }: { title: string; s: SectionSummary; split: boolean }) {
  return (
    <div className="rounded-lg border border-gray-200 p-3 text-xs text-gray-700 space-y-0.5">
      <p className="text-sm font-semibold text-gray-900">{title}</p>
      <p>Shown in store view: {split ? 'regular ' : ''}{s.regularInStore}/{s.regularTotal}
        {split && s.flushWithStock > 0 && <> · flush {s.flushInStore}/{s.flushWithStock} with stock</>}</p>
      <p>Left out (1–3 pairs): <span className="text-red-600">{codes(s.leftOut)}</span></p>
      <p>Out of stock: {s.outOfStock}{split ? ' regular' : ''}</p>
      <p>Close to cutoff (4–6 pairs): {codes(s.closeToCutoff)}</p>
    </div>
  )
}
