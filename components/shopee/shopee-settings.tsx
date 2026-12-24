'use client'

// /admin/shopee/settings — connect the Shopee shop (read-only use), see the connection, test it,
// disconnect it. Tokens never reach this page.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Loader2, PlugZap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import { Modal } from '@/components/shared/mobile'
import { TestBanner, api, btnDark, btnLight, btnRed } from './shared'

interface Status {
  env: 'test' | 'live'; host: string; missingEnv: string[]; redirectUrl: string; connected: boolean
  state: 'not_connected' | 'connected' | 'disconnected' | 'wrong_env'
  shopId: number | null; shopName: string | null; connectedEnv: 'test' | 'live' | null; connectedAt: string | null; refreshExpiresAt: string | null
}

const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Shopee shop connected.' },
  'connected-no-name': { ok: true, text: 'Shopee shop connected, but Shopee did not give the shop name yet. Press Test connection.' },
  cancelled: { ok: false, text: 'Shopee did not send the shop back (the sign-in was cancelled).' },
  'bad-state': { ok: false, text: 'The connect link expired or was opened in another browser.' },
  failed: { ok: false, text: 'Shopee did not finish the connect.' },
  busy: { ok: false, text: 'Shopee is busy, try again in a minute.' },
  'not-admin': { ok: false, text: 'Only admin / ops manager can connect Shopee.' },
  'missing-env': { ok: false, text: 'Shopee env vars are missing in Vercel (named below).' },
}

export function ShopeeSettings() {
  const [s, setS] = useState<Status | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [tested, setTested] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)

  const load = useCallback(async () => {
    const r = await api<Status>('/api/admin/shopee/settings')
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    setError(null); setS(r.data)
  }, [])
  useEffect(() => {
    setResult(new URLSearchParams(window.location.search).get('shopee'))
    void load()
  }, [load])

  if (error) return <div className="p-3 sm:p-4 lg:p-6"><div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={() => load()}>Try again</button></div></div>
  if (!s) return <div className="p-6 flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
  const res = result ? RESULT[result] ?? RESULT.failed : null
  const host = (() => { try { return new URL(s.redirectUrl).host } catch { return s.redirectUrl } })()

  const test = async () => {
    setBusy('test')
    const r = await api<{ shopName?: string }>('/api/admin/shopee/settings', { method: 'POST', body: JSON.stringify({ action: 'test' }) })
    setBusy(null)
    if (!r.ok) { setTested(null); toast.error(r.data.error ?? 'Test failed'); await load(); return }
    setTested(r.data.shopName ?? '(no name)')
    toast.success(`Shopee answered: ${r.data.shopName ?? 'shop'}`)
    await load()
  }
  const disconnect = async () => {
    setBusy('disconnect')
    const r = await api('/api/admin/shopee/settings', { method: 'POST', body: JSON.stringify({ action: 'disconnect' }) })
    setBusy(null); setConfirm(false); setTested(null)
    if (!r.ok) toast.error(r.data.error ?? 'Not disconnected'); else toast.success('Shopee disconnected')
    await load()
  }

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/shopee" className={btnLight} data-testid="shopee-back"><ArrowLeft className="h-4 w-4" /> Shopee orders</Link>
        <h1 className="text-lg font-bold">Shopee settings</h1>
      </div>
      <TestBanner env={s.env} />

      {res && (
        <div data-testid="shopee-result" className={cn('flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm', res.ok ? 'border-green-200 bg-green-50 text-green-900' : 'border-red-200 bg-red-50 text-red-800')}>
          <span className="flex-1 min-w-0">{res.text}</span>
          {!res.ok && result !== 'not-admin' && result !== 'missing-env' && <a data-testid="shopee-try-again" href="/api/shopee/connect" className={btnDark}>Try again</a>}
          <button data-testid="shopee-dismiss" className={btnLight} onClick={() => { setResult(null); history.replaceState(null, '', '/admin/shopee/settings') }}>Dismiss</button>
        </div>
      )}

      <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="shopee-connection">
        <h2 className="font-semibold">Shopee shop</h2>
        <p className="text-xs text-gray-600 break-all" data-testid="shopee-host">{s.env === 'test' ? 'Test (Sandbox)' : 'Live'} · Shopee host: <code>{s.host}</code></p>
        {s.missingEnv.length > 0 ? (
          <p className="text-sm text-red-700" data-testid="shopee-missing-env">Not set in Vercel: <b>{s.missingEnv.join(', ')}</b>. Add it, redeploy, then Connect.</p>
        ) : s.state === 'connected' ? (
          <p className="text-sm text-green-800" data-testid="shopee-connected">
            Connected to <b>{s.shopName ?? 'shop'}</b> ({s.shopId}) · {s.env === 'test' ? 'Test' : 'Live'} · since {s.connectedAt ? fmtDayTime(s.connectedAt) : '—'} · token renews automatically
          </p>
        ) : s.state === 'disconnected' ? (
          <p className="text-sm text-red-700" data-testid="shopee-disconnected">Disconnected — reconnect. Shopee orders can&apos;t be read until then.</p>
        ) : s.state === 'wrong_env' ? (
          <p className="text-sm text-red-700" data-testid="shopee-wrong-env">The saved shop is a {s.connectedEnv} shop but SHOPEE_ENV is {s.env}. Reconnect the shop.</p>
        ) : <p className="text-sm text-gray-700" data-testid="shopee-not-connected">Not connected. Press Connect and sign in as the Xocks Shopee shop.</p>}
        <p className="text-xs text-gray-500 break-all" data-testid="shopee-redirect">Redirect URL: <code>{s.redirectUrl}</code> — the Shopee app&apos;s redirect domain must be <code>{host}</code>.</p>
        <p className="text-xs text-gray-500">Read-only: XCMS only reads the shop, its orders and tracking. It never ships, cancels, refunds, chats or changes stock or prices.</p>
        <div className="flex flex-wrap gap-2">
          <a data-testid="shopee-connect" href="/api/shopee/connect" className={cn(btnDark, s.missingEnv.length && 'pointer-events-none opacity-50')} aria-disabled={s.missingEnv.length > 0}>
            <PlugZap className="h-4 w-4" /> {s.state === 'not_connected' ? 'Connect Shopee shop' : 'Reconnect'}
          </a>
          {s.state !== 'not_connected' && s.missingEnv.length === 0 && <button data-testid="shopee-test" className={btnLight} disabled={!!busy} onClick={test}>{busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" />}Test connection</button>}
          {s.state !== 'not_connected' && <button data-testid="shopee-disconnect" className={btnRed} disabled={!!busy} onClick={() => setConfirm(true)}>Disconnect</button>}
        </div>
        {tested && <p className="text-sm text-gray-800" data-testid="shopee-test-result">Shopee answered: <b>{tested}</b></p>}
      </section>

      {confirm && (
        <Modal label="Disconnect Shopee" className="max-w-md p-4 space-y-3" onBackdrop={() => setConfirm(false)}>
          <div className="space-y-3">
            <h2 className="font-semibold">Disconnect Shopee?</h2>
            <p className="text-sm text-gray-700">XCMS forgets the shop&apos;s sign-in. Shopee orders can&apos;t be looked up until someone connects again.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button data-testid="shopee-disconnect-cancel" className={btnLight} onClick={() => setConfirm(false)}>Cancel</button>
              <button data-testid="shopee-disconnect-confirm" className={btnRed} disabled={busy === 'disconnect'} onClick={disconnect}>{busy === 'disconnect' && <Loader2 className="h-4 w-4 animate-spin" />}Disconnect</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
