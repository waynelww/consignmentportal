'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { CmNav, useAdminKiosk } from '@/components/admin/central-market/ui'
import { DEFAULT_KIOSK, KIOSKS } from '@/lib/cm/kiosks'
import { DiscountsTab, FlagsTab, GiftSetTab, OpeningTab, ParTab, SkusTab, StaffTab } from '@/components/admin/central-market/settings-tabs'
import { cn } from '@/lib/utils'

// Staff & PINs and Discounts are shared by every kiosk: they live on the Central Market page,
// and the other kiosks' Settings link there.
function Shared({ what, tab }: { what: string; tab: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white text-sm px-4 py-3" data-testid={`shared-${tab}`}>
      <p className="text-gray-700">{what} are shared by every kiosk ({KIOSKS.map((k) => k.name).join(', ')}). One PIN works at every kiosk.</p>
      <Link href={`/admin/central-market/settings?tab=${tab}`} className="underline font-medium mt-1 inline-block">Open {what.toLowerCase()}</Link>
    </div>
  )
}
const SharedStaff = () => <Shared what="Staff & PINs" tab="staff" />
const SharedDiscounts = () => <Shared what="Discounts" tab="discounts" />

const TABS = [
  { key: 'opening', label: 'Go-live opening count', view: OpeningTab },
  { key: 'skus', label: 'SKU list', view: SkusTab },
  { key: 'par', label: 'Par & defaults', view: ParTab },
  { key: 'staff', label: 'Staff & PINs', view: StaffTab },
  { key: 'discounts', label: 'Discounts', view: DiscountsTab },
  { key: 'flags', label: 'Flags', view: FlagsTab },
  { key: 'gift', label: 'Gift set', view: GiftSetTab },
] as const

type TabKey = (typeof TABS)[number]['key']

export default function CentralMarketSettingsPage() {
  const kiosk = useAdminKiosk()
  const [tab, setTab] = useState<TabKey>('opening')

  // The overview banner and flag links point here with ?tab=. Read it after mount.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab')
    if (TABS.some((t) => t.key === wanted)) setTab(wanted as TabKey)
  }, [])

  const shared = kiosk.code !== DEFAULT_KIOSK
  const Active = shared && tab === 'staff' ? SharedStaff : shared && tab === 'discounts' ? SharedDiscounts : TABS.find((t) => t.key === tab)!.view

  return (
    <div className="space-y-6">
      <CmNav />
      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={cn('px-4 py-2.5 text-sm -mb-px border-b-2 whitespace-nowrap transition-colors',
              tab === t.key ? 'border-[#0A0A0A] text-gray-900 font-medium' : 'border-transparent text-gray-500 hover:text-gray-800')}>
            {t.label}{(t.key === 'staff' || t.key === 'discounts') && <span className="ml-1 text-[10px] text-gray-400">(shared)</span>}
          </button>
        ))}
      </div>
      <Active />
    </div>
  )
}
