// Barcode scanning on the Central Market Sell screen. Pure.
// A scan means one thing: find the pair tile with that barcode, then the SAME gate the tile
// tap uses decides whether it adds. Refusals never carry a stock figure: a PT never sees one.
import { findByBarcode } from '../barcode/normalize'
import { formatRm } from './money'

/** The fields a scan needs from a CM tile. */
export interface ScanTile {
  id: string
  name: string
  barcode: string | null
  is_pair: boolean
  is_patch: boolean
  price: number
  image_url: string | null
  in_stock: boolean
}

/**
 * The tile tap gate: greyed out only when online and the server says the tile is not in
 * stock. Offline, a tile is never blocked (the server checks on sync). Tiles and scans both
 * call this, so they cannot disagree.
 */
export function isUnavailable(t: Pick<ScanTile, 'in_stock'>, online: boolean): boolean {
  return online && !t.in_stock
}

/**
 * Which tile a scanned code means. Only pair tiles: patches and add-ons have no tag to scan
 * and keep working by tap. Normalised with the same 12/13-digit rule as the event POS.
 */
export function matchScanTile<T extends ScanTile>(tiles: readonly T[], code: string): T | undefined {
  return findByBarcode(tiles.filter((t) => t.is_pair && !t.is_patch), code)
}

export type ScanResult<T extends ScanTile> =
  | { state: 'added'; tile: T }
  | { state: 'unavailable'; tile: T }
  | { state: 'not_found'; code: string }

export function resolveScan<T extends ScanTile>(tiles: readonly T[], code: string, online: boolean): ScanResult<T> {
  const tile = matchScanTile(tiles, code)
  if (!tile) return { state: 'not_found', code }
  if (isUnavailable(tile, online)) return { state: 'unavailable', tile }
  return { state: 'added', tile }
}

export interface ScanFeedbackView {
  tone: 'ok' | 'warn' | 'error'
  title: string
  detail: string
  imageUrl: string | null
}

/**
 * What the scanner shows for a result. `titleOf` gives the product title (the event POS
 * drops the series prefix, so the title reads "Ankle - Black").
 */
export function scanFeedback<T extends ScanTile>(result: ScanResult<T>, titleOf: (name: string) => string): ScanFeedbackView {
  switch (result.state) {
    case 'added':
      return {
        tone: 'ok',
        title: titleOf(result.tile.name),
        detail: `${formatRm(result.tile.price)} · added`,
        imageUrl: result.tile.image_url,
      }
    case 'unavailable':
      return {
        tone: 'warn',
        title: titleOf(result.tile.name),
        detail: 'Not available to sell right now',
        imageUrl: result.tile.image_url,
      }
    case 'not_found':
      return { tone: 'error', title: 'Not at Central Market', detail: result.code, imageUrl: null }
  }
}
