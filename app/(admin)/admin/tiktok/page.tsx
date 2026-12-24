import { requireOrdersPage } from '@/lib/orders/admin'
import { TikTokOrders } from '@/components/tiktok/tiktok-orders'

export const dynamic = 'force-dynamic'

export default async function TikTokOrdersPage() {
  await requireOrdersPage()
  return <TikTokOrders />
}
