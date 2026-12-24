'use client'

import { Suspense } from 'react'
import { StaffPage } from '@/components/admin/central-market/pt-pay'

export default function Page() {
  return <Suspense fallback={null}><StaffPage /></Suspense>
}
