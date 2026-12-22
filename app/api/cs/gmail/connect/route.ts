import { NextResponse, type NextRequest } from 'next/server'
import { requireOrdersAdmin } from '@/lib/orders/admin'
import { gmailAuthUrl, missingGmailEnv, signState } from '@/lib/cs/gmail'

const STATE_COOKIE = 'xcms_cs_gmail_state'

/** GET /api/cs/gmail/connect — sends admin/ops to Google to allow XCMS into info@xocks.co. */
export async function GET(request: NextRequest) {
  const back = (r: string) => NextResponse.redirect(`${request.nextUrl.origin}/admin/cs/settings?gmail=${encodeURIComponent(r)}`)
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return back('not-admin')
  if (missingGmailEnv().length) return back('missing-env')
  const state = signState()
  const res = NextResponse.redirect(gmailAuthUrl(state))
  res.cookies.set(STATE_COOKIE, state, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 600 })
  return res
}
