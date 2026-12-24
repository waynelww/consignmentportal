// Shopee Open API v2 signing: sign = HMAC-SHA256 (hex, lowercase) with the partner key of
//   public calls (auth):  partner_id + api_path + timestamp
//   shop calls:           partner_id + api_path + timestamp + access_token + shop_id
// timestamp = unix seconds. The partner key never leaves the server.
import { createHmac } from 'node:crypto'

export const hmacHex = (key: string, base: string) => createHmac('sha256', key).update(base).digest('hex')

export function signPublic(partnerKey: string, partnerId: number | string, path: string, timestamp: number): string {
  return hmacHex(partnerKey, `${partnerId}${path}${timestamp}`)
}

export function signShop(partnerKey: string, partnerId: number | string, path: string, timestamp: number, accessToken: string, shopId: number | string): string {
  return hmacHex(partnerKey, `${partnerId}${path}${timestamp}${accessToken}${shopId}`)
}

export const unixNow = (now = Date.now()) => Math.floor(now / 1000)
