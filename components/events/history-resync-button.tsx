'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

export function HistoryResyncButton({ id }: { id: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function run() {
    setBusy(true)
    const res = await fetch(`/api/event-history/${id}/resync`, { method: 'POST' })
    setBusy(false)
    const j = await res.json().catch(() => ({}))
    if (res.ok && j.status === 'synced') toast.success(`Synced: ${j.items} SKUs, ${j.unmatched} unmatched`)
    else if (j.status === 'partial') toast.message('Shopify read did not finish in time. The daily job will retry.')
    else toast.error(j.error ?? 'Re-sync failed')
    router.refresh()
  }

  return (
    <button onClick={run} disabled={busy} className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-40">
      {busy ? 'Re-syncing…' : 'Re-sync from Shopify'}
    </button>
  )
}
