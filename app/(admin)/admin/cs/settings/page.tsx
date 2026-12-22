import { requireOrdersPage } from '@/lib/orders/admin'
import { CsSettingsPage } from '@/components/cs/cs-settings'

export const dynamic = 'force-dynamic'

export default async function CsSettings() {
  await requireOrdersPage()
  return <CsSettingsPage />
}
