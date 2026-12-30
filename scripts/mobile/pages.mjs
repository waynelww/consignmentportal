// Every admin page the phone audit opens. Ids are the local test seed (scripts/mobile/seed-local.sql).
export const EVENT_ID = '33333333-0000-4000-8000-000000000001'
export const HISTORY_ID = '77777777-0000-4000-8000-000000000001'
export const STORE_ID = '88888888-0000-4000-8000-000000000001'

/** PR 1: events and what events need. */
export const EVENT_PAGES = [
  '/admin/events',
  `/admin/events/${EVENT_ID}`,
  `/admin/events/${EVENT_ID}/report`,
  `/admin/events/${EVENT_ID}/layout`,
  '/admin/events/history',
  `/admin/events/history/${HISTORY_ID}`,
  '/admin/events/targets',
  '/admin/fixtures',
  '/admin/parts',
  '/admin/stock',
  '/admin/products',
  '/admin/products/import',
]

/** PR 2: everything else under app/(admin)/admin. */
export const OTHER_PAGES = [
  '/admin/dashboard',
  '/admin/offline-sales',
  '/admin/stores',
  `/admin/stores/${STORE_ID}`,
  '/admin/stores/new',
  '/admin/delivery-orders',
  '/admin/restocks',
  '/admin/restock-calculator',
  '/admin/central-market',
  '/admin/central-market/shifts',
  '/admin/central-market/variance',
  '/admin/central-market/stock',
  '/admin/central-market/settings',
  '/admin/central-market/test-activity',
  '/admin/central-market/writeoffs',
  '/admin/central-market/exchanges',
  '/admin/commissions',
  '/admin/payments',
  '/admin/reports',
  '/admin/performance',
  '/admin/predictions',
  '/admin/exports',
  '/admin/crm',
  '/admin/followups',
  '/admin/gang',
  '/admin/hr/manage',
  '/admin/notifications',
  '/admin/oem-calculator',
  '/admin/onboarding',
  '/admin/promos',
  '/admin/settings',
  '/admin/store-types',
  '/admin/whatsapp',
  '/admin/whatsapp/onboard',
  '/admin/profile',
]

export const VIEWPORTS = [
  { name: 'iphone-390', width: 390, height: 844 },
  { name: 'android-360', width: 360, height: 800 },
]
