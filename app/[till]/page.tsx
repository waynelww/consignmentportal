import { notFound } from 'next/navigation'
import { CmApp } from '@/components/cm/pos/CmApp'
import { routedKioskByTill } from '@/lib/cm/kiosks'

// A kiosk till (/sunway, ...): the Central Market till code, with the kiosk taken from the route.
export default async function KioskTillPage({ params }: { params: Promise<{ till: string }> }) {
  const { till } = await params
  const k = routedKioskByTill(till)
  if (!k) notFound()
  return <CmApp kiosk={k.code} />
}
