'use client'

// /admin/tiktok/settings — connect the TikTok shop (read-only use), see the connection, test it,
// disconnect it. Tokens and the shop cipher never reach this page.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Loader2, PlugZap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import { Modal } from '@/components/shared/mobile'
import { api, btnDark, btnLight, btnRed } from './shared'

interface Status {
  host: string; missingEnv: string[]; redirectUrl: string; connected: boolean
  state: 'not_connected' | 'connected' | 'disconnected'
  shopId: string | null; shopName: string | null; region: string | null; connectedAt: string | null
}

const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'TikTok shop connected.' },
  cancelled: { ok: false, text: 'TikTok did not send the shop back (the sign-in was cancelled or not allowed).' },
  'bad-state': { ok: false, text: 'The connect link expired or was opened in another browser.' },
  'no-shop': { ok: false, text: 'TikTok lists no shop for that sign-in. Sign in with the MAIN TikTok Shop login, not the 012 sub-account.' },
  scope: { ok: false, text: 'TikTok has not approved the shop permission for our app yet (scope awaiting review). Try again after TikTok approves it.' },
  failed: { ok: false, text: 'TikTok did not finish the connect.' },
  busy: { ok: false, text: 'TikTok is busy, try again in a minute.' },
  'not-admin': { ok: false, text: 'Only admin / ops manager can connect TikTok Shop.' },
  'missing-env': { ok: false, text: 'TikTok env vars are missing in Vercel (named below).' },
}

export function TikTokSettings() {
  const [s, setS] = useState<Status | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [tested, setTested] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)

  const load = useCallback(async () => {
    const r = await api<Status>('/api/admin/tiktok/settings')
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    setError(null); setS(r.data)
  }, [])
  useEffect(() => {
    setResult(new URLSearchParams(window.location.search).get('tiktok'))
    void load()
  }, [load])

  if (error) return <div className="p-3 sm:p-4 lg:p-6"><div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={() => load()}>Try again</button></div></div>
  if (!s) return <div className="p-6 flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
  const res = result ? RESULT[result] ?? RESULT.failed : null
  const ready = s.missingEnv.length === 0

  const test = async () => {
    setBusy('test')
    const r = await api<{ shopName?: string; shopId?: string }>('/api/admin/tiktok/settings', { method: 'POST', body: JSON.stringify({ action: 'test' }) })
    setBusy(null)
    if (!r.ok) { setTested(null); toast.error(r.data.error ?? 'Test failed'); await load(); return }
    setTested(`${r.data.shopName ?? '(no name)'} (${r.data.shopId ?? '—'})`)
    toast.success(`TikTok answered: ${r.data.shopName ?? 'shop'}`)
    await load()
  }
  const disconnect = async () => {
    setBusy('disconnect')
    const r = await api('/api/admin/tiktok/settings', { method: 'POST', body: JSON.stringify({ action: 'disconnect' }) })
    setBusy(null); setConfirm(false); setTested(null)
    if (!r.ok) toast.error(r.data.error ?? 'Not disconnected'); else toast.success('TikTok disconnected')
    await load()
  }

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/tiktok" className={btnLight} data-testid="tiktok-back"><ArrowLeft className="h-4 w-4" /> TikTok orders</Link>
        <h1 className="text-lg font-bold">TikTok settings</h1>
      </div>

      {res && (
        <div data-testid="tiktok-result" className={cn('flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm', res.ok ? 'border-green-200 bg-green-50 text-green-900' : 'border-red-200 bg-red-50 text-red-800')}>
          <span className="flex-1 min-w-0">{res.text}</span>
          {!res.ok && ready && result !== 'not-admin' && result !== 'missing-env' && <a data-testid="tiktok-try-again" href="/api/tiktok/connect" className={btnDark}>Try again</a>}
          <button data-testid="tiktok-dismiss" className={btnLight} onClick={() => { setResult(null); history.replaceState(null, '', '/admin/tiktok/settings') }}>Dismiss</button>
        </div>
      )}

      <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="tiktok-connection">
        <h2 className="font-semibold">TikTok shop</h2>
        <p className="text-xs text-gray-600 break-all" data-testid="tiktok-host">Live shop · TikTok host: <code>{s.host}</code></p>
        {!ready ? (
          <p className="text-sm text-red-700" data-testid="tiktok-missing-env">TikTok Shop is not set up: <b>{s.missingEnv.join(', ')}</b> not set in Vercel. Add it (Production), redeploy, then Connect.</p>
        ) : s.state === 'connected' ? (
          <p className="text-sm text-green-800" data-testid="tiktok-connected">
            Connected to <b>{s.shopName ?? 'shop'}</b> ({s.shopId}) · since {s.connectedAt ? fmtDayTime(s.connectedAt) : '—'} · token renews automatically
          </p>
        ) : s.state === 'disconnected' ? (
          <p className="text-sm text-red-700" data-testid="tiktok-disconnected">Disconnected — reconnect. TikTok orders can&apos;t be read until then.</p>
        ) : <p className="text-sm text-gray-700" data-testid="tiktok-not-connected">Not connected. Press Connect and sign in with the MAIN TikTok Shop login (not the 012 sub-account).</p>}
        <p className="text-xs text-gray-500 break-all" data-testid="tiktok-redirect">Redirect URL: <code>{s.redirectUrl}</code> — must match the redirect URL on the TikTok app.</p>
        <p className="text-xs text-gray-500">Read-only: XCMS only reads the shop, its orders and tracking. It never ships, cancels, refunds, replies to chats or changes stock or prices.</p>
        <div className="flex flex-wrap gap-2">
          {ready && (
            <a data-testid="tiktok-connect" href="/api/tiktok/connect" className={btnDark}>
              <PlugZap className="h-4 w-4" /> {s.state === 'not_connected' ? 'Connect TikTok Shop' : 'Reconnect'}
            </a>
          )}
          {ready && s.state !== 'not_connected' && <button data-testid="tiktok-test" className={btnLight} disabled={!!busy} onClick={test}>{busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" />}Test connection</button>}
          {s.state !== 'not_connected' && <button data-testid="tiktok-disconnect" className={btnRed} disabled={!!busy} onClick={() => setConfirm(true)}>Disconnect</button>}
        </div>
        {tested && <p className="text-sm text-gray-800" data-testid="tiktok-test-result">TikTok answered: <b>{tested}</b></p>}
      </section>

      {confirm && (
        <Modal label="Disconnect TikTok" className="max-w-md p-4 space-y-3" onBackdrop={() => setConfirm(false)}>
          <div className="space-y-3">
            <h2 className="font-semibold">Disconnect TikTok Shop?</h2>
            <p className="text-sm text-gray-700">XCMS deletes the saved TikTok sign-in. TikTok orders can&apos;t be looked up until someone connects again.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button data-testid="tiktok-disconnect-cancel" className={btnLight} onClick={() => setConfirm(false)}>Cancel</button>
              <button data-testid="tiktok-disconnect-confirm" className={btnRed} disabled={busy === 'disconnect'} onClick={disconnect}>{busy === 'disconnect' && <Loader2 className="h-4 w-4 animate-spin" />}Disconnect</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
