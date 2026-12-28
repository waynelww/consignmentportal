// The consignment note PDF (admin + ops): a 5-minute signed URL to the private gdex-cn bucket.
import { NextResponse } from 'next/server'
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { loadPickup, pdfSignedUrl } from '@/lib/gdex/pickups'

const UUID = /^[0-9a-f-]{36}$/i

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!UUID.test(id)) return json({ error: 'Not found' }, 404)
  const p = await loadPickup(auth.db, id)
  if (!p) return json({ error: 'Not found' }, 404)
  const url = await pdfSignedUrl(auth.db, p)
  if (!url) return json({ error: 'No consignment note yet: press "Get consignment note"' }, 404)
  return NextResponse.redirect(url, { status: 302, headers: { 'cache-control': 'no-store' } })
}
