import { requireOrdersPage } from '@/lib/orders/admin'
import { ShopeeSettings } from '@/components/shopee/shopee-settings'

export const dynamic = 'force-dynamic'

export default async function ShopeeSettingsPage() {
  await requireOrdersPage()
  return <ShopeeSettings />
}
