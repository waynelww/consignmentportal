import { requireOrdersPage } from '@/lib/orders/admin'
import { CsInbox } from '@/components/cs/cs-inbox'

export const dynamic = 'force-dynamic'

export default async function CsPage() {
  await requireOrdersPage()
  return <CsInbox />
}
