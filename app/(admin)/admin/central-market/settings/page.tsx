'use client'

import { useEffect, useState } from 'react'
import { CmNav } from '@/components/admin/central-market/ui'
import { DiscountsTab, FlagsTab, OpeningTab, ParTab, SkusTab, StaffTab } from '@/components/admin/central-market/settings-tabs'
import { cn } from '@/lib/utils'

const TABS = [
  { key: 'opening', label: 'Opening count', view: OpeningTab },
  { key: 'skus', label: 'SKU list', view: SkusTab },
  { key: 'par', label: 'Par & defaults', view: ParTab },
  { key: 'staff', label: 'Staff & PINs', view: StaffTab },
  { key: 'discounts', label: 'Discounts', view: DiscountsTab },
  { key: 'flags', label: 'Flags', view: FlagsTab },
] as const

type TabKey = (typeof TABS)[number]['key']

export default function CentralMarketSettingsPage() {
  const [tab, setTab] = useState<TabKey>('opening')

  // The overview banner and flag links point here with ?tab=. Read it after mount.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab')
    if (TABS.some((t) => t.key === wanted)) setTab(wanted as TabKey)
  }, [])

  const Active = TABS.find((t) => t.key === tab)!.view

  return (
    <div className="space-y-6">
      <CmNav />
      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={cn('px-4 py-2.5 text-sm -mb-px border-b-2 whitespace-nowrap transition-colors',
              tab === t.key ? 'border-[#0A0A0A] text-gray-900 font-medium' : 'border-transparent text-gray-500 hover:text-gray-800')}>
            {t.label}
          </button>
        ))}
      </div>
      <Active />
    </div>
  )
}
