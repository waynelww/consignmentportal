'use client'

import { Suspense } from 'react'
import { HistoryPage } from '@/components/admin/central-market/pt-pay'

export default function Page() {
  return <Suspense fallback={null}><HistoryPage /></Suspense>
}
