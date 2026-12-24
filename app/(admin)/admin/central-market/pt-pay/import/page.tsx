'use client'

import { Suspense } from 'react'
import { ImportPage } from '@/components/admin/central-market/pt-pay'

export default function Page() {
  return <Suspense fallback={null}><ImportPage /></Suspense>
}
