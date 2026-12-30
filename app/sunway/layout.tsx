import type { Metadata, Viewport } from 'next'

// Sunway Pyramid phone POS: the same till as Central Market (/cm), for the Sunway kiosk.
// Public (proxy.ts skips /sunway); PT PIN login is the only gate.
export const metadata: Metadata = {
  title: 'Sunway Pyramid POS',
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  themeColor: '#ffffff',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default function SunwayLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-[100dvh] bg-gray-100">{children}</div>
}
