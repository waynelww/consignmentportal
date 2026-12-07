'use client'

// Pick one sock by photo tile (write-off, exchange). Search by name or SKU.
// Never shows a stock figure.
import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Sheet, TilePhoto, splitName } from './ui'

export interface PickItem { product_id: string; sku: string; name: string; image_url: string | null; category: string }

export function SkuPicker({ title, items, exclude, onPick, onClose }: {
  title: string
  items: PickItem[]
  exclude?: Set<string>
  onPick: (item: PickItem) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return items
      .filter((i) => !exclude?.has(i.product_id))
      .filter((i) => !t || i.sku.toLowerCase().includes(t) || i.name.toLowerCase().includes(t))
      .slice(0, 120)
  }, [items, exclude, q])

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="relative mb-3">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or SKU"
          className="w-full h-11 rounded-lg bg-white border border-gray-200 pl-9 pr-8 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
        {q && <button onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400" aria-label="Clear"><X className="w-4 h-4" /></button>}
      </div>
      {shown.length === 0 ? (
        <p className="text-center text-sm text-gray-400 py-10">Nothing matches</p>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {shown.map((i) => {
            const n = splitName(i.name)
            return (
              <button key={i.product_id} type="button" onClick={() => onPick(i)}
                className="bg-white rounded-xl overflow-hidden text-left border border-gray-200 active:scale-[0.98] transition-transform">
                <TilePhoto url={i.image_url} className="aspect-square" />
                <div className="p-1.5">
                  <p className="text-[12px] font-semibold text-gray-900 leading-tight line-clamp-2">{n.title}</p>
                  <p className="text-[10px] text-gray-400 font-mono truncate">{i.sku}</p>
                </div>
              </button>
            )
          })}
        </div>
      )}
      {items.length > 120 && shown.length === 120 && <p className="text-center text-xs text-gray-400 mt-2">Type to narrow the list.</p>}
    </Sheet>
  )
}
