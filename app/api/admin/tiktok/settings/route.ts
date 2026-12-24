/**
 * GET  /api/admin/tiktok/settings — connection status for the settings page (never a token or cipher).
 * POST /api/admin/tiktok/settings {action:'test'} — Get Authorized Shops, returns the shop name.
 *                                 {action:'disconnect'} — deletes the tiktok_* rows in hr_secrets.
 * Admin + ops only.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { pickShop } from '@/lib/tiktok/client'
import { tiktokConfig, tiktokRedirectUrl } from '@/lib/tiktok/env'
import { tiktokErrorMessage, tiktokHttpStatus } from '@/lib/tiktok/errors'
import { publicStatus, tiktokClientFor } from '@/lib/tiktok/server'
import { hrSecretsTikTokStore } from '@/lib/tiktok/token'

export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const cfg = tiktokConfig()
  const conn = await hrSecretsTikTokStore(auth.db).load()
  return json(publicStatus(cfg, conn, tiktokRedirectUrl()))
}

export async function POST(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const body = (await request.json().catch(() => ({}))) as { action?: string }
  if (body.action === 'disconnect') {
    await hrSecretsTikTokStore(auth.db).clear()
    console.info('[tiktok] disconnected by a person')
    return json({ ok: true })
  }
  if (body.action === 'test') {
    try {
      const store = hrSecretsTikTokStore(auth.db)
      const shops = await tiktokClientFor(auth.db).shops()
      const conn = await store.load()
      const same = shops.find((s) => s.shopId === conn?.shop.shopId) ?? pickShop(shops)
      if (!same) return json({ error: 'TikTok answered but lists no shop for this sign-in. Reconnect with the MAIN TikTok Shop login.', action: 'reconnect', kind: 'api' }, 409)
      // Keep the saved name / cipher current (TikTok can rotate the cipher).
      if (conn && same.shopId === conn.shop.shopId) await store.saveShop({ ...conn.shop, shopName: same.shopName, region: same.region, shopCipher: same.shopCipher })
      return json({ ok: true, shopName: same.shopName, shopId: same.shopId, region: same.region })
    } catch (e) {
      const m = tiktokErrorMessage(e)
      return json({ error: m.text, action: m.action, kind: m.kind }, tiktokHttpStatus(e))
    }
  }
  return json({ error: 'Unknown action' }, 400)
}
