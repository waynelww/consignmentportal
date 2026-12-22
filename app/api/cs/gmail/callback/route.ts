import { NextResponse, type NextRequest } from 'next/server'
import { requireOrdersAdmin } from '@/lib/orders/admin'
import { connectGmail, GmailScopeMissing, GmailWrongAccount, verifyState } from '@/lib/cs/gmail'

const STATE_COOKIE = 'xcms_cs_gmail_state'

/** GET /api/cs/gmail/callback — Google sends the person back here after "Allow". */
export async function GET(request: NextRequest) {
  const back = (r: string) => {
    const res = NextResponse.redirect(`${request.nextUrl.origin}/admin/cs/settings?gmail=${encodeURIComponent(r)}`)
    res.cookies.set(STATE_COOKIE, '', { path: '/', maxAge: 0 })
    return res
  }
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return back('not-admin')
  const sp = request.nextUrl.searchParams
  if (sp.get('error')) return back('cancelled')
  const code = sp.get('code')
  if (!code || !verifyState(sp.get('state'), request.cookies.get(STATE_COOKIE)?.value)) return back('bad-state')
  try {
    await connectGmail(auth.db, code)
    await auth.db.from('cs_events').insert({ conversation_id: null, kind: 'gmail_connected', actor: auth.name, body: 'Gmail connected' })
    return back('connected')
  } catch (e) {
    if (e instanceof GmailWrongAccount) return back('wrong-account')
    if (e instanceof GmailScopeMissing) return back('gmail-box-not-ticked')
    console.error('[cs gmail callback]', e instanceof Error ? e.message : 'failed')
    return back('failed')
  }
}
