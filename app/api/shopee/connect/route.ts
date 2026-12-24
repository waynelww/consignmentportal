import { NextResponse, type NextRequest } from 'next/server'
import { requireOrdersAdmin } from '@/lib/orders/admin'
import { authPartnerUrl } from '@/lib/shopee/client'
import { shopeeConfig, shopeeRedirectUrl } from '@/lib/shopee/env'
import { SHOPEE_STATE_COOKIE, signShopeeState } from '@/lib/shopee/server'

/** GET /api/shopee/connect — admin/ops only: sends the person to Shopee to allow XCMS (read-only use). */
export async function GET(request: NextRequest) {
  const back = (r: string) => NextResponse.redirect(`${request.nextUrl.origin}/admin/shopee/settings?shopee=${encodeURIComponent(r)}`)
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const cfg = shopeeConfig()
  if (cfg.missing.length) return back('missing-env')
  const state = signShopeeState()
  const redirect = `${shopeeRedirectUrl()}?state=${encodeURIComponent(state)}`
  const res = NextResponse.redirect(authPartnerUrl(cfg, redirect))
  res.cookies.set(SHOPEE_STATE_COOKIE, state, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 900 })
  return res
}
