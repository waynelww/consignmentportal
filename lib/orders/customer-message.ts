// "Message customer": the WhatsApp text a person sends to the customer by hand, from the order
// page. Pure (no clock, no database): everything comes from the order status (buildOrderStatus),
// the same facts as customer_line. Nothing is ever sent from XCMS.
//
// Voice (Wayne's CS handbook): friendly, down to earth, short, a light Malaysian feel, about one
// emoji per 2–3 sentences, signed "— Xocks Team". Like customer_line it never mentions the
// warehouse, Flexship, the courier (by name), the system or staff (CUSTOMER_FORBIDDEN; the fixed
// sign-off is the brand, not a mention of staff). A tracking link is fine. When the order is late
// it leads with the fix, gives no reason or excuse, and offers 1 free pair on the next purchase.
import { fmtDay, mytDow } from './time'
import type { OrderStatus } from './status'

export type MessageLang = 'en' | 'bm'
export const MESSAGE_LANGS: MessageLang[] = ['en', 'bm']
export const SIGN_OFF = '— Xocks Team'

export type MessageFacts = { stage: OrderStatus['stage'] | (string & {}) } & Pick<
  OrderStatus,
  | 'order_name' | 'customer' | 'tracking_no' | 'tracking_link' | 'expected_ship_batch' | 'expected_delivery_day'
  | 'delivered_at' | 'sent_at' | 'customer_place' | 'delivery_late' | 'next_update_at'
>

const MYT_MS = 8 * 3600_000
const DAYS: Record<MessageLang, string[]> = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  bm: ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'],
}
const MONTHS: Record<MessageLang, string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  bm: ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogos', 'Sep', 'Okt', 'Nov', 'Dis'],
}

/** "22 Dec" / "22 Dis" in MYT: for days already past (sent on, delivered on). */
export function msgDate(d: string | Date, lang: MessageLang): string {
  if (lang === 'en') return fmtDay(d)
  const x = new Date(new Date(d).getTime() + MYT_MS)
  return `${x.getUTCDate()} ${MONTHS.bm[x.getUTCMonth()]}`
}

/** "Tuesday 22 Dec" / "Selasa 22 Dis" in MYT: for promised days (ship, arrive, next update). */
export function msgDay(d: string | Date, lang: MessageLang): string {
  const x = new Date(new Date(d).getTime() + MYT_MS)
  return `${DAYS[lang][mytDow(d)]} ${x.getUTCDate()} ${MONTHS[lang][x.getUTCMonth()]}`
}

