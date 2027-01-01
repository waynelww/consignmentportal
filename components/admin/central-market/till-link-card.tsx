'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Card, useAdminKiosk } from '@/components/admin/central-market/ui'
import { tillPath } from '@/lib/cm/kiosks'

// Admin card: the PT till link and a ready-to-send message. Never includes a PIN.
export function TillLinkCard() {
  const kiosk = useAdminKiosk()
  const path = tillPath(kiosk.code)
  const [origin, setOrigin] = useState<string | null>(null)
  useEffect(() => { setOrigin(window.location.origin) }, [])

  const link = origin ? `${origin}${path}` : path
  const message = [
    `Hi, this is the new ${kiosk.name} till:`,
    link,
    'Your PIN will be sent to you separately. Keep it to yourself — every sale and stock count is recorded under your PIN.',
    "Tip: open the link in Chrome/Safari, then 'Add to Home Screen' so it opens like an app.",
  ].join('\n')

  function copy(text: string) {
    navigator.clipboard.writeText(text)
      .then(() => toast.success('Link copied'))
      .catch(() => toast.error('Copy failed'))
  }

  return (
    <Card title={`PT till link · ${kiosk.name}`}>
      <div className="space-y-3">
        <p className="font-mono text-sm break-all rounded-lg bg-gray-50 border border-gray-200 px-3 py-2">{link}</p>
        <div className="flex items-center gap-2 flex-wrap">
          <a href={path} target="_blank" rel="noopener noreferrer"
            className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-medium hover:bg-gray-50">Open till</a>
          <button type="button" onClick={() => copy(link)}
            className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-medium hover:bg-gray-50">Copy link</button>
          <button type="button" onClick={() => copy(message)}
            className="px-3 py-2 bg-[#0A0A0A] text-white rounded-lg text-sm font-semibold hover:bg-gray-800 transition-colors">Copy message for PT</button>
        </div>
        <p className="text-xs text-gray-500">The PIN is never in this message. Send each PT their PIN separately.</p>
      </div>
    </Card>
  )
}
