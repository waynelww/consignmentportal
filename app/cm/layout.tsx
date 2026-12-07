import type { Metadata, Viewport } from 'next'

// Central Market phone POS. Public (proxy.ts skips /cm); PT PIN login is the only gate.
export const metadata: Metadata = {
  title: 'Central Market POS',
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  themeColor: '#ffffff',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default function CmLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-[100dvh] bg-gray-100">{children}</div>
}
