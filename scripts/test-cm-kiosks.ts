// npx tsx scripts/test-cm-kiosks.ts — pins the kiosk plumbing shared by every till and admin page:
// kiosk lookup and the cm default, till/admin paths, ?kiosk= on admin URLs, the request kiosk
// (query first, then the x-cm-kiosk header), the per-kiosk session cookie, an old offline item with
// no kiosk landing at Central Market, kiosk-named till texts and the two kiosk refusals.
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import {
  adminBase, DEFAULT_KIOSK, KIOSK_HEADER, KIOSKS, kioskByCode, kioskFromAdminPath, kioskFromTillPath, kioskName,
  kioskOrDefault, kioskShort, tillPath, withKiosk,
  isTillPath, routedKioskByTill, routedKioskByAdmin,
} from '../lib/cm/kiosks'
import { kioskCodeOf, requestedKioskCode } from '../lib/cm/kiosk-db'
import { cmCookieFor, cmCookieName } from '../lib/cm/session'
import { itemKiosk } from '../lib/cm/sync'
import { forKiosk } from '../lib/cm/client-kiosk'
import { cmDbError } from '../lib/cm/errors'

let passed = 0
function check(name: string, fn: () => void) {
  fn(); passed++; console.log(`ok  ${name}`)
}

check('two kiosks; cm is the default and keeps its old routes', () => {
  assert.deepEqual(KIOSKS.map((k) => k.code), ['cm', 'sunway'])
  assert.equal(DEFAULT_KIOSK, 'cm')
  assert.equal(kioskName('cm'), 'Central Market'); assert.equal(kioskName('sunway'), 'Sunway Pyramid')
  assert.equal(kioskName(null), 'Central Market')
  assert.equal(kioskShort('cm'), 'CM'); assert.equal(kioskShort('sunway'), 'Sunway')
  assert.equal(tillPath('cm'), '/cm'); assert.equal(tillPath('sunway'), '/sunway')
  assert.equal(adminBase('cm'), '/admin/central-market'); assert.equal(adminBase('sunway'), '/admin/sunway')
})

check('lookup: missing code = cm; unknown or malformed code = null (never silently cm)', () => {
  assert.equal(kioskOrDefault(undefined)?.code, 'cm')
  assert.equal(kioskOrDefault('')?.code, 'cm')
  assert.equal(kioskOrDefault('sunway')?.code, 'sunway')
  assert.equal(kioskOrDefault('mid_valley'), null)
  assert.equal(kioskOrDefault("cm'; drop"), null)
  assert.equal(kioskByCode('SUNWAY'), null)
})

check('the page path decides the kiosk', () => {
  assert.equal(kioskFromTillPath('/cm'), 'cm')
  assert.equal(kioskFromTillPath('/sunway'), 'sunway')
  assert.equal(kioskFromTillPath('/sunway/handover/abc'), 'sunway')
  assert.equal(kioskFromTillPath('/cm/handover/abc'), 'cm')
  assert.equal(kioskFromTillPath('/'), 'cm')
  assert.equal(kioskFromAdminPath('/admin/central-market/shifts'), 'cm')
  assert.equal(kioskFromAdminPath('/admin/sunway/pt-pay'), 'sunway')
  assert.equal(kioskFromAdminPath('/admin/sunway'), 'sunway')
  assert.equal(kioskFromAdminPath('/admin/events'), null)
  assert.equal(kioskFromAdminPath('/sunway'), null)
})

check('admin URLs: ?kiosk= only for a non-default kiosk, never twice', () => {
  assert.equal(withKiosk('/api/admin/cm/shifts', 'cm'), '/api/admin/cm/shifts')
  assert.equal(withKiosk('/api/admin/cm/shifts', null), '/api/admin/cm/shifts')
  assert.equal(withKiosk('/api/admin/cm/shifts', 'sunway'), '/api/admin/cm/shifts?kiosk=sunway')
  assert.equal(withKiosk('/api/admin/cm/shifts?day=2027-01-01', 'sunway'), '/api/admin/cm/shifts?day=2027-01-01&kiosk=sunway')
  assert.equal(withKiosk('/api/admin/cm/shifts?kiosk=sunway', 'sunway'), '/api/admin/cm/shifts?kiosk=sunway')
})

