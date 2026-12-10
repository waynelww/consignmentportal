import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { CardRegister } from './CardRegister'

// Xocks Card — public. ONE QR code points here for every card: https://consignmentportal.vercel.app/card
// Every visit is logged to crm_scans (time, user agent, optional ?src=).
export const metadata: Metadata = {
  title: 'Xocks Card',
  description: 'Get your Xocks Card: 10% off your next order.',
}
export const viewport: Viewport = { themeColor: '#0b0b0b', width: 'device-width', initialScale: 1 }
export const dynamic = 'force-dynamic'

export default async function CardPage({ searchParams }: { searchParams: Promise<{ src?: string | string[] }> }) {
  const sp = await searchParams
  const rawSrc = Array.isArray(sp.src) ? sp.src[0] : sp.src
  const src = typeof rawSrc === 'string' ? rawSrc.trim().slice(0, 60) || null : null
  const db = createAdminClient()

  const h = await headers()
  // The scan log must never break the page.
  await db.from('crm_scans').insert({ user_agent: h.get('user-agent')?.slice(0, 300) ?? null, src })
    .then(({ error }) => { if (error) console.error('[crm scan log]', error.message) }, (err) => console.error('[crm scan log]', err))

  const { data: stores } = await db
    .from('crm_stores').select('id, name, type').eq('active', true).order('sort').order('name')

  return <CardRegister stores={(stores ?? []) as { id: string; name: string; type: 'official' | 'consignment' | 'pop_up' | 'gym' }[]} src={src} />
}
