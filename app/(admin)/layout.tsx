'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  LayoutDashboard,
  Store,
  Package,
  Layers,
  RefreshCcw,
  Truck,
  DollarSign,
  BarChart2,
  Settings,
  User,
  LogOut,
  Bell,
  ChevronRight,
  Menu,
  X,
  Sparkles,
  Tag,
  Calculator,
  Wallet,
  Download,
  CalendarDays,
  Users,
  TrendingUp,
  MessageCircle,
  UserPlus,
  Briefcase,
  ClipboardCheck,
  LayoutGrid,
  CreditCard,
  ShoppingBasket,
  Boxes,
  Palette,
  PackageSearch,
  Inbox,
  ShoppingBag,
  Music2,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import type { Profile } from '@/types'
import { isHrAdminEmail } from '@/lib/hr/admins'
import { DEFAULT_KIOSK, KIOSKS, adminBase } from '@/lib/cm/kiosks'
import { toast } from 'sonner'
import dynamic from 'next/dynamic'
const AiAssistant = dynamic(() => import('@/components/AiAssistant'), { ssr: false })

// Sidebar sections, in display order. Every item keeps its href, icon and role flags.
const NAV_SECTIONS = [
  {
    section: 'Overview',
    items: [
      { label: 'Dashboard', href: '/admin/dashboard', icon: LayoutDashboard },
      { label: 'Offline sales', href: '/admin/offline-sales', icon: BarChart2 },
      { label: 'Orders', href: '/admin/orders', icon: PackageSearch },
      { label: 'Shopee orders', href: '/admin/shopee', icon: ShoppingBag },
      { label: 'TikTok orders', href: '/admin/tiktok', icon: Music2 },
      { label: 'Customer service', href: '/admin/cs', icon: Inbox },
      { label: 'GDEX pickups', href: '/admin/gdex', icon: Truck },
    ],
  },
  {
    section: 'Consignment',
    items: [
      { label: 'Onboarding', href: '/admin/onboarding', icon: UserPlus },
      { label: 'Stores', href: '/admin/stores', icon: Store },
      { label: 'Store Types', href: '/admin/store-types', icon: Tag },
      { label: 'Restock Queue', href: '/admin/restocks', icon: RefreshCcw },
      { label: 'Predictions', href: '/admin/predictions', icon: Sparkles },
      { label: 'Restock Calculator', href: '/admin/restock-calculator', icon: Calculator },
      { label: 'Delivery Orders', href: '/admin/delivery-orders', icon: Truck },
      { label: 'Payments', href: '/admin/payments', icon: Wallet },
      { label: 'Commissions', href: '/admin/commissions', icon: DollarSign },
      { label: 'Follow-ups', href: '/admin/followups', icon: ClipboardCheck },
      { label: 'Colour Catalogue', href: '/admin/catalogue', icon: Palette },
    ],
  },
  {
    section: 'Events',
    items: [
      { label: 'Events', href: '/admin/events', icon: CalendarDays },
      { label: 'Fixtures', href: '/admin/fixtures', icon: LayoutGrid },
      { label: 'Parts', href: '/admin/parts', icon: Boxes },
    ],
  },
  // One section per kiosk (Central Market, Sunway Pyramid, ...) from lib/cm/kiosks.ts: same
  // pages for every kiosk (one code path); the URL picks the kiosk.
  ...KIOSKS.map((k) => ({
    section: k.name,
    items: [{ label: k.name, href: adminBase(k.code), icon: ShoppingBasket }],
  })),
  {
    section: 'Xocks Card',
    items: [
      { label: 'Xocks Card', href: '/admin/crm', icon: CreditCard },
    ],
  },
  {
    section: 'Others',
    items: [
      { label: 'Products', href: '/admin/products', icon: Package },
      { label: 'Stock', href: '/admin/stock', icon: Layers },
      { label: 'Promos', href: '/admin/promos', icon: Tag },
      { label: 'OEM Calculator', href: '/admin/oem-calculator', icon: Calculator },
      { label: 'Xocks Gang', href: '/admin/gang', icon: Users },
      { label: 'WhatsApp', href: '/admin/whatsapp', icon: MessageCircle },
    ],
  },
  {
    section: 'HR',
    items: [
      { label: 'Staff HR link', href: '/hr', icon: Briefcase },
      { label: 'HR Admin', href: '/admin/hr/manage', icon: ClipboardCheck, hrAdminOnly: true },
    ],
  },
  {
    section: 'Analytics',
    items: [
      { label: 'Performance', href: '/admin/performance', icon: TrendingUp },
      { label: 'Monthly Sales', href: '/admin/reports', icon: BarChart2 },
      { label: 'Data Export', href: '/admin/exports', icon: Download },
    ],
  },
  {
    section: 'System',
    items: [
      { label: 'Settings', href: '/admin/settings', icon: Settings },
      { label: 'My Profile', href: '/admin/profile', icon: User },
    ],
  },
]

