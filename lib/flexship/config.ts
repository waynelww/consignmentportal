// Flexship portal settings. Sign-in comes ONLY from the env vars FLEXSHIP_USERNAME and
// FLEXSHIP_PASSWORD (set by the operator in Vercel). Never log, print or return them.
//
// The page addresses below are the only places to change if Flexship moves a page.
// FLEXSHIP_BASE_URL exists for local tests (a mock portal on localhost); leave it unset in Vercel.

export const FLEXSHIP_DEFAULT_BASE = 'https://flexship.com.my'

export function flexshipBase(): string {
  return (process.env.FLEXSHIP_BASE_URL || FLEXSHIP_DEFAULT_BASE).replace(/\/+$/, '')
}

export function flexshipConfigured(): boolean {
  return !!(process.env.FLEXSHIP_USERNAME && process.env.FLEXSHIP_PASSWORD)
}

/** Paths, relative to the base. Overridable by env while tuning against the real portal. */
export const FLEXSHIP_PATHS = {
  login: () => process.env.FLEXSHIP_LOGIN_PATH || '/index.php?route=account/login',
  logout: () => process.env.FLEXSHIP_LOGOUT_PATH || '/index.php?route=account/logout',
  /** Order list. When unset, the link labelled "Order List"/"Orders" after sign-in is used. */
  orderList: () => process.env.FLEXSHIP_ORDER_LIST_PATH || '',
  /** Marketplace Order Error Log. When unset, the link labelled "Error Log" after sign-in is used. */
  errorLog: () => process.env.FLEXSHIP_ERROR_LOG_PATH || '',
  tracking: (trackingNo: string) =>
    `/index.php?route=information/order_tracking/orderTrackingSearch&inline=1&order_tracking_search=${encodeURIComponent(trackingNo)}`,
}

/** The parcel's Flexship tracking page (for the team). */
export function flexshipTrackingUrl(trackingNo: string): string {
  return `${FLEXSHIP_DEFAULT_BASE}${FLEXSHIP_PATHS.tracking(trackingNo)}`
}

/** The public J&T Express Malaysia tracking page. */
export function jtTrackingUrl(trackingNo: string): string {
  return `https://www.jtexpress.my/tracking/${encodeURIComponent(trackingNo)}`
}

/**
 * Removes the Flexship username and password (and anything that looks like a cookie) from a
 * string before it is logged, stored or returned.
 */
export function redactSecrets(text: string): string {
  let out = String(text ?? '')
  for (const secret of [process.env.FLEXSHIP_PASSWORD, process.env.FLEXSHIP_USERNAME]) {
    if (secret && secret.length >= 3) out = out.split(secret).join('[redacted]')
  }
  out = out.replace(/(cookie|set-cookie|password|passwd|pwd)\s*[:=]\s*[^\s;,&]+/gi, '$1=[redacted]')
  return out.slice(0, 500)
}
