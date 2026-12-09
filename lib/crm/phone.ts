// Xocks Card (CRM) phone rule: Malaysian mobile numbers only, stored as +60 + national number
// (e.g. +60123456789). Accepts 012-345 6789, +60 12 345 6789, 60123456789, 0123456789.
// Pure: no database, no network. Pinned by scripts/test-crm.ts.

export function normalizeCardPhone(raw: string): string | null {
  const trimmed = raw.trim()
  let digits = trimmed.replace(/\D/g, '')
  if (!digits) return null
  if (digits.startsWith('6060')) return null
  if (digits.startsWith('60')) digits = digits.slice(2)
  else if (digits.startsWith('0')) digits = digits.slice(1)
  // Malaysian mobiles: 1 followed by 8 or 9 digits (01x-xxxxxxx / 01x-xxxxxxxx).
  if (!/^1\d{8,9}$/.test(digits)) return null
  return `+60${digits}`
}
