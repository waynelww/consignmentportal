import { CmApp } from '@/components/cm/pos/CmApp'

// QR handover at Sunway Pyramid (same as /cm/handover/[token]). The token only works at the
// kiosk it was made at: the server looks it up for this kiosk.
export default async function SunwayHandoverPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <CmApp handoverToken={token} kiosk="sunway" />
}
