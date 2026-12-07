import type { Metadata, Viewport } from 'next'
import { LayoutShareView } from '@/components/layout/LayoutShareView'

// Public view-only layout (no login). The token in the URL is the only key.
export const metadata: Metadata = {
  title: 'Event layout (view only) · XCMS',
  robots: { index: false, follow: false },
}

// Pinch-zoom stays on for the picture (the root layout blocks it).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
}

export default async function LayoutViewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <LayoutShareView token={token} />
}
