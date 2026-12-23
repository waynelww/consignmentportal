// Our own order emails (Shopify / Klaviyo confirmation and shipping), recognised in a customer's
// reply: by the subject, or by the quoted confirmation. Pure: no network, no logging.

export const ORDER_REF = /(?:order|pesanan|订单)\s*(?:no\.?|number|nombor)?\s*[:：]?\s*#\s?(\d{4,6})\b|xocks\s*[#-]?\s*#\s?(\d{4,6})\b/i
const REPLY_PREFIX = /^\s*(?:(?:re|fwd?|fw|aw|tr|balas|答复|回复|转发)\s*[:：]\s*)+/i

/** A reply/forward of our order email by its subject ("Re: Order #28123 confirmed") → "#28123". */
export function confirmationSubjectOrder(subject: string | null | undefined): string | null {
  const s = subject ?? ''
  const prefix = REPLY_PREFIX.exec(s)
  if (!prefix) return null
  const rest = s.slice(prefix[0].length)
  const m = ORDER_REF.exec(rest) ?? /\[xocks\][^#]*#\s?(\d{4,6})\b/i.exec(rest)
  if (!m) return null
  return `#${m[1] ?? m[2]}`
}

/** Shopify / Klaviyo order confirmation or shipping wording (EN / BM / ZH). */
const CONFIRMATION_WORDS = new RegExp([
  'thank you for your (?:purchase|order)', 'thanks for your (?:purchase|order)', 'order (?:is )?confirmed', 'order confirmation',
  'your order is (?:confirmed|on (?:its|the) way|being prepared|ready)', "we'?re getting your order ready", 'has been (?:shipped|fulfilled)',
  'view your order', 'order summary',
  'terima kasih atas (?:pembelian|pesanan)', 'pesanan anda (?:telah )?(?:disahkan|dihantar|sedang)', 'ringkasan pesanan',
  '感谢您的(?:购买|订购|订单)', '订单已确认', '您的订单已', '订单摘要',
].join('|'), 'i')

/** The order number in a quoted order confirmation (the raw message text, quote included), or null. */
export function quotedConfirmationOrder(raw: string | null | undefined): string | null {
  const t = (raw ?? '').replace(/^[ \t]*>+[ \t]?/gm, '')
  if (!CONFIRMATION_WORDS.test(t)) return null
  const m = ORDER_REF.exec(t)
  return m ? `#${m[1] ?? m[2]}` : null
}

