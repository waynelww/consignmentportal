'use client'

// Start shift: the FIRST shift of the day only. The PT enters the opening float (the
// default from the server). Later shifts start through the handover screen, never here.
// Needs a connection (the server must see the PINs and the day).
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { newId } from '@/lib/cm/sync'
import type { CmState } from '@/lib/cm/client-types'
import { Banner, Centered, FullScreen, parseMoney, rm } from './ui'

export function StartShift({ state, online, onBack, onHandover, onStart }: {
  state: CmState
  online: boolean
  onBack: () => void
  onHandover: () => void
  onStart: (body: { client_id: string; opening_float: number }) => Promise<{ ok: true } | { ok: false; message: string }>
}) {
  if (state.open_shift) {
    return (
      <Centered>
        <p className="text-lg font-semibold text-gray-900">A shift is open. Start it with a handover.</p>
        <p className="text-sm text-gray-500 mt-1">The next shift starts when the current one hands over.</p>
        <button onClick={onHandover} className="mt-6 h-12 px-6 rounded-xl bg-[#008060] text-white font-semibold">Go to handover</button>
        <button onClick={onBack} className="mt-3 h-11 px-6 text-sm text-gray-600 block mx-auto">Back to home</button>
      </Centered>
    )
  }
  if (!state.first_of_day) {
    return (
      <Centered>
        <p className="text-lg font-semibold text-gray-900">Today&apos;s shifts are closed.</p>
        <p className="text-sm text-gray-500 mt-1">The next shift starts tomorrow with the opening float.</p>
        <button onClick={onBack} className="mt-6 h-12 px-6 rounded-xl bg-gray-900 text-white font-semibold">Back to home</button>
      </Centered>
    )
  }
  return <OpenDay state={state} online={online} onBack={onBack} onStart={onStart} />
}

function OpenDay({ state, online, onBack, onStart }: {
  state: CmState
  online: boolean
  onBack: () => void
  onStart: (body: { client_id: string; opening_float: number }) => Promise<{ ok: true } | { ok: false; message: string }>
}) {
  const clientId = useRef(newId())
  const [floatText, setFloatText] = useState(String(state.default_float))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const floatValue = parseMoney(floatText)
  const valid = floatValue !== null && online

  async function submit() {
    if (busy || !valid || floatValue === null) return
    setBusy(true)
    setError(null)
    const out = await onStart({ client_id: clientId.current, opening_float: floatValue })
    setBusy(false)
    if (out.ok) {
      toast.success('Shift started')
      onBack()
      return
    }
    setError(out.message)
  }

  return (
    <FullScreen title="Opening shift" onBack={onBack}>
      <div className="p-3 space-y-3 pb-40">
        {!online && <Banner tone="warn">Starting a shift needs a connection. Get online, then try again.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}

        <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
          <p className="text-sm text-gray-700">First shift of the day. Count the opening cash float.</p>
          <label className="block">
            <span className="text-xs font-medium text-gray-500">Opening float (RM)</span>
            <input inputMode="decimal" value={floatText} onChange={(e) => setFloatText(e.target.value.replace(/[^\d.]/g, ''))}
              className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
        </section>
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={submit} disabled={!valid || busy}
          className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
          {busy ? 'Starting…' : `Start shift · float ${floatValue !== null ? rm(floatValue) : '—'}`}
        </button>
      </div>
    </FullScreen>
  )
}
