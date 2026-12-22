import { requireOrdersPage } from '@/lib/orders/admin'
import { CsConversationPage } from '@/components/cs/cs-conversation'

export const dynamic = 'force-dynamic'

export default async function CsConversation({ params }: { params: Promise<{ id: string }> }) {
  await requireOrdersPage()
  const { id } = await params
  return <CsConversationPage id={id} />
}
