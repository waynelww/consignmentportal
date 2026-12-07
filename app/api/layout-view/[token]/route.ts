import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { buildPublicView } from '@/lib/layout/server'

// Public, no login. The token is the only key: 32 random characters. Unknown
// or regenerated tokens get the same 404, so the link cannot be probed.
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!z.string().regex(/^[A-Za-z0-9_-]{20,64}$/).safeParse(token).success) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  try {
    const svc = await createServiceClient()
    const view = await buildPublicView(svc, token)
    if (!view) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Could not load the layout. Try again.' }, { status: 500 })
  }
}
