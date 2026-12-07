'use client'

// Central Market phone: session gate (PIN login) and screen routing. All the state and
// the offline rules live in useCmSession; this file only wires the screens together.
import { useState } from 'react'
import { toast } from 'sonner'
import type { CmScreen, EndResponse } from '@/lib/cm/client-types'
import { useCmSession } from './useCmSession'
import { Login } from './Login'
import { Home } from './Home'
import { Sell, EMPTY_CART, type CartState } from './Sell'
import { Refill } from './Refill'
import { EndShift } from './EndShift'
import { StartShift } from './StartShift'
import { Void } from './Void'
import { Result } from './Result'
import { QueueSheet } from './QueueSheet'
import { Centered, PhotoContext } from './ui'

export function CmApp() {
  const s = useCmSession()
  const [screen, setScreen] = useState<CmScreen>('home')
  const [cart, setCart] = useState<CartState>(EMPTY_CART)
  const [result, setResult] = useState<EndResponse | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)

  if (!s.booted) return <Centered><p className="text-sm text-gray-400">Loading…</p></Centered>

  const home = () => setScreen('home')
  const catalog = s.catalog
  const shift = s.openShift

  function renderScreen() {
    if (!s.me) return null
    switch (screen) {
      case 'home':
        return (
          <Home
            name={s.me.name}
            state={s.state}
            today={s.today}
            online={s.online}
            waiting={s.waiting}
            attention={s.attention}
            needSignIn={s.needSignIn}
            lastResult={s.lastResult}
            onGo={(next) => {
              if ((next === 'sell' || next === 'refill') && !catalog) { toast.error('Connect once to load the till.'); return }
              setScreen(next)
            }}
            onOpenQueue={() => setQueueOpen(true)}
            onSignOut={async () => {
              if (cart.order.some((k) => (cart.counts[k] ?? 0) > 0)) {
                toast.error('Finish or clear the cart before switching person')
                return
              }
              const err = await s.signOut()
              if (err) toast.error(err)
              else setScreen('home')
            }}
            onOpenResult={() => {
              if (!s.lastResult) return
              setResult(s.lastResult.response)
              setScreen('result')
            }}
            onDismissResult={() => { void s.dismissLastResult() }}
          />
        )

      case 'sell':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return (
          <Sell
            catalog={catalog}
            cart={cart}
            setCart={setCart}
            pendingQty={s.pendingQty}
            online={s.online}
            onBack={home}
            onDone={() => setCart(EMPTY_CART)}
            onSale={(args) => s.recordSale({
              clientId: args.clientId,
              shiftId: shift.id,
              payment: args.payment,
              lines: args.lines,
              discountId: args.discountId,
              cashReceived: args.cashReceived,
              total: args.total,
            })}
          />
        )

      case 'refill':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return <Refill zones={catalog.zones} online={s.online} onBack={home} onSubmit={s.submitRefill} />

      case 'end':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return (
          <EndShift
            zones={catalog.zones}
            qrToday={s.state?.today.qr ?? 0}
            online={s.online}
            onBack={home}
            onSubmit={(a) => (a.closing
              ? s.submitEnd({ ...a, incomingStaffId: null, flags: [], recounts: [], keepHelper: false })
              : Promise.resolve({ state: 'refused' as const, message: 'A mid-day handover needs the incoming PT. That screen is not finished yet.' }))}
            onResult={(res) => { setResult(res); setScreen('result') }}
            onQueued={() => { toast.success('Shift end saved on this phone. It sends when online.'); home() }}
          />
        )

      case 'start':
        if (!catalog || !s.state) return <NeedsShift onBack={home} message="Connect once to load the shift." />
        if (shift) return <NeedsShift onBack={home} message="A shift is already open. End it first." />
        return (
          <StartShift
            state={s.state}
            zones={catalog.zones}
            staffList={s.staffList}
            meId={s.me.id}
            online={s.online}
            onBack={home}
            onStart={s.startShift}
          />
        )

      case 'void':
        if (!shift) return <NeedsShift onBack={home} />
        return (
          <Void
            sales={s.sales}
            queue={s.queue}
            openShiftId={shift.id}
            online={s.online}
            onBack={home}
            onVoid={s.submitVoid}
          />
        )

      case 'result':
        if (!result) return null
        return <Result response={result} onDone={() => { setResult(null); home() }} />
    }
  }

  return (
    <PhotoContext.Provider value={s.photos}>
      {s.me ? renderScreen() : (
        <Login
          staff={s.staffList}
          online={s.online}
          waiting={s.waiting}
          attention={s.attention}
          needSignIn={s.needSignIn}
          onSignIn={async (staffId, pin) => {
            const err = await s.signIn(staffId, pin)
            if (!err) setScreen('home')
            return err
          }}
          onOpenQueue={() => setQueueOpen(true)}
        />
      )}
      {queueOpen && (
        <QueueSheet
          queue={s.queue}
          online={s.online}
          needSignIn={s.needSignIn}
          onRetry={(id) => { void s.retryItem(id) }}
          onSyncNow={() => { void s.syncNow() }}
          onClose={() => setQueueOpen(false)}
        />
      )}
    </PhotoContext.Provider>
  )
}

function NeedsShift({ onBack, message }: { onBack: () => void; message?: string }) {
  return (
    <Centered>
      <p className="text-lg font-semibold text-gray-900">{message ?? 'Start a shift first'}</p>
      <p className="text-sm text-gray-500 mt-1">
        {message ? 'End the open shift from Home.' : 'Sales, refills and voids need an open shift.'}
      </p>
      <button onClick={onBack} className="mt-6 h-12 px-6 rounded-xl bg-gray-900 text-white font-semibold">Back to home</button>
    </Centered>
  )
}
