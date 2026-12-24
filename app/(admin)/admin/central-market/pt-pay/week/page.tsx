'use client'

import { Suspense } from 'react'
import { WeekPage } from '@/components/admin/central-market/pt-pay'

export default function Page() {
  return <Suspense fallback={null}><WeekPage /></Suspense>
}
