'use client'

// "Tracker: <status> · open in Orders" on the /admin/tiktok and /admin/shopee order pages, shown
// only when the order is in the order tracker and the viewer can open Orders (admin + ops).
import { useEffect, useState } from 'react'
import Link from 'next/link'

export function TrackerLink({ channel, id }: { channel: 'tiktok' | 'shopee'; id: string }) {
  const [hit, setHit] = useState<{ order_name: string; stage_label: string } | null>(null)
  useEffect(() => {
    let live = true
    fetch(`/api/admin/orders/tracked?channel=${channel}&id=${encodeURIComponent(id)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => { if (live && b?.tracked) setHit({ order_name: b.order_name, stage_label: b.stage_label }) })
      .catch(() => {})
    return () => { live = false }
  }, [channel, id])
  if (!hit) return null
  return (
    <span className="text-sm text-gray-600" data-testid="tracker-link">
      Tracker: <span className="font-medium text-[#0A0A0A]">{hit.stage_label}</span> ·{' '}
      <Link href={`/admin/orders/${encodeURIComponent(hit.order_name.replace(/^#/, ''))}`} className="inline-flex items-center min-h-11! sm:min-h-0 text-blue-700 hover:underline">open in Orders</Link>
    </span>
  )
}
