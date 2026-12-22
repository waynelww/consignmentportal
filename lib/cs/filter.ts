// "Not CS": mail that is not a customer asking Xocks something. It is kept (never lost), shown
// under the Not CS tab, and can be moved back to CS. Pure.
import { CS_MAILBOX, type SenderKind } from './types'

const NO_REPLY = /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|noreply|mailer-daemon|postmaster|notifications?|alerts?|bounce[s]?)([._+-]|@)/i

// Platforms, couriers, marketing tools, banks and payment gateways (sender domain, any subdomain).
const PLATFORM_DOMAINS: [string, string][] = [
  ['shopify.com', 'Shopify'], ['myshopify.com', 'Shopify'], ['shopifyemail.com', 'Shopify'],
  ['flexship.com.my', 'Flexship'], ['flexship.my', 'Flexship'], ['flexship.asia', 'Flexship'],
  ['klaviyo.com', 'Klaviyo'], ['klaviyomail.com', 'Klaviyo'],
  ['facebookmail.com', 'Meta'], ['facebook.com', 'Meta'], ['meta.com', 'Meta'], ['instagram.com', 'Meta'], ['business.facebook.com', 'Meta'],
  ['tiktok.com', 'TikTok'], ['tiktokshop.com', 'TikTok'], ['bytedance.com', 'TikTok'],
  ['shopee.com', 'Shopee'], ['shopee.com.my', 'Shopee'], ['shopeemobile.com', 'Shopee'],
  ['gdexpress.com', 'GDEX'], ['gdex.com.my', 'GDEX'], ['jtexpress.my', 'J&T'], ['jet.co.id', 'J&T'], ['jtexpress.com', 'J&T'],
  ['maybank.com', 'bank'], ['maybank2u.com.my', 'bank'], ['cimb.com', 'bank'], ['cimbclicks.com.my', 'bank'], ['pbebank.com', 'bank'],
  ['publicbank.com.my', 'bank'], ['rhbgroup.com', 'bank'], ['hlb.com.my', 'bank'], ['ambankgroup.com', 'bank'], ['bankislam.com', 'bank'],
  ['bsn.com.my', 'bank'], ['hsbc.com.my', 'bank'], ['ocbc.com.my', 'bank'], ['uob.com.my', 'bank'], ['sc.com', 'bank'],
  ['alliancebank.com.my', 'bank'], ['affinbank.com.my', 'bank'], ['bankrakyat.com.my', 'bank'],
  ['paypal.com', 'payments'], ['stripe.com', 'payments'], ['ipay88.com', 'payments'], ['billplz.com', 'payments'], ['senangpay.my', 'payments'], ['atome.my', 'payments'],
  ['google.com', 'Google'], ['accounts.google.com', 'Google'],
]
const MARKETPLACE = new Set(['Shopee', 'TikTok'])

const JOB = /\b(job application|applying for (the |a )?(position|job|role|vacancy)|apply(ing)? for (the |a )?(position|job|role|vacancy)|my (resume|cv)\b|curriculum vitae|internship|jawatan kosong|memohon jawatan|求职|应聘)\b/i
const SPONSOR = /\b(sponsorship|sponsor (us|our)|collab(oration)? (proposal|request|opportunity)|influencer (collab|partnership|rate)|kol (collab|rate)|partnership proposal|media kit|rate card)\b/i
const VENDOR = /\b(we are a (leading )?(sock|socks|textile|garment|knitting|printing)?\s*(factory|manufacturer|supplier)|manufacturer of|our factory|oem (factory|manufacturer|supplier|service)|we (manufacture|produce) (socks|hosiery)|wholesale supplier|price list attached|catalog(ue)? attached|seo services|web(site)? design services|guest post)\b/i

function domainOf(email: string): string {
  return (email.split('@')[1] ?? '').toLowerCase()
}
function platformOf(email: string): string | null {
  const d = domainOf(email)
  const hit = PLATFORM_DOMAINS.find(([dom]) => d === dom || d.endsWith(`.${dom}`))
  return hit ? hit[1] : null
}

export function senderKind(p: { fromEmail: string; bulk: boolean }): SenderKind {
  const email = p.fromEmail.toLowerCase()
  if (email === CS_MAILBOX) return 'self'
  if (NO_REPLY.test(email.split('@')[0] + '@')) return 'no_reply'
  const plat = platformOf(email)
  if (plat && MARKETPLACE.has(plat)) return 'marketplace'
  if (p.bulk) return 'bulk'
  return 'person'
}

/** Why this mail is Not CS, or null when it is a customer conversation. */
export function notCsReason(p: { fromEmail: string; subject: string; body: string; bulk: boolean }): string | null {
  const email = p.fromEmail.toLowerCase()
  if (email === CS_MAILBOX) return `From ${CS_MAILBOX}`
  if (NO_REPLY.test(email.split('@')[0] + '@')) return 'No-reply sender'
  const plat = platformOf(email)
  if (plat) return plat === 'bank' ? 'From a bank' : plat === 'payments' ? 'From a payment service' : `From ${plat}`
  const text = `${p.subject}\n${p.body}`.slice(0, 5000)
  if (JOB.test(text)) return 'Job application'
  if (SPONSOR.test(text)) return 'Sponsorship / collaboration pitch'
  if (VENDOR.test(text)) return 'Vendor / OEM supplier pitch'
  if (p.bulk) return 'Newsletter / bulk mail'
  return null
}
