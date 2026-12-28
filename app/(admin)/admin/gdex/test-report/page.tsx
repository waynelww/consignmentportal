import { requireOrdersPage } from '@/lib/orders/admin'
import { GdexTestReport } from '@/components/gdex/gdex-test-report'

export const dynamic = 'force-dynamic'

export default async function GdexTestReportPage() {
  await requireOrdersPage()
  return <GdexTestReport />
}
