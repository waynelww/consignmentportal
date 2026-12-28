import { requireOrdersPage } from '@/lib/orders/admin'
import { GdexPickups } from '@/components/gdex/gdex-pickups'

export const dynamic = 'force-dynamic'

export default async function GdexPickupsPage() {
  await requireOrdersPage()
  return <GdexPickups />
}
