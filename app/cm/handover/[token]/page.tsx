import { CmApp } from '@/components/cm/pos/CmApp'

// The incoming PT opens this from the QR code on the outgoing PT's till. Public like /cm:
// the PT signs in with their own PIN, then the server checks the token (single use, expiry).
export default async function CmHandoverPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <CmApp handoverToken={token} />
}
