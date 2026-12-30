import { notFound } from 'next/navigation'
import { CmApp } from '@/components/cm/pos/CmApp'
import { routedKioskByTill } from '@/lib/cm/kiosks'

// QR handover at a kiosk (same as /cm/handover/[token]). The token only works at the kiosk it
// was made at: the server looks it up for this kiosk.
export default async function KioskHandoverPage({ params }: { params: Promise<{ till: string; token: string }> }) {
  const { till, token } = await params
  const k = routedKioskByTill(till)
  if (!k) notFound()
  return <CmApp handoverToken={token} kiosk={k.code} />
}
