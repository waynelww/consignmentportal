'use client'

// "Get view-only link" for the setup team: no login, always the latest
// version. Regenerating makes the old link stop working at once.

import { useState } from 'react'
import { toast } from 'sonner'
import { Link2, Copy, RefreshCw, Loader2 } from 'lucide-react'

export function ShareLinkCard({ eventId, token, onChanged }: { eventId: string; token: string | null; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const url = token ? `${typeof window !== 'undefined' ? window.location.origin : ''}/layout-view/${token}` : null

  async function call(action: 'create' | 'regenerate') {
    if (action === 'regenerate' && !window.confirm('Make a new link? The current link will stop working straight away.')) return
    setBusy(true)
    try {
      const res = await fetch(`/api/events/${eventId}/layout/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not make the link'); return }
      toast.success(action === 'create' ? 'View-only link ready' : 'New link made. The old link no longer works.')
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copied')
    } catch {
      window.prompt('Copy this link', url)
    }
  }

  return (
    <section className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Link2 size={15} /> View-only link</h3>
      <p className="text-[11px] text-gray-500 mb-3">For the setup team. No login. Shows the latest layout, the two lists and any changes after Final.</p>
      {!url ? (
        <button type="button" onClick={() => call('create')} disabled={busy}
          className="flex items-center gap-1.5 rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] disabled:opacity-40">
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />} Get view-only link
        </button>
      ) : (
        <div className="space-y-2">
          <input readOnly value={url} onFocus={(e) => e.currentTarget.select()}
            className="w-full px-3 py-2 text-xs font-mono border border-gray-200 rounded-lg bg-gray-50" />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={copy} className="flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold hover:bg-gray-200"><Copy size={13} /> Copy link</button>
            <button type="button" onClick={() => call('regenerate')} disabled={busy}
              className="flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-40">
              {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Regenerate (old link stops)
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
