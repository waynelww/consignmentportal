import { requireOrdersPage } from '@/lib/orders/admin'
import { OrdersDashboard } from '@/components/orders/orders-dashboard'

export const dynamic = 'force-dynamic'

export default async function OrdersPage() {
  await requireOrdersPage()
  return <OrdersDashboard />
}
