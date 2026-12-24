import { NextResponse, type NextRequest } from 'next/server'
import { requireOrdersAdmin } from '@/lib/orders/admin'
import { authorizeUrl } from '@/lib/tiktok/client'
import { tiktokConfig } from '@/lib/tiktok/env'
import { TIKTOK_STATE_COOKIE, signTikTokState } from '@/lib/tiktok/server'

/** GET /api/tiktok/connect — admin/ops only: sends the person to TikTok Shop to allow XCMS (read-only use). */
export async function GET(request: NextRequest) {
  const back = (r: string) => NextResponse.redirect(`${request.nextUrl.origin}/admin/tiktok/settings?tiktok=${encodeURIComponent(r)}`)
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const cfg = tiktokConfig()
  if (cfg.missing.length) return back('missing-env')
  const state = signTikTokState()
  const res = NextResponse.redirect(authorizeUrl(cfg, state))
  res.cookies.set(TIKTOK_STATE_COOKIE, state, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 1800 })
  return res
}
