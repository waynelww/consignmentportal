import type { Metadata } from 'next'
import OfflineSales from '@/components/offline-sales/OfflineSales'

// Its own manifest, so "Add to Home Screen" from here opens straight on this page
// (the portal's main manifest opens the store dashboard).
export const metadata: Metadata = {
  title: 'Offline sales · XCMS',
  manifest: '/manifest-sales.json',
  appleWebApp: { capable: true, statusBarStyle: 'black', title: 'Xocks Sales' },
}

export default function OfflineSalesPage() {
  return <OfflineSales />
}
