// Selling window for the Event POS. Before the event's start date (Malaysia
// time) part-timers can sign in and browse, but a sale is refused. The sale
// API enforces this too; the page only uses it to show the banner.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** True when today (YYYY-MM-DD, Malaysia) is the start date or later. */
export function sellingOpen(startDate: string, today: string): boolean {
  return today >= startDate
}

/** "Fri 18 Dec" for a plain YYYY-MM-DD. Built by hand so it is the same on server and phone. */
export function dayShort(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]
  return `${wd} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

/** Banner text while selling is locked. */
export function sellingOpensText(startDate: string): string {
  return `Selling opens on ${dayShort(startDate)}`
}
