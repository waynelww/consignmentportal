'use client'

// "Put this on your phone": shown on a phone browser only, never inside the installed app.
import { useEffect, useState } from 'react'

export function InstallCard() {
  const [phone, setPhone] = useState<'iphone' | 'android' | null>(null)
  useEffect(() => {
    const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
    if (installed) return
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) setPhone('iphone')
    else if (/android/i.test(navigator.userAgent)) setPhone('android')
  }, [])
  if (!phone) return null
  return (
    <section className="rounded-xl bg-[#0A0A0A] p-4 text-sm text-white">
      <h2 className="font-semibold text-[#FFD700]">Put this on your phone</h2>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        {phone === 'iphone'
          ? <><li>Open this page in Safari and tap Share.</li><li>Tap Add to Home Screen, then Add.</li><li>Open Xocks Sales and sign in once.</li></>
          : <><li>Open this page in Chrome and tap the three dots.</li><li>Tap Add to Home screen, then Install.</li><li>Open Xocks Sales from your home screen.</li></>}
      </ol>
    </section>
  )
}
