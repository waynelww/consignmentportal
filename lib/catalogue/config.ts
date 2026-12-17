// Colour Catalogue settings: the ONE place to change the kept colour list.
//
// Kept (regular) colour numbers: these stay in the range and get restocked.
// Every other number from 1 to 56 is a "flush" colour: being discontinued, sold
// until it runs out, never restocked. To change the range, edit this list only
// (flush = anything not on it).
export const KEPT_COLOUR_NUMBERS: readonly number[] = [
  6, 9, 13, 14, 15, 16, 17, 18, 19, 21, 26, 27, 29, 30, 31, 32, 35, 38, 46, 48, 54, 55, 56,
]

// Shopify location the catalogue reads (READ-ONLY, never written).
export const OFFICE_HQ_LOCATION_ID = 'gid://shopify/Location/97815986484'

export type CutKey = 'A' | 'H' | 'C' | 'K' | 'V'

// Sections in display order, and the exact Shopify product title each reads
// (checked in Shopify on 17 Dec 2026). No Show reads the ONLINE product on
// purpose: "Plain Series - No Show Socks (Offline)" is not stocked at Office (HQ).
export const CATALOGUE_SECTIONS: readonly { key: CutKey; title: string; productTitle: string; flushSplit: boolean }[] = [
  { key: 'A', title: 'Ankle', productTitle: 'Ankle (Offline)', flushSplit: true },
  { key: 'H', title: 'Half', productTitle: 'Half (Offline)', flushSplit: true },
  { key: 'C', title: 'Crew', productTitle: 'Crew (Offline)', flushSplit: true },
  // Kids uses its own numbering (K1–K12): one block, never split.
  { key: 'K', title: 'Kids', productTitle: 'Kids (Offline)', flushSplit: false },
  // No Show: all its colours are kept today; a non-kept number would go to a flush block.
  { key: 'V', title: 'No Show', productTitle: 'Plain Series - No Show Socks', flushSplit: true },
]

/**
 * "Available at Office": this many pairs or more at Office (HQ) (exactly 3 is not).
 * ONE cutoff for the store catalogue AND the store restock request (page + API).
 */
export const OFFICE_AVAILABLE_MIN_PAIRS = 4
/** Store view shows a colour only from this many pairs (same cutoff as above). */
export const STORE_MIN_PAIRS = OFFICE_AVAILABLE_MIN_PAIRS

/** True when Office (HQ) holds enough pairs for a store to see / request the colour. */
export function isAvailableAtOffice(qty: number): boolean {
  return qty >= OFFICE_AVAILABLE_MIN_PAIRS
}
/** Admin view: this many pairs or fewer (incl. out of stock) shows in red. */
export const LOW_RED_MAX = 3
/** Admin summary "close to cutoff": STORE_MIN_PAIRS .. this many pairs. */
export const CLOSE_TO_CUTOFF_MAX = 6

export const FLUSH_HEADING = 'Flush colours'
export const REGULAR_HEADING = 'Regular colours'
export const FLUSH_NOTE = "Limited stock, while stocks last. These colours are being discontinued and won't be restocked."
export const CATALOGUE_TITLE = 'Color Reference Catalog'
export const SHOPIFY_ERROR_MESSAGE = "Couldn't load stock from Shopify, try again"

/** Collab products reuse our SKUs; never show them. */
export const COLLAB_PATTERN = /luwis|we\s*want\s*jam|\bwwj\b/i

// Store restock request: Office (HQ) check and similar-colour suggestions.
/** Up to this many similar colours are offered for an out-of-stock colour. */
export const RESTOCK_MAX_SUGGESTIONS = 3
/** CIEDE2000 above this = not really similar: the options are labelled "Closest available". */
export const SIMILAR_MAX_DELTA_E = 25
export const OFFICE_OUT_LABEL = 'Out of stock at Office'
export const OFFICE_CHECK_ERROR_MESSAGE = "Couldn't check Office stock, try again"
export const officeOutMessage = (code: string) => `${code} is out of stock at Office. Pick a similar colour.`
