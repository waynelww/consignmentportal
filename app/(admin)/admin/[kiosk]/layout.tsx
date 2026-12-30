import { notFound } from 'next/navigation'
import { routedKioskByAdmin } from '@/lib/cm/kiosks'

// Admin pages of every kiosk except Central Market (/admin/central-market keeps its own route):
// /admin/sunway and any kiosk added to lib/cm/kiosks.ts. Each page re-exports the Central Market
// page; the URL picks the kiosk. Any other /admin/<x> that reaches here is not a kiosk: 404.
export default async function KioskAdminLayout({ children, params }: { children: React.ReactNode; params: Promise<{ kiosk: string }> }) {
  const { kiosk } = await params
  if (!routedKioskByAdmin(kiosk)) notFound()
  return children
}
