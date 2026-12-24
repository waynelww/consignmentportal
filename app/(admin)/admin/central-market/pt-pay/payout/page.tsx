'use client'

import { Suspense } from 'react'
import { PayoutPage } from '@/components/admin/central-market/pt-pay'

export default function Page() {
  return <Suspense fallback={null}><PayoutPage /></Suspense>
}
