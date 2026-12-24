import { requireOrdersPage } from '@/lib/orders/admin'
import { ShopeeOrder } from '@/components/shopee/shopee-order'

export const dynamic = 'force-dynamic'

export default async function ShopeeOrderPage({ params }: { params: Promise<{ orderSn: string }> }) {
  await requireOrdersPage()
  const { orderSn } = await params
  return <ShopeeOrder orderSn={decodeURIComponent(orderSn)} />
}