const req = (url: string, headers: Record<string, string> = {}) => new NextRequest(new URL(url, 'http://localhost'), { headers })
check('request kiosk: ?kiosk= first, then the x-cm-kiosk header, else cm; unknown = null', () => {
  assert.equal(KIOSK_HEADER, 'x-cm-kiosk')
  assert.equal(kioskCodeOf(req('/api/cm/state')), 'cm')
  assert.equal(kioskCodeOf(req('/api/cm/state', { 'x-cm-kiosk': 'sunway' })), 'sunway')
  assert.equal(kioskCodeOf(req('/api/admin/cm/shifts?kiosk=sunway')), 'sunway')
  assert.equal(kioskCodeOf(req('/api/admin/cm/shifts?kiosk=cm', { 'x-cm-kiosk': 'sunway' })), 'cm', 'the query wins')
  assert.equal(kioskCodeOf(req('/api/cm/state', { 'x-cm-kiosk': ' Sunway ' })), 'sunway', 'trimmed, lower-cased')
  assert.equal(kioskCodeOf(req('/api/cm/state', { 'x-cm-kiosk': 'nowhere' })), null)
  assert.equal(requestedKioskCode(req('/api/cm/state')), '')
})

check('session cookie per kiosk; Central Market keeps xcms_cm (phones stay signed in after the deploy)', () => {
  assert.equal(cmCookieName('cm'), 'xcms_cm')
  assert.equal(cmCookieName('sunway'), 'xcms_cm_sunway')
  assert.equal(cmCookieFor(req('/api/cm/login')), 'xcms_cm')
  assert.equal(cmCookieFor(req('/api/cm/login', { 'x-cm-kiosk': 'sunway' })), 'xcms_cm_sunway')
})

check('offline: an item queued before kiosks (no kiosk) syncs to Central Market; a Sunway item stays Sunway', () => {
  assert.equal(itemKiosk({ kiosk: undefined }), 'cm')
  assert.equal(itemKiosk({ kiosk: '' } as { kiosk?: string }), 'cm')
  assert.equal(itemKiosk({ kiosk: 'sunway' }), 'sunway')
  assert.equal(itemKiosk({ kiosk: 'cm' }), 'cm')
})

check('till texts: the kiosk name is swapped in; Central Market text unchanged', () => {
  const t = 'Closing Central Market — count Central Market stock'
  assert.equal(forKiosk(t, 'cm'), t)
  assert.equal(forKiosk(t, 'sunway'), 'Closing Sunway Pyramid — count Sunway Pyramid stock')
})

check('refusals: another kiosk\'s record and a PT open at two kiosks (BM/EN), naming the kiosk', () => {
  const m = cmDbError('CM:KIOSK_MISMATCH:', 'Sunway Pyramid')
  assert.equal(m.status, 409)
  assert.match(m.error, /not Sunway Pyramid/); assert.match(m.error, /bukan Sunway Pyramid/)
  const o = cmDbError('CM:OPEN_AT_OTHER_KIOSK:Central Market', 'Sunway Pyramid')
  assert.equal(o.status, 409)
  assert.match(o.error, /still on a shift at Central Market/); assert.match(o.error, /masih dalam syif di Central Market/)
  assert.equal(cmDbError('CM:KIOSK_UNKNOWN:').status, 404)
})

check('routes: every kiosk in the list gets its till and admin pages; nothing else does', () => {
  // /cm and /admin/central-market are their own routes; the shared dynamic routes serve the rest.
  assert.equal(routedKioskByTill('sunway')?.code, 'sunway')
  assert.equal(routedKioskByAdmin('sunway')?.code, 'sunway')
  assert.equal(routedKioskByTill('cm'), null)
  assert.equal(routedKioskByAdmin('central-market'), null)
  assert.equal(routedKioskByTill('login'), null)
  assert.equal(routedKioskByAdmin('settings'), null)
  // proxy.ts: only kiosk till paths are public.
  for (const p of ['/cm', '/cm/handover/x', '/sunway', '/sunway/handover/x']) assert.equal(isTillPath(p), true, p)
  for (const p of ['/', '/admin/sunway', '/sunwayx', '/login', '/api/cm/state']) assert.equal(isTillPath(p), false, p)
})

console.log(`\n${passed} kiosk checks passed`)
