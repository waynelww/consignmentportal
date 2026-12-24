// TikTok Shop API signing (checked against partner.tiktokshop.com "Sign your API request", 2026-12-24):
//   1. every query param except `sign` and `access_token`, sorted by key, joined as key+value
//   2. path + that string
//   3. + the exact request body when content-type is not multipart/form-data
//   4. wrapped with app_secret on both ends
//   5. HMAC-SHA256 keyed with app_secret, lowercase hex
// The access token goes in the x-tts-access-token header and is not signed. timestamp = unix seconds.
// Doc example: secret e59af819cc, GET /authorization/202309/shops, app_key 29a39d, timestamp 1623812664
//   → b596b73e0cc6de07ac26f036364178ab16b0a907af13d43f0a0cd2345f582dc8
import { createHmac } from 'node:crypto'

export function signBase(secret: string, path: string, query: Record<string, string>, body = ''): string {
  const params = Object.keys(query).filter((k) => k !== 'sign' && k !== 'access_token').sort().map((k) => `${k}${query[k]}`).join('')
  return `${secret}${path}${params}${body}${secret}`
}

export function tiktokSign(secret: string, path: string, query: Record<string, string>, body = ''): string {
  return createHmac('sha256', secret).update(signBase(secret, path, query, body)).digest('hex')
}

export const unixNow = (now = Date.now()) => Math.floor(now / 1000)
