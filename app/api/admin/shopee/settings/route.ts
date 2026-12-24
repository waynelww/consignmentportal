/**
 * GET  /api/admin/shopee/settings — connection status for the settings page (never a token).
 * POST /api/admin/shopee/settings {action:'test'} — get_shop_info, returns the name.
 *                                 {action:'disconnect'} — clears the Shopee rows in hr_secrets.
 * Admin + ops only.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { shopeeConfig, shopeeRedirectUrl } from '@/lib/shopee/env'
import { shopeeErrorMessage, shopeeHttpStatus } from '@/lib/shopee/errors'
import { publicStatus, shopeeClientFor } from '@/lib/shopee/server'
import { hrSecretsShopeeStore } from '@/lib/shopee/store'

export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const cfg = shopeeConfig()
  const conn = await hrSecretsShopeeStore(auth.db).load()
  return json(publicStatus(cfg, conn, shopeeRedirectUrl()))
}

export async function POST(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const body = (await request.json().catch(() => ({}))) as { action?: string }
  if (body.action === 'disconnect') {
    await hrSecretsShopeeStore(auth.db).clear()
    console.info('[shopee] disconnected by a person')
    return json({ ok: true })
  }
  if (body.action === 'test') {
    try {
      const client = shopeeClientFor(auth.db)
      const info = await client.shopInfo()
      if (info.shopName) await hrSecretsShopeeStore(auth.db).save({ shopName: info.shopName })
      return json({ ok: true, shopName: info.shopName, region: info.region })
    } catch (e) {
      const m = shopeeErrorMessage(e)
      return json({ error: m.text, action: m.action, kind: m.kind }, shopeeHttpStatus(e))
    }
  }
  return json({ error: 'Unknown action' }, 400)
}
