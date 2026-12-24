import { requireOrdersPage } from '@/lib/orders/admin'
import { TikTokOrder } from '@/components/tiktok/tiktok-order'

export const dynamic = 'force-dynamic'

export default async function TikTokOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  await requireOrdersPage()
  const { orderId } = await params
  return <TikTokOrder orderId={decodeURIComponent(orderId)} />
}
