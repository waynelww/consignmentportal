'use client'

// Kiosk till phone (Central Market at /cm, Sunway Pyramid at /sunway, same code): session gate (PIN login) and screen routing. All the state and
// the offline rules live in useCmSession; this file only wires the screens together.
import { KioskContext } from './kiosk'
import { DEFAULT_KIOSK } from '@/lib/cm/kiosks'
import { useState } from 'react'
import { toast } from 'sonner'
import type { CmScreen, EndResponse } from '@/lib/cm/client-types'
import { useCmSession } from './useCmSession'
import { Login } from './Login'
import { Home } from './Home'
import { Sell, EMPTY_CART, type CartState } from './Sell'
import { cartHasItems } from '@/lib/cm/cart'
import { Refill } from './Refill'
import { EndShift } from './EndShift'
import { StartShift } from './StartShift'
import { Handover, type LocalHandover } from './Handover'
import { HandoverIn, HandoverCodeEntry, type PendingJoin } from './HandoverIn'
import { Void } from './Void'
import { Writeoff } from './Writeoff'
import { Exchange } from './Exchange'
import { Restock } from './Restock'
import { Opening } from './Opening'
import { Result } from './Result'
import { QueueSheet } from './QueueSheet'
import { Banner, Centered, PhotoContext, TestBanner, TestModeContext } from './ui'
import { GuideProvider } from '@/components/cm/guide/Guide'
import { topicForScreen, type CmGuideScreen } from '@/lib/cm/guide/content'
import { shiftRole } from '@/lib/cm/shift-role'

export function CmApp({ handoverToken, kiosk = DEFAULT_KIOSK }: { handoverToken?: string; kiosk?: string } = {}) {
  return (
    <KioskContext.Provider value={kiosk}>
      <CmTill handoverToken={handoverToken} />
    </KioskContext.Provider>
  )
}

