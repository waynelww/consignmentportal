'use client'

// "Returned" picker for an online exchange: single-pair socks grouped by type, with a
// search box (colour name or code, e.g. "A18" or "black"). Each tile shows the photo,
// the colour code and the colour name. Never shows a stock figure.
import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { RETURN_TYPES, colourName, returnGroup, type ReturnType } from '@/lib/cm/returnable'
import { Sheet, TilePhoto } from './ui'
import type { PickItem } from './SkuPicker'

export function ReturnedPicker({ title, items, exclude, onPick, onClose }: {
  title: string
  items: PickItem[]
  exclude?: Set<string>
  onPick: (item: PickItem) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')

  const groups = useMemo(() => {
    const t = q.trim().toLowerCase()
    const byType = new Map<ReturnType, { item: PickItem; colour: string }[]>()
    for (const item of items) {
      if (exclude?.has(item.product_id)) continue
      const colour = colourName(item.name)
      if (t && !item.sku.toLowerCase().includes(t) && !colour.toLowerCase().includes(t)) continue
      const type = returnGroup(item.name, item.sku, item.category)
      if (!type) continue // not on the Returned list
      byType.set(type, [...(byType.get(type) ?? []), { item, colour }])
    }
    return RETURN_TYPES
      .filter((type) => byType.has(type))
      .map((type) => ({
        type,
        rows: (byType.get(type) ?? []).sort((a, b) => a.item.sku.localeCompare(b.item.sku, undefined, { numeric: true })),
      }))
  }, [items, exclude, q])

  const shown = groups.reduce((n, g) => n + g.rows.length, 0)

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="relative mb-3">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search colour or code, e.g. A18 or black"
          className="w-full h-11 rounded-lg bg-white border border-gray-200 pl-9 pr-8 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
        {q && <button onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400" aria-label="Clear"><X className="w-4 h-4" /></button>}
      </div>
      {shown === 0 ? (
        <p className="text-center text-sm text-gray-400 py-10">Nothing matches</p>
      ) : groups.map((g) => (
        <section key={g.type} className="mb-4">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">{g.type} · {g.rows.length}</p>
          <div className="grid grid-cols-3 gap-2">
            {g.rows.map(({ item, colour }) => (
              <button key={item.product_id} type="button" onClick={() => onPick(item)}
                className="bg-white rounded-xl overflow-hidden text-left border border-gray-200 active:scale-[0.98] transition-transform">
                <TilePhoto url={item.image_url} className="aspect-square" />
                <div className="p-1.5">
                  <p className="text-[11px] text-gray-400 font-mono truncate">{item.sku}</p>
                  <p className="text-[12px] font-semibold text-gray-900 leading-tight line-clamp-2">{colour}</p>
                </div>
              </button>
            ))}
          </div>
        </section>
      ))}
    </Sheet>
  )
}
