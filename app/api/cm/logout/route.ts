import { NextResponse } from 'next/server'
import { CM_COOKIE, cmCookieOptions } from '@/lib/cm/session'

export const dynamic = 'force-dynamic'

export async function POST() {
  const res = NextResponse.json({ ok: true })
  res.cookies.set(CM_COOKIE, '', cmCookieOptions(0))
  return res
}
