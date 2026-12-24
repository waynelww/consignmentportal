import { requireOrdersPage } from '@/lib/orders/admin'
import { TikTokSettings } from '@/components/tiktok/tiktok-settings'

export const dynamic = 'force-dynamic'

export default async function TikTokSettingsPage() {
  await requireOrdersPage()
  return <TikTokSettings />
}