/** "Tuesday 22 Dec, 2pm" in MYT. */
export function msgDayTime(d: string | Date, lang: MessageLang): string {
  const x = new Date(new Date(d).getTime() + MYT_MS)
  const h = x.getUTCHours()
  const m = x.getUTCMinutes()
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${msgDay(d, lang)}, ${h12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
}

/** "Aisyah" from "aisyah binti ahmad"; null when there is no usable name. */
export function firstName(name: string | null | undefined): string | null {
  const w = String(name ?? '').trim().split(/\s+/)[0] ?? ''
  if (!w || !/\p{L}/u.test(w) || w.length > 30) return null
  return w === w.toLowerCase() || w === w.toUpperCase() ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w
}

const SHIPPED = new Set(['picked_up', 'in_transit', 'out_for_delivery'])

/** The message for this order, or null when there is nothing to send (cancelled). */
export function customerMessage(s: MessageFacts, lang: MessageLang): string | null {
  if (s.stage === 'cancelled') return null
  const bm = lang === 'bm'
  const name = firstName(s.customer.name)
  const hi = bm ? `Hai${name ? ` ${name}` : ''}! 👋` : `Hi${name ? ` ${name}` : ' there'}! 👋`
  const no = s.order_name
  const lines: string[] = [hi]
  const track = SHIPPED.has(s.stage) && s.tracking_no
    ? `${bm ? 'Jejak di sini' : 'Track it here'}: ${s.tracking_no}${s.tracking_link ? ` ${s.tracking_link}` : ''}`
    : null

  // Delivered, or sent by hand with no tracking (done with no delivery date).
  if (s.stage === 'delivered' || s.stage === 'check_in_due' || s.stage === 'done') {
    if (!s.delivered_at) {
      const on = s.sent_at ? (bm ? ` pada ${msgDate(s.sent_at, lang)}` : ` on ${msgDate(s.sent_at, lang)}`) : ''
      lines.push(bm
        ? `Stokin untuk pesanan ${no} telah dihantar${on}. Kalau belum sampai lagi, beritahu je kami ya 😊`
        : `Your socks for order ${no} were sent${on}. If they haven't reached you yet, just let us know 😊`)
    } else {
      const on = msgDate(s.delivered_at, lang)
      lines.push(bm
        ? `Pesanan ${no} telah sampai pada ${on}. Belum nampak? Mungkin ada di bilik parcel, boleh check dan beritahu kami ya 😊`
        : `Your order ${no} was delivered on ${on}. Not with you? It may be at the parcel room, so check it out and let us know 😊`)
      if (s.stage === 'check_in_due') {
        lines.push(bm
          ? 'Macam mana stokin tu? Kalau ada yang rosak atau warna salah, beritahu je, kami akan selesaikan.'
          : "How are the socks? Any defect or wrong colour, just tell us and we'll sort it.")
      }
    }
    lines.push(SIGN_OFF)
    return lines.join('\n')
  }

  // Late: lead with the fix. No reason, no excuse.
  if (s.delivery_late) {
    const by = s.next_update_at ? msgDayTime(s.next_update_at, lang) : bm ? 'hari ini' : 'today'
    lines.push(bm
      ? `Pasal pesanan ${no}: maaf, ia ambil masa lebih lama. Kami sedang percepatkan dan saya akan update anda sebelum ${by}.`
      : `About your order ${no}: sorry it's taking longer. We're pushing it out and I'll update you by ${by}.`)
    if (s.stage === 'out_for_delivery') {
      lines.push(bm ? 'Berita baik, ia sedang dalam penghantaran dan patut sampai hari ini.' : "Good news, it's out for delivery now and should reach you today.")
    }
    if (track) lines.push(track)
    lines.push(bm
      ? 'Sebagai tanda terima kasih kerana menunggu, pembelian anda yang seterusnya dapat 1 pasang stokin percuma 🧦'
      : 'As a thank-you for waiting, your next purchase comes with 1 free pair on us 🧦')
    lines.push(bm ? 'Saya akan sentiasa ada sampai perkara ni selesai.' : "I'll always be here until this is sorted.")
    lines.push(SIGN_OFF)
    return lines.join('\n')
  }

  const arriving = s.expected_delivery_day
    ? bm ? ` dan dijangka sampai sebelum ${msgDay(s.expected_delivery_day, lang)}` : ` and should reach you by ${msgDay(s.expected_delivery_day, lang)}`
    : ''
  switch (s.stage) {
    case 'placed_paid':
    case 'in_flexship':
    case 'refused':
    case 'label': {
      const ship = s.expected_ship_batch ? msgDay(s.expected_ship_batch, lang) : null
      lines.push(bm
        ? `Terima kasih atas pesanan ${no}! Kami dah terima dan sedang pek stokin anda.`
        : `Thanks for your order ${no}! We've got it and we're packing your socks now.`)
      if (ship) lines.push(bm ? `Ia akan dihantar keluar pada ${ship}${arriving}.` : `They'll be on the way on ${ship}${arriving}.`)
      else if (arriving) lines.push(bm ? `Pesanan anda${arriving}.` : `Your socks${arriving.replace(/^ and/, '')}.`)
      break
    }
    case 'picked_up':
    case 'in_transit': {
      const place = s.customer_place ? (bm ? ` (sekarang di ${s.customer_place})` : ` (now in ${s.customer_place})`) : ''
      lines.push(bm
        ? `Pesanan anda ${no} dalam perjalanan${place}${arriving} 📦`
        : `Your order ${no} is on the way${place}${arriving} 📦`)
      break
    }
    case 'out_for_delivery':
      lines.push(bm
        ? `Berita baik, pesanan ${no} sedang dalam penghantaran dan patut sampai hari ini 🚚`
        : `Good news, your order ${no} is out for delivery and should reach you today 🚚`)
      break
  }
  if (track) lines.push(track)
  lines.push(SIGN_OFF)
  return lines.join('\n')
}

/** wa.me link with the text filled in. `phone` is digits with the country code (60…). */
export function waMeMessageLink(phone: string, text: string): string {
  return `https://wa.me/${String(phone).replace(/\D/g, '')}?text=${encodeURIComponent(text)}`
}
