import { requireOrdersPage } from '@/lib/orders/admin'
import { CsSopsPage } from '@/components/cs/cs-sops'

export const dynamic = 'force-dynamic'

export default async function CsSops() {
  await requireOrdersPage()
  return <CsSopsPage />
}
