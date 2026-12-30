import type { Metadata, Viewport } from 'next'
import { notFound } from 'next/navigation'
import { routedKioskByTill } from '@/lib/cm/kiosks'

// Every kiosk till except Central Market (/cm keeps its own route): /sunway and any kiosk added
// to lib/cm/kiosks.ts. The same till code as /cm; the route decides the kiosk. Public
// (proxy.ts lets kiosk till paths through); PT PIN login is the only gate. Any other top-level
// path that reaches here is not a kiosk: 404.
export async function generateMetadata({ params }: { params: Promise<{ till: string }> }): Promise<Metadata> {
  const { till } = await params
  const k = routedKioskByTill(till)
  return { title: k ? `${k.name} POS` : 'Not found', robots: { index: false, follow: false } }
}

export const viewport: Viewport = {
  themeColor: '#ffffff',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default async function KioskTillLayout({ children, params }: { children: React.ReactNode; params: Promise<{ till: string }> }) {
  const { till } = await params
  if (!routedKioskByTill(till)) notFound()
  return <div className="min-h-[100dvh] bg-gray-100">{children}</div>
}
