import { requireOrdersPage } from '@/lib/orders/admin'
import { ShopeeOrders } from '@/components/shopee/shopee-orders'

export const dynamic = 'force-dynamic'

export default async function ShopeeOrdersPage() {
  await requireOrdersPage()
  return <ShopeeOrders />
}
