// Flexship Delivery Order address change: the ONLY Flexship write in XCMS (customer service,
// topic change_address, on Approve or auto for that topic — never in cron). One order at a time,
// through the same signed-in client and saved session as the order tracker.
//
// The edit page (account/order/edit&order_id=<DO id>&transaction_type=0) is a form that POSTs to
// account/order/edit. The WHOLE form is submitted as loaded; only the shipping_* address fields
// change. Products, quantities and status are posted back exactly as loaded (checked before the
// POST). The country can load empty: Malaysia is picked and the states are loaded by the page's
// own AJAX route; no exact state match → nothing is submitted.
import { decodeEntities, textOf, type Parsed } from './parse'

export interface FormOption { value: string; text: string; selected: boolean }
export interface EditForm {
  action: string
  pairs: [string, string][]
  selects: Record<string, FormOption[]>
  /** The page script's route for loading a country's states (zones). */
  zoneRoute: string | null
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : null
}
const hasFlag = (tag: string, name: string) => new RegExp(`\\s${name}(\\s|=|/?>)`, 'i').test(tag)

const REQUIRED = ['shipping_name', 'shipping_telephone', 'shipping_address', 'shipping_postcode', 'shipping_city', 'shipping_country_id', 'shipping_zone_id', 'order_id']
/** The only fields XCMS changes. */
export const ADDRESS_FIELDS = new Set(['shipping_name', 'shipping_telephone', 'shipping_address', 'shipping_postcode', 'shipping_city', 'shipping_country_id', 'shipping_zone_id'])

export function parseEditForm(html: string): Parsed<EditForm> {
  const forms = [...html.matchAll(/<form\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/form>/gi)]
  const form = forms.find((f) => /account\/order\/edit/.test(attr(` ${f[1]}`, 'action') ?? '')) ?? forms.find((f) => /name=["']?shipping_address/.test(f[2]))
  if (!form) return { ok: false, reason: 'edit page: no order edit form' }
  const action = attr(` ${form[1]}`, 'action') || '/index.php?route=account/order/edit'
  const pairs: [string, string][] = []
  const selects: Record<string, FormOption[]> = {}
  const FIELD = /<input\b(?:"[^"]*"|'[^']*'|[^'">])*>|<select\b[\s\S]*?<\/select>|<textarea\b[\s\S]*?<\/textarea>/gi
  for (const m of form[2].matchAll(FIELD)) {
    const tag = m[0]
    const open = tag.match(/^<[a-z]+\b(?:"[^"]*"|'[^']*'|[^'">])*>/i)![0]
    const name = attr(open, 'name')
    if (!name || hasFlag(open, 'disabled')) continue
    if (/^<input/i.test(tag)) {
      const type = (attr(open, 'type') ?? 'text').toLowerCase()
      if (['submit', 'button', 'image', 'file', 'reset'].includes(type)) continue
      if ((type === 'checkbox' || type === 'radio') && !hasFlag(open, 'checked')) continue
      pairs.push([name, attr(open, 'value') ?? (type === 'checkbox' ? 'on' : '')])
    } else if (/^<select/i.test(tag)) {
      const options = [...tag.matchAll(/<option\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)(?=<option\b|<\/select>|<\/option>)/gi)].map((o) => ({
        value: attr(` ${o[1]}`, 'value') ?? textOf(o[2]),
        text: textOf(o[2]),
        selected: hasFlag(` ${o[1]}`, 'selected'),
      }))
      selects[name] = options
      const chosen = options.find((o) => o.selected) ?? options[0]
      pairs.push([name, chosen?.value ?? ''])
    } else {
      pairs.push([name, decodeEntities(tag.replace(/^<textarea\b[^>]*>/i, '').replace(/<\/textarea>$/i, ''))])
    }
  }
  const missing = REQUIRED.filter((r) => !pairs.some(([n]) => n === r))
  if (missing.length) return { ok: false, reason: `edit form: missing field(s) ${missing.join(', ')}` }
  const zr = html.match(/route=([\w/]+)&(?:amp;)?country_id=/)
  return { ok: true, data: { action, pairs, selects, zoneRoute: zr ? zr[1] : null } }
}

/** The zones (states) JSON the page loads for a country (OpenCart: {zone:[{zone_id,name}]}). */
export function parseZones(text: string): { id: string; name: string }[] | null {
  try {
    const j = JSON.parse(text) as { zone?: { zone_id: string | number; name: string }[] }
    if (!Array.isArray(j.zone)) return null
    return j.zone.map((z) => ({ id: String(z.zone_id), name: decodeEntities(String(z.name)) }))
  } catch {
    return null
  }
}

const norm = (s: string) =>
  s.toLowerCase()
    .replace(/\b(w\.?\s?p\.?|wilayah persekutuan|federal territory( of)?|negeri)\b/g, ' ')
    .replace(/[^a-z]/g, '')

const STATE_ALIASES: Record<string, string[]> = {
  johor: ['johor', 'johorbahru'], kedah: ['kedah'], kelantan: ['kelantan'], melaka: ['melaka', 'malacca'],
  negerisembilan: ['negerisembilan', 'sembilan'], pahang: ['pahang'], perak: ['perak'], perlis: ['perlis'],
  pulaupinang: ['pulaupinang', 'penang', 'pinang'], sabah: ['sabah'], sarawak: ['sarawak'], selangor: ['selangor'],
  terengganu: ['terengganu', 'trengganu'], kualalumpur: ['kualalumpur', 'kl'], labuan: ['labuan'], putrajaya: ['putrajaya'],
}
function canonicalState(s: string): string | null {
  const n = norm(s)
  for (const [k, list] of Object.entries(STATE_ALIASES)) if (list.includes(n)) return k
  return null
}

