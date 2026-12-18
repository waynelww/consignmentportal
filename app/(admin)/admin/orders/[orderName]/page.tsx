import { requireOrdersPage } from '@/lib/orders/admin'
import { OrderDetail } from '@/components/orders/order-detail'

export const dynamic = 'force-dynamic'

export default async function OrderPage({ params }: { params: Promise<{ orderName: string }> }) {
  await requireOrdersPage()
  const { orderName } = await params
  return <OrderDetail orderName={decodeURIComponent(orderName)} />
}
