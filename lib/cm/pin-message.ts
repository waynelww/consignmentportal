// Central Market: the PIN message the admin sends a PT (Settings → Staff & PINs).
// Pure. The PIN passes through these functions once, into the message the admin is about
// to send. It is never stored, logged, or put in the PT till-link message (which stays PIN-free).

export const TILL_URL = 'https://consignmentportal.vercel.app/cm'

/** The exact text. For a test PT the first line is "(TEST account)". */
export function buildPinMessage(input: { name: string; pin: string; isTest: boolean }): string {
  const lines = [
    ...(input.isTest ? ['(TEST account)'] : []),
    `Hi ${input.name.trim()}, here's your Xocks Central Market till login.`,
    `Till: ${TILL_URL}`,
    `Your PIN: ${input.pin}`,
    "Keep this PIN to yourself, don't share it with anyone. If you think someone else knows it, tell the admin and we'll reset it.",
  ]
  return lines.join('\n')
}

/**
 * A stored phone as the digits WhatsApp wants, with the 60 country code: 012-345 6789 and
 * +60 12-345 6789 both become 60123456789. Null when the number cannot be a phone.
 */
export function whatsappDigits(phone: string | null | undefined): string | null {
  if (!phone) return null
  let d = phone.replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.startsWith('0')) d = `60${d.slice(1)}`
  else if (!d.startsWith('60')) d = `60${d}`
  return d.length >= 10 && d.length <= 15 ? d : null
}

/** wa.me link with the message. With no usable phone it opens WhatsApp's chat picker instead. */
export function whatsappPinUrl(phone: string | null | undefined, text: string): string {
  const digits = whatsappDigits(phone)
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/'
  return `${base}?text=${encodeURIComponent(text)}`
}
