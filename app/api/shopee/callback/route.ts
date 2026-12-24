import { NextResponse, type NextRequest } from 'next/server'
import { requireOrdersAdmin } from '@/lib/orders/admin'
import { shopeeConfig } from '@/lib/shopee/env'
import { ShopeeError } from '@/lib/shopee/errors'
import { REFRESH_TOKEN_LIFE_MS } from '@/lib/shopee/client'
import { SHOPEE_STATE_COOKIE, shopeeClientFor, verifyShopeeState } from '@/lib/shopee/server'
import { hrSecretsShopeeStore } from '@/lib/shopee/store'

/** GET /api/shopee/callback — Shopee sends the person back here with ?code&shop_id (and our state). */
export async function GET(request: NextRequest) {
  const back = (r: string) => {
    const res = NextResponse.redirect(`${request.nextUrl.origin}/admin/shopee/settings?shopee=${encodeURIComponent(r)}`)
    res.cookies.set(SHOPEE_STATE_COOKIE, '', { path: '/', maxAge: 0 })
    return res
  }
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return back('not-admin')
  const cfg = shopeeConfig()
  if (cfg.missing.length) return back('missing-env')
  const sp = request.nextUrl.searchParams
  if (!verifyShopeeState(sp.get('state'), request.cookies.get(SHOPEE_STATE_COOKIE)?.value)) return back('bad-state')
  const code = sp.get('code')
  const shopId = Number(sp.get('shop_id'))
  if (!code || !shopId) return back('cancelled')
  try {
    const client = shopeeClientFor(auth.db, cfg)
    const t = await client.exchangeCode(code, shopId)
    const store = hrSecretsShopeeStore(auth.db)
    await store.clear()
    await store.save({
      shopId, accessToken: t.accessToken, refreshToken: t.refreshToken, accessExpiresAt: t.accessExpiresAt,
      refreshExpiresAt: Date.now() + REFRESH_TOKEN_LIFE_MS, connectedAt: new Date().toISOString(), env: cfg.env, status: null,
    })
    try {
      const info = await client.shopInfo()
      if (info.shopName) await store.save({ shopName: info.shopName })
    } catch {
      return back('connected-no-name')
    }
    console.info(`[shopee] shop connected (${cfg.env})`)
    return back('connected')
  } catch (e) {
    console.error('[shopee callback] failed:', e instanceof ShopeeError ? e.code ?? e.kind : 'error')
    return back(e instanceof ShopeeError && e.kind === 'busy' ? 'busy' : 'failed')
  }
}
