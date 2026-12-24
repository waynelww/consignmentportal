import { NextResponse, type NextRequest } from 'next/server'
import { requireOrdersAdmin } from '@/lib/orders/admin'
import { pickShop } from '@/lib/tiktok/client'
import { tiktokConfig } from '@/lib/tiktok/env'
import { TikTokError } from '@/lib/tiktok/errors'
import { TIKTOK_STATE_COOKIE, tiktokClientFor, verifyTikTokState } from '@/lib/tiktok/server'
import { hrSecretsTikTokStore } from '@/lib/tiktok/token'

/**
 * GET /api/tiktok/callback — TikTok sends the person back here with ?code&state (the redirect URL
 * registered on the app). Checks the state, swaps the code for tokens, reads the authorised shops
 * (shop id + cipher), saves both hr_secrets rows, then returns to Settings.
 */
export async function GET(request: NextRequest) {
  const back = (r: string) => {
    const res = NextResponse.redirect(`${request.nextUrl.origin}/admin/tiktok/settings?tiktok=${encodeURIComponent(r)}`)
    res.cookies.set(TIKTOK_STATE_COOKIE, '', { path: '/', maxAge: 0 })
    return res
  }
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return back('not-admin')
  const cfg = tiktokConfig()
  if (cfg.missing.length) return back('missing-env')
  const sp = request.nextUrl.searchParams
  if (!verifyTikTokState(sp.get('state'), request.cookies.get(TIKTOK_STATE_COOKIE)?.value)) return back('bad-state')
  const code = sp.get('code')
  if (sp.get('error') || !code || code === 'null') return back('cancelled')
  try {
    const client = tiktokClientFor(auth.db, cfg)
    const tokens = await client.exchangeCode(code)
    const shop = pickShop(await client.shopsWithToken(tokens.accessToken))
    if (!shop) return back('no-shop')
    const store = hrSecretsTikTokStore(auth.db)
    await store.clear()
    await store.saveShop(shop)
    await store.saveTokens(tokens)
    console.info('[tiktok] shop connected')
    return back('connected')
  } catch (e) {
    console.error('[tiktok callback] failed:', e instanceof TikTokError ? e.code ?? e.kind : 'error')
    if (e instanceof TikTokError && e.kind === 'scope') return back('scope')
    return back(e instanceof TikTokError && e.kind === 'busy' ? 'busy' : 'failed')
  }
}
