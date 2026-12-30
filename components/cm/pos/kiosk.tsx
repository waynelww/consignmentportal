'use client'

// The kiosk this till is for (Central Market at /cm, Sunway Pyramid at /sunway). The page
// passes it in, so the first render on the server and in the browser agree.
import { createContext, useContext } from 'react'
import { DEFAULT_KIOSK, kioskName, kioskShort } from '@/lib/cm/kiosks'
import { forKiosk } from '@/lib/cm/client-kiosk'

export const KioskContext = createContext<string>(DEFAULT_KIOSK)

export function useKiosk(): { code: string; name: string; short: string; t: (text: string) => string } {
  const code = useContext(KioskContext)
  return { code, name: kioskName(code), short: kioskShort(code), t: (text: string) => forKiosk(text, code) }
}
