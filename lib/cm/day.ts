// Central Market business day: the calendar day in Kuala Lumpur, like the event POS.
export const CM_TZ = 'Asia/Kuala_Lumpur'

export function cmBusinessDay(at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CM_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

export function cmWhenLabel(at: Date = new Date()): string {
  const d = new Intl.DateTimeFormat('en-GB', { timeZone: CM_TZ, day: 'numeric', month: 'short' }).format(at)
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: CM_TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(at)
  return `${d} ${t.replace(' ', '').toLowerCase()}`
}
