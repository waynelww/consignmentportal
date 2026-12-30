import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { isTillPath } from '@/lib/cm/kiosks'

const OFFLINE_SALES_PATH = '/admin/offline-sales'

// Shared-credentials Basic Auth gate. Used for tools we want to share with
// the team (and external partners) without giving them an XCMS account.
function basicAuthGate(request: NextRequest, realm: string, userEnv: string, passEnv: string) {
  const expectedUser = process.env[userEnv]
  const expectedPass = process.env[passEnv]
  if (!expectedUser || !expectedPass) {
    return new NextResponse(`${realm} is not configured. Set ${userEnv} and ${passEnv} env vars.`, { status: 503 })
  }
  const header = request.headers.get('authorization') || ''
  const expected = `Basic ${btoa(`${expectedUser}:${expectedPass}`)}`
  if (header !== expected) {
    return new NextResponse('Authentication required', {
      status: 401,
      headers: { 'WWW-Authenticate': `Basic realm="${realm}"` },
    })
  }
  return null
}

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname

  // Public tools gated by shared credentials (no XCMS account required).
  if (path === '/oem-calculator.html') {
    const denied = basicAuthGate(request, 'OEM Calculator', 'CALC_USER', 'CALC_PASS')
    if (denied) return denied
    return NextResponse.next()
  }

  // Xocks Gang registration — fully public (QR code on the thank-you card),
  // no XCMS session involved. Its own API routes (/api/gang/*) do their own
  // rate limiting; skip the session/redirect machinery entirely here.
  if (path.startsWith('/gang')) {
    return NextResponse.next()
  }

  // Xocks Card (CRM) — public page /card and its public API /api/crm/* (registration only).
  // The admin side lives under /admin/crm and /api/admin/crm and keeps the normal session check.
  if (path === '/card' || path.startsWith('/card/') || path.startsWith('/api/crm/')) {
    return NextResponse.next()
  }

  // Beat The Speed event leaderboard — public display (/speed) + access-code
  // gated game-master console (/speed/admin). The code is checked inside
  // /api/speed/admin itself, so no session machinery here either.
  if (path.startsWith('/speed')) {
    return NextResponse.next()
  }

  // Staff HR link — its own shared link password + personal PIN, checked by
  // /api/hr-portal/* (lib/hr/portal-session.ts). No XCMS session involved.
  if (path === '/hr' || path.startsWith('/hr/')) {
    return NextResponse.next()
  }

  // Event POS link — part-timer tile + 4-digit PIN, checked by
  // /api/pos/[eventId]/* (lib/pos/session.ts). No XCMS session involved.
  if (path === '/pos' || path.startsWith('/pos/')) {
    return NextResponse.next()
  }

  // Central Market PIN POS — its own public route (not the event POS). The PT
  // screens use the xcms_cm PIN cookie checked by /api/cm/* (lib/cm/session.ts).
  // /api/admin/cm/* is NOT public: admin pages run the normal session + role check.
  // Kiosk tills: /cm (Central Market), /sunway (Sunway Pyramid) and any kiosk in lib/cm/kiosks.ts.
  if (isTillPath(path)) {
    return NextResponse.next()
  }

  // Event layout view-only link — the unguessable token is the only key,
  // checked by /api/layout-view/[token]. No XCMS session involved.
  if (path.startsWith('/layout-view/') || path.startsWith('/api/layout-view/')) {
    return NextResponse.next()
  }

  // Static assets in /public (images etc.) are always public.
  if (/\.(?:png|jpg|jpeg|svg|webp|ico)$/.test(path)) {
    return NextResponse.next()
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // Cron/bot endpoints authenticate with CRON_SECRET / BOT_API_KEY, the
  // public Gang API carries no session cookie, and the WhatsApp webhook is
  // called by Meta (verify-token + signature checked in the handler) — skip
  // the session machinery entirely for all of them.
  if (
    path.startsWith('/api/cron') ||
    path.startsWith('/api/bot') ||
    path.startsWith('/api/gang') ||
    path.startsWith('/api/speed') ||
    path.startsWith('/api/hr-portal') ||
    path.startsWith('/api/pos/') ||
    path.startsWith('/api/cm/') ||
    path.startsWith('/api/wa/webhook')
  ) {
    return supabaseResponse
  }

  // getUser() must run for EVERY cookied request (pages AND api): it is what
  // refreshes an expiring session and writes the rotated tokens back to the
  // browser. Skipping it for /api routes caused random logouts — the route
  // handler would consume the one-time refresh token server-side without
  // being able to persist the new one, so the browser's next navigation
  // presented a dead token and got bounced to /login.
  const { data: { user } } = await supabase.auth.getUser()

  // API routes do their own authz — just pass through with fresh cookies.
  if (path.startsWith('/api/')) {
    return supabaseResponse
  }

  const isAuthPage = path.startsWith('/login')
  const isAdminPage = path.startsWith('/admin')
  const isStorePage = path.startsWith('/store')
  // The password-reset email link lands here logged OUT (with ?code=… or a
  // #token fragment that the page turns into a session), so it must not be
  // bounced to /login — that dropped the code and broke every reset link.
  // Exact path only — nothing else is let through logged out.
  const isResetPage = path === '/reset-password' || path === '/reset-password/'

  if (!user && !isAuthPage && !isResetPage) {
    const login = new URL('/login', request.url)
    // The home-screen app opens on this page: after signing in, go back to it (login page reads ?next=).
    if (path === OFFLINE_SALES_PATH) login.searchParams.set('next', OFFLINE_SALES_PATH)
    return NextResponse.redirect(login)
  }

  // Role lookup with cookie cache — saves a DB query on every page
  // navigation. The cookie is bound to the user id so a different account
  // logging in on the same browser never reads a stale role. Tampering only
  // affects redirect routing; all data access is enforced by RLS + API auth.
  const ROLE_COOKIE = 'xcms-role'

  async function getRole(): Promise<string | null> {
    if (!user) return null
    const cached = request.cookies.get(ROLE_COOKIE)?.value
    if (cached) {
      const [uid, role] = cached.split(':')
      if (uid === user.id && role) return role
    }
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profile?.role) {
      supabaseResponse.cookies.set(ROLE_COOKIE, `${user.id}:${profile.role}`, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24, // 24h — re-validates daily in case a role changes
      })
    }
    return profile?.role ?? null
  }

  if (user && isAuthPage) {
    const role = await getRole()
    const dest = role === 'store_owner' ? '/store/dashboard' : '/admin/dashboard'
    return NextResponse.redirect(new URL(dest, request.url))
  }

  if (user && isAdminPage) {
    if ((await getRole()) === 'store_owner') {
      return NextResponse.redirect(new URL('/store/dashboard', request.url))
    }
  }

  if (user && isStorePage) {
    if ((await getRole()) !== 'store_owner') {
      return NextResponse.redirect(new URL('/admin/dashboard', request.url))
    }
  }

  return supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|manifest.json|manifest-sales.json|icon-|.*\\.(?:png|jpg|jpeg|svg|webp|ico)$).*)'],
}
