// The kiosk this till page is for, in the browser. The till never asks: /cm is Central Market,
// /sunway is Sunway Pyramid (see lib/cm/kiosks.ts). Every /api/cm call sends it in the
// x-cm-kiosk header; queued offline items carry it, and an old item with none is Central Market.
import { DEFAULT_KIOSK, kioskFromTillPath, kioskName, kioskShort } from './kiosks'

/** The kiosk code of the page this code runs on (cm outside a browser or on an unknown path). */
export function currentKiosk(): string {
  if (typeof window === 'undefined') return DEFAULT_KIOSK
  return kioskFromTillPath(window.location.pathname)
}

export const currentKioskName = (): string => kioskName(currentKiosk())
export const currentKioskShort = (): string => kioskShort(currentKiosk())

/**
 * The till texts and the guide are written for Central Market. On another kiosk the name is
 * swapped in (the screenshots stay the same). Central Market text is returned unchanged.
 */
export function forKiosk(text: string, code: string = currentKiosk()): string {
  if (code === DEFAULT_KIOSK) return text
  return text.replaceAll('Central Market', kioskName(code))
}
