'use client'

import { Suspense } from 'react'
import { RosterPage } from '@/components/admin/central-market/pt-pay'

export default function Page() {
  return <Suspense fallback={null}><RosterPage /></Suspense>
}