/** The zone whose name is this state (exact after normalising, or a known alias). */
export function matchZone(zones: { id: string; name: string }[], state: string): { id: string; name: string } | null {
  const want = canonicalState(state)
  if (!want) return null
  const hits = zones.filter((z) => canonicalState(z.name) === want)
  return hits.length === 1 ? hits[0] : null
}

export interface FlexshipAddress { name: string; phone: string; address: string; postcode: string; city: string; state: string }

/** The form pairs with ONLY the address fields changed (the order of every pair is kept). */
export function applyAddress(pairs: [string, string][], a: FlexshipAddress, countryId: string, zoneId: string): [string, string][] {
  const set: Record<string, string> = {
    shipping_name: a.name, shipping_telephone: a.phone, shipping_address: a.address,
    shipping_postcode: a.postcode, shipping_city: a.city, shipping_country_id: countryId, shipping_zone_id: zoneId,
  }
  return pairs.map(([n, v]) => [n, n in set ? set[n] : v])
}

/** Names whose value differs between two pair lists (must be address fields only). */
export function changedFields(before: [string, string][], after: [string, string][]): string[] {
  if (before.length !== after.length) return ['(field count)']
  return before.flatMap(([n, v], i) => (after[i][0] !== n ? ['(field order)'] : after[i][1] !== v ? [n] : []))
}

export interface FlexshipEditClient {
  openPage(path: string): Promise<{ url: string; html: string }>
  submitForm(path: string, pairs: [string, string][]): Promise<{ url: string; html: string }>
}

export type FlexshipEditResult =
  | { ok: true; old: Partial<FlexshipAddress> }
  | { ok: false; submitted: boolean; reason: string; old?: Partial<FlexshipAddress> }

/**
 * The edit page's order_id from a Delivery Order id: the digits after the last "-"
 * ("elg1-3388622" → "3388622"; the "1" in "elg1" is not part of it). With no "-", the digits only.
 */
export function flexshipEditOrderId(doId: string): string {
  const s = doId.trim()
  const i = s.lastIndexOf('-')
  return (i >= 0 ? s.slice(i + 1) : s).replace(/\D/g, '')
}

export async function changeFlexshipAddress(client: FlexshipEditClient, doId: string, a: FlexshipAddress): Promise<FlexshipEditResult> {
  const id = flexshipEditOrderId(doId)
  if (!id) return { ok: false, submitted: false, reason: 'no numeric Delivery Order id' }
  const page = await client.openPage(`/index.php?route=account/order/edit&order_id=${id}&transaction_type=0`)
  const parsed = parseEditForm(page.html)
  if (!parsed.ok) return { ok: false, submitted: false, reason: parsed.reason }
  const f = parsed.data
  const get = (n: string) => f.pairs.find(([k]) => k === n)?.[1] ?? ''
  const old = { name: get('shipping_name'), phone: get('shipping_telephone'), address: get('shipping_address'), postcode: get('shipping_postcode'), city: get('shipping_city') }
  if (get('order_id').replace(/\D/g, '') !== id) return { ok: false, submitted: false, reason: 'edit form is for a different order id', old }

  const my = (f.selects.shipping_country_id ?? []).find((o) => /^malaysia$/i.test(o.text.trim()))
  if (!my) return { ok: false, submitted: false, reason: 'Malaysia is not in the country list', old }
  // States: the page's own AJAX route (OpenCart). Fall back to the zone list already on the page.
  let zones: { id: string; name: string }[] | null = null
  const route = f.zoneRoute ?? 'account/account/country'
  try {
    const z = await client.openPage(`/index.php?route=${route}&country_id=${encodeURIComponent(my.value)}`)
    zones = parseZones(z.html)
  } catch {
    zones = null
  }
  if (!zones?.length && get('shipping_country_id') === my.value) {
    zones = (f.selects.shipping_zone_id ?? []).filter((o) => o.value && o.value !== '0').map((o) => ({ id: o.value, name: o.text }))
  }
  if (!zones?.length) return { ok: false, submitted: false, reason: 'could not load the Malaysian states', old }
  const zone = matchZone(zones, a.state)
  if (!zone) return { ok: false, submitted: false, reason: `state "${a.state}" has no exact match in Flexship`, old }

  const after = applyAddress(f.pairs, a, my.value, zone.id)
  const changed = changedFields(f.pairs, after)
  const bad = changed.filter((n) => !ADDRESS_FIELDS.has(n))
  if (bad.length) return { ok: false, submitted: false, reason: `refused: would change ${bad.join(', ')}`, old }

  await client.submitForm(f.action, after)

  // Verify on the order info page.
  const info = await client.openPage(`/index.php?route=account/order/info&order_id=${id}`)
  const text = textOf(info.html).toLowerCase().replace(/\s+/g, ' ')
  const firstPart = a.address.split(',')[0].toLowerCase().replace(/\s+/g, ' ').trim()
  if (!text.includes(a.postcode.toLowerCase()) || !text.includes(firstPart)) {
    return { ok: false, submitted: true, reason: 'saved, but the order page does not show the new address yet', old }
  }
  return { ok: true, old }
}
