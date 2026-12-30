'use client'

// PIN login: one tile per part-timer, then the keypad. Names only; PINs never leave the server.
import { useKiosk } from './kiosk'
import { useCallback, useState } from 'react'
import type { CmStaff } from '@/lib/cm/client-types'
import { Banner, PinKeypad } from './ui'
import { HelpButton } from '@/components/cm/guide/Guide'

export function Login({ staff, online, waiting, attention, needSignIn, onSignIn, onOpenQueue, onTakeOver }: {
  staff: CmStaff[]
  online: boolean
  waiting: number
  attention: number
  needSignIn: boolean
  onSignIn: (staffId: string, pin: string) => Promise<string | null>
  onOpenQueue: () => void
  /** Taking over a shift from another till: enter the code (or scan the QR). */
  onTakeOver: () => void
}) {
  const kiosk = useKiosk()
  const [picked, setPicked] = useState<CmStaff | null>(null)
  const pickedId = picked?.id ?? null
  const submit = useCallback((pin: string) => (pickedId ? onSignIn(pickedId, pin) : Promise.resolve('Pick your name first')), [pickedId, onSignIn])

  if (picked) {
    return (
      <PinKeypad name={picked.name} onBack={() => setPicked(null)} onComplete={submit} />
    )
  }

  return (
    <div className="min-h-[100dvh] bg-white px-4 pt-2 pb-8">
      <div className="flex justify-end h-10"><HelpButton /></div>
      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide text-center mt-6">{kiosk.name}</p>
      <h1 className="text-2xl font-bold text-gray-900 text-center mt-1 mb-6">Who&apos;s selling?</h1>

      <div className="space-y-2 mb-4">
        {!online && <Banner tone="warn">Offline. You can only sign in with a connection.</Banner>}
        {(waiting > 0 || attention > 0 || needSignIn) && (
          <button onClick={onOpenQueue} className="w-full text-left">
            <Banner tone={attention > 0 ? 'bad' : 'warn'}>
              {needSignIn ? 'Sign in to send the items waiting on this phone. ' : ''}
              {waiting > 0 ? `${waiting} waiting to sync. ` : ''}
              {attention > 0 ? `${attention} need attention. ` : ''}
              <span className="font-semibold underline">Open list</span>
            </Banner>
          </button>
        )}
      </div>

      {staff.length === 0 ? (
        <p className="text-sm text-gray-500 text-center">
          {online ? `No ${kiosk.name} part-timers yet. Ask an admin to add you.` : 'Connect to the internet once to load the list of part-timers.'}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {staff.map((s) => (
            <button key={s.id} onClick={() => setPicked(s)}
              className="rounded-2xl border border-gray-200 bg-gray-50 active:bg-gray-100 py-6 px-3 flex flex-col items-center gap-2">
              <span className="w-12 h-12 rounded-full bg-[#008060] text-white text-lg font-bold flex items-center justify-center">{s.name.slice(0, 1).toUpperCase()}</span>
              <span className="text-sm font-semibold text-gray-900 text-center leading-tight">{s.name}</span>
            </button>
          ))}
        </div>
      )}

      <button onClick={onTakeOver} className="mt-6 w-full h-12 rounded-xl border border-gray-300 text-sm font-semibold text-gray-800 active:bg-gray-50">
        Taking over a shift? Enter the code
      </button>
    </div>
  )
}