const NAV_OPEN_KEY = 'xcms_nav_sections_open'

const ALL_NAV_HREFS = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href))

/**
 * Is this nav item the current page? '/hr' is inside '/admin/hr/manage', so it needs an exact
 * match. When a longer nav address also matches, only that one is active.
 */
function isNavActive(pathname: string, href: string): boolean {
  if (href === '/hr') return pathname === href
  if (!pathname.includes(href)) return false
  return !ALL_NAV_HREFS.some((h) => h !== href && h.startsWith(href + '/') && pathname.includes(h))
}

function getInitials(name: string): string {
  return name
    .split(' ')
    .map((n) => n[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}

function getPageTitle(pathname: string): string {
  // Specific sub-pages first: the first key the path contains wins.
  const exact: Array<[RegExp, string]> = [
    [/^\/admin\/events\/history\/[^/]+$/, 'Past event'],
    [/^\/admin\/events\/history$/, 'Event history'],
    [/^\/admin\/events\/targets$/, 'Event targets'],
    [/^\/admin\/events\/[^/]+\/layout$/, 'Event layout'],
    [/^\/admin\/events\/[^/]+\/report$/, 'Close report'],
    [/^\/admin\/events\/[^/]+$/, 'Event'],
    [/^\/admin\/stores\/new$/, 'New store'],
    [/^\/admin\/stores\/[^/]+$/, 'Store'],
    [/^\/admin\/products\/import$/, 'Import products'],
    ...KIOSKS.map((k): [RegExp, string] => [new RegExp(`^/admin/${k.admin}/shifts/[^/]+$`), `${k.name} · Shift`]),
    [/^\/admin\/whatsapp\/onboard$/, 'WhatsApp · Onboard'],
    [/^\/admin\/orders\/[^/]+$/, 'Order'],
    [/^\/admin\/shopee\/settings$/, 'Shopee orders · Settings'],
    [/^\/admin\/shopee\/[^/]+$/, 'Shopee order'],
    [/^\/admin\/tiktok\/settings$/, 'TikTok orders · Settings'],
    [/^\/admin\/tiktok\/[^/]+$/, 'TikTok order'],
    [/^\/admin\/gdex\/test-report$/, 'GDEX pickups · Test report'],
    [/^\/admin\/cs\/settings$/, 'Customer service · Settings'],
    [/^\/admin\/cs\/sops$/, 'Customer service · SOPs'],
    [/^\/admin\/cs\/[^/]+$/, 'Customer service · Conversation'],
  ]
  for (const [re, title] of exact) if (re.test(pathname)) return title
  const map: Record<string, string> = {
    '/admin/central-market/writeoffs': 'Central Market · Write-offs',
    '/admin/central-market/exchanges': 'Central Market · Exchanges',
    '/admin/central-market/parked': 'Central Market · Parked sync',
    '/admin/central-market/pt-pay': 'Central Market · PT roster',
    '/admin/central-market/pt-pay/week': 'Central Market · PT pay week',
    '/admin/central-market/pt-pay/payout': 'Central Market · PT payout list',
    '/admin/central-market/pt-pay/history': 'Central Market · PT pay history',
    '/admin/central-market/pt-pay/staff': 'Central Market · PTs',
    '/admin/central-market/pt-pay/import': 'Central Market · Import PTs',
    '/admin/notifications': 'Notifications',
    '/admin/orders': 'Orders',
    '/admin/shopee': 'Shopee orders',
    '/admin/tiktok': 'TikTok orders',
    '/admin/gdex': 'GDEX pickups',
    '/admin/cs': 'Customer service',
    '/admin/dashboard': 'Dashboard',
    '/admin/offline-sales': 'Offline sales',
    '/admin/stores': 'Stores',
    '/admin/store-types': 'Store Types',
    '/admin/products': 'Products',
    '/admin/stock': 'Stock',
    '/admin/onboarding': 'Onboarding',
    '/admin/restocks': 'Restock Queue',
    '/admin/predictions': 'Restock Predictions',
    '/admin/restock-calculator': 'Restock Calculator',
    '/admin/delivery-orders': 'Delivery Orders',
    '/admin/events': 'Events',
    '/admin/central-market/shifts': 'Central Market · Shifts',
    '/admin/central-market/variance': 'Central Market · Variance',
    '/admin/central-market/stock': 'Central Market · Stock',
    '/admin/central-market/settings': 'Central Market · Settings',
    '/admin/central-market/test-activity': 'Central Market · Test activity',
    '/admin/central-market/restock': 'Central Market · Restock counts',
    '/admin/central-market': 'Central Market',
    '/admin/crm': 'Xocks Card',
    '/admin/fixtures': 'Fixtures',
    '/admin/parts': 'Parts',
    '/admin/payments': 'Payments',
    '/admin/exports': 'Data Export',
    '/admin/commissions': 'Commissions',
    '/admin/followups': 'Follow-ups',
    '/admin/catalogue': 'Colour Catalogue',
    '/admin/promos': 'Promos',
    '/admin/gang': 'Xocks Gang',
    '/admin/whatsapp': 'WhatsApp',
    '/admin/performance': 'Performance',
    '/admin/reports': 'Monthly Sales',
    '/admin/oem-calculator': 'OEM Calculator',
    '/admin/hr/manage': 'HR Admin',
    '/admin/settings': 'Settings',
    '/admin/profile': 'My Profile',
  }
  // Every kiosk shares Central Market's pages: same titles with the kiosk's name. The longest
  // matching page wins (so /pt-pay/week is "PT pay week", not "PT roster").
  for (const k of KIOSKS) {
    const base = adminBase(k.code)
    if (!(pathname === base || pathname.startsWith(`${base}/`))) continue
    const cmPath = `/admin/central-market${pathname.slice(base.length)}`
    const key = Object.keys(map).filter((x) => x.startsWith('/admin/central-market') && (cmPath === x || cmPath.startsWith(`${x}/`)))
      .sort((a, b) => b.length - a.length)[0]
    const cmTitle = key ? map[key] : 'Central Market'
    return k.code === DEFAULT_KIOSK ? cmTitle : cmTitle.replace('Central Market', k.name)
  }
  for (const [key, val] of Object.entries(map)) {
    if (pathname.includes(key)) return val
  }
  return 'XCMS'
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)
  // Section open/closed state, per browser. Missing = open. Saved under NAV_OPEN_KEY.
  const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>({})
  const supabase = createClient()

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(NAV_OPEN_KEY)
      const parsed = raw ? JSON.parse(raw) : null
      if (parsed && typeof parsed === 'object') setSectionOpen(parsed as Record<string, boolean>)
    } catch {
      // Private mode or bad JSON: every section stays open.
    }
  }, [])

  function toggleSection(name: string) {
    setSectionOpen((prev) => {
      const next = { ...prev, [name]: prev[name] === false }
      try {
        window.localStorage.setItem(NAV_OPEN_KEY, JSON.stringify(next))
      } catch {
        // Not saved; the toggle still works for this visit.
      }
      return next
    })
  }

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return
      setUserEmail(user.email ?? null)
      supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .single()
        .then(({ data }) => {
          if (data) setProfile(data as Profile)
        })
    })
    // Load unread notification count
    fetch('/api/notifications?limit=50')
      .then((r) => r.json())
      .then(({ notifications }) => {
        if (Array.isArray(notifications)) {
          setUnreadCount(notifications.filter((n: { is_read: boolean }) => !n.is_read).length)
        }
      })
      .catch(() => {})
  }, [])

  async function handleSignOut() {
    await supabase.auth.signOut()
    toast.success('Signed out successfully')
    router.push('/login')
  }

  const pageTitle = getPageTitle(pathname)

  function NavContent({ collapsed = false }: { collapsed?: boolean }) {
    return (
      <>
        {/* Logo */}
        <div className="flex items-center gap-2 px-5 py-5 border-b border-white/10">
          <span className="text-[#FFD700] font-black text-2xl tracking-tight">XCMS</span>
          {!collapsed && (
            <span className="text-white/40 text-xs font-medium ml-1 mt-1">admin</span>
          )}
        </div>

        {/* Nav items */}
        <nav className="flex-1 overflow-y-auto py-4 space-y-4 px-3">
          {NAV_SECTIONS.map((section) => {
            const visible = section.items.filter((item) => !('hrAdminOnly' in item && item.hrAdminOnly) || (profile?.role === 'super_admin' && isHrAdminEmail(userEmail)))
            if (visible.length === 0) return null
            // The section holding the current page is always open.
            const holdsPage = visible.some((item) => isNavActive(pathname, item.href))
            const open = holdsPage || sectionOpen[section.section] !== false
            return (
              <div key={section.section}>
                {!collapsed && (
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => { if (!holdsPage) toggleSection(section.section) }}
                    className="w-full flex items-center justify-between px-2 mb-1 text-white/30 hover:text-white/60 text-[10px] font-semibold uppercase tracking-widest"
                  >
                    <span>{section.section}</span>
                    <ChevronRight size={12} className={cn('transition-transform', open && 'rotate-90')} />
                  </button>
                )}
                {(open || collapsed) && (
                  <ul className="space-y-1">
                    {visible.map(({ label, href, icon: Icon }) => {
                      const active = isNavActive(pathname, href)
                      return (
                        <li key={href}>
                          <Link
                            href={href}
                            onClick={() => setSidebarOpen(false)}
                            className={cn(
                              'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all relative',
                              active
                                ? 'text-[#FFD700] bg-white/5'
                                : 'text-white/60 hover:text-white hover:bg-white/5'
                            )}
                          >
                            {active && (
                              <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-[#FFD700] rounded-r-full" />
                            )}
                            <Icon size={18} className="flex-shrink-0" />
                            {!collapsed && <span>{label}</span>}
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )
          })}
        </nav>

        {/* Sign out */}
        <div className="p-3 border-t border-white/10">
          <button
            onClick={handleSignOut}
            className={cn(
              'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-white/60 hover:text-white hover:bg-white/5 transition-all w-full',
              collapsed && 'justify-center'
            )}
          >
            <LogOut size={18} className="flex-shrink-0" />
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </>
    )
  }

  return (
    <div className="xcms-touch flex h-dvh bg-[#F5F5F5] overflow-hidden">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex flex-col w-60 bg-[#0A0A0A] text-white flex-shrink-0 fixed left-0 top-0 h-full z-30">
        <NavContent />
      </aside>

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Mobile sidebar */}
      <aside
        className={cn(
          'fixed left-0 top-0 h-full w-60 bg-[#0A0A0A] text-white flex flex-col z-50 transform transition-transform lg:hidden',
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <button
          className="absolute top-3 right-3 w-10 h-10 flex items-center justify-center rounded-lg text-white/60 hover:text-white"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close menu"
        >
          <X size={20} />
        </button>
        <NavContent />
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 lg:ml-60">
        {/* Top bar */}
        <header className="bg-white border-b border-gray-100 px-3 py-2 lg:px-6 lg:py-4 flex items-center justify-between gap-2 flex-shrink-0 sticky top-0 z-20">
          <div className="flex items-center gap-2 lg:gap-4 min-w-0">
            <button
              className="lg:hidden w-10 h-10 -ml-1 flex items-center justify-center rounded-lg text-gray-700 hover:bg-gray-100 shrink-0"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
              aria-expanded={sidebarOpen}
            >
              <Menu size={22} />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold text-gray-900 truncate">{pageTitle}</h1>
            </div>
          </div>
          <div className="flex items-center gap-1 lg:gap-3 shrink-0">
            <Link href="/admin/notifications" aria-label="Notifications" className="relative p-2 max-lg:w-10 max-lg:h-10 max-lg:flex max-lg:items-center max-lg:justify-center rounded-lg hover:bg-gray-100 text-gray-500 hover:text-gray-700 transition-colors">
              <Bell size={20} />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 min-w-[16px] h-4 bg-[#FFD700] text-[#0A0A0A] rounded-full text-[9px] font-bold flex items-center justify-center px-0.5">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </Link>
            {profile && (
              <Link href="/admin/profile" aria-label="My profile" className="flex items-center gap-2 max-lg:min-w-10 max-lg:justify-center hover:opacity-80 transition-opacity">
                <div className="w-8 h-8 rounded-full bg-[#0A0A0A] text-[#FFD700] flex items-center justify-center text-xs font-bold">
                  {getInitials(profile.full_name)}
                </div>
                <span className="hidden md:block text-sm font-medium text-gray-700">
                  {profile.full_name}
                </span>
                <ChevronRight size={14} className="hidden md:block text-gray-400" />
              </Link>
            )}
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto p-3 sm:p-4 lg:p-6">
          {children}
        </main>
      </div>
      <AiAssistant />
    </div>
  )
}
