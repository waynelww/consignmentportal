'use client'

// "Copy" + "Open WhatsApp" for a text we cannot send by API yet. The person
// pastes it into the group themselves. The link carries the text, not a number.
import { Copy, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { whatsappShareUrl } from '@/lib/wa/share-link'

export function CopySendButtons({ text, label = 'WhatsApp', disabled }: { text: string; label?: string; disabled?: boolean }) {
  function copy() {
    navigator.clipboard.writeText(text)
      .then(() => toast.success(`${label} text copied`))
      .catch(() => toast.error('Copy failed — select the text and copy it instead'))
  }
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={copy} disabled={disabled || !text}
        className="flex items-center gap-1.5 bg-[#FFD700] hover:bg-[#f0cb00] text-gray-900 font-semibold text-sm rounded-lg px-4 py-2 disabled:opacity-50">
        <Copy className="w-4 h-4" /> Copy
      </button>
      <a href={whatsappShareUrl(text)} target="_blank" rel="noopener noreferrer"
        aria-disabled={disabled || !text}
        className={`flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-sm font-medium rounded-lg px-4 py-2 ${disabled || !text ? 'pointer-events-none opacity-50' : ''}`}>
        <ExternalLink className="w-4 h-4" /> Open WhatsApp
      </a>
    </div>
  )
}
