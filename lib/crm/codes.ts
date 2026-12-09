// Xocks Card voucher codes. Same unambiguous alphabet as Gang's codes (no O, I, L, 0), so a
// code can be read out loud on WhatsApp and typed at the till. Prefix XCARD- keeps them apart
// from every Gang code. Uniqueness is enforced by the database; a collision just rolls a new code.
export const CARD_CODE_PREFIX = 'XCARD-'
const SAFE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ123456789'

export function generateCardCode(random: () => number = Math.random): string {
  let body = ''
  for (let i = 0; i < 8; i++) body += SAFE_CHARS[Math.floor(random() * SAFE_CHARS.length)]
  return `${CARD_CODE_PREFIX}${body}`
}

export function isCardCode(code: string): boolean {
  return code.toUpperCase().startsWith(CARD_CODE_PREFIX) && /^XCARD-[A-HJKMNP-Z1-9]{8}$/.test(code.toUpperCase())
}

/** Shows only the last 4 characters: XCARD-ABCD2345 -> ••••••••••••2345 */
export function maskCardCode(code: string): string {
  return `${'•'.repeat(Math.max(0, code.length - 4))}${code.slice(-4)}`
}

const MYT = 'Asia/Kuala_Lumpur'

/** Expiry date in Malaysian time, DD/MM/YYYY. */
export function formatMytDate(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: MYT, day: '2-digit', month: '2-digit', year: 'numeric' }).format(at)
}