function CmTill({ handoverToken }: { handoverToken?: string }) {
  const s = useCmSession()
  const [screen, setScreen] = useState<CmScreen>('home')
  const [cart, setCart] = useState<CartState>(EMPTY_CART)
  const [result, setResult] = useState<EndResponse | null>(null)
  const [logoutAfterResult, setLogoutAfterResult] = useState<string | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)
  // Taking over a shift from another till: the QR link (token) or the typed code.
  const [pending, setPending] = useState<PendingJoin | null>(handoverToken ? { token: handoverToken } : null)
  const [codeEntry, setCodeEntry] = useState(false)
  // A handover this phone started. Kept here, so leaving the screen does not lose the code.
  const [handover, setHandover] = useState<LocalHandover | null>(null)
  // Bumped on each sign-in: the guide shows its first-time walkthrough once per phone.
  const [walkKey, setWalkKey] = useState(0)

  // The guide topic for the screen on show: the Help button opens its steps.
  // An incoming handover is pending from the QR or the typed code: 9B (Take over) whether or not the PT is signed in yet.
  const guideScreen: CmGuideScreen | null = pending
    ? 'handover-in'
    : !s.me
      ? (codeEntry ? 'handover-in' : 'login')
      : screen === 'home'
      ? (shiftRole(s.state?.open_shift ?? null, s.state?.staff.id ?? null) === 'not_on_shift' ? 'not-on-shift' : 'home')
      : screen
  const guideTopic = guideScreen ? topicForScreen(guideScreen) : null

  if (!s.booted) {
    return (
      <GuideProvider screenTopic={null} testBanner={false}>
        <Centered><p className="text-sm text-gray-400">Loading…</p></Centered>
      </GuideProvider>
    )
  }

  const home = () => setScreen('home')
  const catalog = s.catalog
  const shift = s.openShift

  function renderOpening() {
    if (!s.me || !s.state) return <NeedsShift onBack={home} message="Connect once to load the shift." />
    return (
      <Opening
        staffId={s.me.id}
        staffName={s.me.name}
        test={Boolean(s.state.test_mode)}
        online={s.online}
        onBack={() => { void s.refreshState(); home() }}
        onConfirmed={s.refreshState}
        onStartShift={async () => { await s.refreshState(); setScreen('start') }}
      />
    )
  }

  function renderScreen() {
    if (!s.me) return null
    switch (screen) {
      case 'home':
        return (
          <Home
            handoverPending={Boolean(handover)}
            name={s.me.name}
            state={s.state}
            today={s.today}
            online={s.online}
            waiting={s.waiting}
            attention={s.attention}
            needSignIn={s.needSignIn}
            lastResult={s.lastResult}
            onGo={(next) => {
              if ((next === 'sell' || next === 'refill' || next === 'handover' || next === 'end' || next === 'writeoff' || next === 'exchange' || next === 'restock') && !catalog) { toast.error('Connect once to load the till.'); return }
              setScreen(next)
            }}
            onOpenQueue={() => setQueueOpen(true)}
            onSignOut={async () => {
              if (cartHasItems(cart)) {
                toast.error('Finish or clear the cart before logging out')
                return
              }
              if (handover) {
                toast.error('A handover is in progress. Finish or cancel it before logging out.')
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
            online={s.online}
            staffId={s.me?.id ?? ''}
            onBack={home}
            onDone={() => setCart(EMPTY_CART)}
            onSale={(args) => s.recordSale({
              clientId: args.clientId,
              shiftId: shift.id,
              payment: args.payment,
              lines: args.lines,
              giftSets: args.giftSets,
              discountId: args.discountId,
              voucherCode: args.voucherCode,
              cashReceived: args.cashReceived,
              total: args.total,
            })}
          />
        )

      case 'refill':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return <Refill belowPar={catalog.below_par} online={s.online} onBack={home} onSubmit={s.submitRefill} />

      case 'writeoff':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return <Writeoff zones={catalog.zones} online={s.online} onBack={home} onSubmit={s.submitWriteoff} />

      case 'exchange':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return <Exchange zones={catalog.zones} returnable={catalog.returnable ?? []} online={s.online} onBack={home} onSubmit={s.submitExchange} />

      case 'restock':
        if (!catalog || !shift || !s.me) return <NeedsShift onBack={home} />
        return (
          <Restock
            zones={catalog.zones}
            shiftId={shift.id}
            staffId={s.me.id}
            staffName={s.me.name}
            test={Boolean(s.state?.test_mode)}
            online={s.online}
            onBack={home}
          />
        )

      case 'end':
        if (!catalog || !shift) return <NeedsShift onBack={home} />
        return (
          <EndShift
            zones={catalog.zones}
            qrToday={s.state?.today.qr ?? 0}
            online={s.online}
            onBack={home}
            onSubmit={s.submitEnd}
            onResult={(res) => { setResult(res); setScreen('result') }}
            onQueued={() => { toast.success('End of day saved on this phone. It sends when online.'); home() }}
          />
        )

      case 'opening':
        return renderOpening()

      case 'start':
        if (!s.state) return <NeedsShift onBack={home} message="Connect once to load the shift." />
        // Not live yet (real PTs): the opening count comes first; a shift cannot open before it.
        if (s.state.opening?.needed && !s.state.open_shift) return renderOpening()
        return (
          <StartShift
            state={s.state}
            online={s.online}
            onBack={home}
            onHandover={() => setScreen('handover')}
            onStart={s.startShift}
          />
        )

      case 'handover':
        if (!catalog || !shift || !s.state) return <NeedsShift onBack={home} />
        return (
          <Handover
            state={s.state}
            shift={shift}
            zones={catalog.zones}
            online={s.online}
            started={handover}
            onStarted={setHandover}
            onBack={home}
            onSync={s.syncFull}
            onOpenQueue={() => setQueueOpen(true)}
            onDone={async (res, logoutStaffId) => {
              setHandover(null)
              await s.syncFull()
              if (res) {
                // The result shows first; a PT who chose to log out is signed out after it.
                setLogoutAfterResult(logoutStaffId)
                setResult(res)
                setScreen('result')
                return
              }
              if (logoutStaffId) {
                const err = await s.logoutPt(logoutStaffId)
                if (err) toast.error(`Could not log out: ${err} Log out from Home when online.`)
              }
              home()
            }}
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
        return (
          <Result
            response={result}
            onDone={() => {
              setResult(null)
              home()
              const out = logoutAfterResult
              setLogoutAfterResult(null)
              if (out) {
                void s.logoutPt(out).then((err) => {
                  if (err) toast.error(`Could not log out: ${err} Log out from Home when online.`)
                })
              }
            }}
          />
        )
    }
  }

  // Test mode: one banner over every signed-in screen (the device's PTs are all test PTs).
  const testMode = Boolean(s.me && s.state?.test_mode)
  const handoverBanner = handover && s.me && screen !== 'handover' && screen !== 'result'

  return (
    <GuideProvider screenTopic={guideTopic} testBanner={testMode} autoKey={walkKey}>
    <PhotoContext.Provider value={s.photos}>
      <TestModeContext.Provider value={testMode}>
        {testMode && <TestBanner />}
        <div className={testMode ? 'pt-12' : undefined}>
          {pending ? (
            <HandoverIn
              pending={pending}
              staffList={s.staffList}
              onSignIn={s.signIn}
              onDone={async () => {
                setPending(null)
                await s.syncFull()
                setScreen('home')
              }}
              onCancel={() => setPending(null)}
              onSync={s.syncFull}
            />
          ) : !s.me && codeEntry ? (
            <HandoverCodeEntry
              onBack={() => setCodeEntry(false)}
              onContinue={(code) => { setPending({ shortCode: code }); setCodeEntry(false) }}
            />
          ) : s.me ? (
            <>
              {handoverBanner && (
                <div className="px-3 pt-3">
                  <Banner tone="warn">
                    A handover is in progress. Sales are paused until it is finished or cancelled.{' '}
                    <button onClick={() => setScreen('handover')} className="font-semibold underline">Show the code</button>
                  </Banner>
                </div>
              )}
              {renderScreen()}
            </>
          ) : (
            <Login
              staff={s.staffList}
              online={s.online}
              waiting={s.waiting}
              attention={s.attention}
              needSignIn={s.needSignIn}
              onSignIn={async (staffId, pin) => {
                const err = await s.signIn(staffId, pin)
                if (!err) {
                  setScreen('home')
                  setWalkKey((k) => k + 1)
                }
                return err
              }}
              onOpenQueue={() => setQueueOpen(true)}
              onTakeOver={() => setCodeEntry(true)}
            />
          )}
        </div>
        {queueOpen && (
          <QueueSheet
            queue={s.queue}
            parked={s.parked}
            online={s.online}
            needSignIn={s.needSignIn}
            onRetry={(id) => { void s.retryItem(id) }}
            onSyncNow={() => { void s.syncNow() }}
            onClose={() => setQueueOpen(false)}
          />
        )}
      </TestModeContext.Provider>
    </PhotoContext.Provider>
    </GuideProvider>
  )
}

function NeedsShift({ onBack, message }: { onBack: () => void; message?: string }) {
  return (
    <Centered>
      <p className="text-lg font-semibold text-gray-900">{message ?? 'Start a shift first'}</p>
      <p className="text-sm text-gray-500 mt-1">
        {message ? 'End the open shift from Home.' : 'Sales, refills, voids, write-offs, exchanges and restock counts need an open shift.'}
      </p>
      <button onClick={onBack} className="mt-6 h-12 px-6 rounded-xl bg-gray-900 text-white font-semibold">Back to home</button>
    </Centered>
  )
}
