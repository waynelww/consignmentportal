'use client'

// /admin/cs/settings — connect Gmail (info@xocks.co), Testing|Auto, Pause all sending, escalation
// emails, first-reply hours, and the per-topic Auto toggles (on only when "Ready for auto", else
// a confirm). Every change is logged in cs_events.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Loader2, PlugZap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import { Modal } from '@/components/shared/mobile'
import { api, btnDark, btnLight, btnRed, input, topicLabel } from './shared'

interface TopicRow {
  key: string; title: string; auto_send: boolean; needs_person: boolean
  stats: { drafts: number; unchangedPct: number; editedPct: number; rejectedPct: number; blockedPct: number; blocked7d: number; autoSent: number; readyForAuto: boolean; whyNot: string | null } | null
}
interface Data {
  gmail: { connected: boolean; account: string | null; connectedAt: string | null; status: string; lastPollAt: string | null; lastPoll: { at: string; ok: boolean; text: string; fetched: number; left: number } | null; backfillLeft: number | null; missingEnv: string[]; redirectUri: string }
  settings: { enabled: boolean; sendMode: 'gmail_draft' | 'send'; paused: boolean; escalationEmails: string; model: string; firstReplyHours: number; bankSet: boolean }
  anthropicKey: boolean
  today: { imported: number; skipped: number; sender: number; already_replied: number; not_cs: number; closedThanks?: number }
  topics: TopicRow[]
}

const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Gmail connected.' },
  cancelled: { ok: false, text: 'Google sign-in was cancelled. Press Connect Gmail to try again.' },
  'bad-state': { ok: false, text: 'The sign-in link expired. Press Connect Gmail to try again.' },
  'wrong-account': { ok: false, text: 'Connected the wrong account — sign in as info@xocks.co.' },
  'gmail-box-not-ticked': { ok: false, text: 'The Gmail permission box was not ticked. Press Connect Gmail and tick “Read, compose and send…”.' },
  failed: { ok: false, text: 'Google did not finish the sign-in. Press Connect Gmail to try again.' },
  'not-admin': { ok: false, text: 'Only admin / ops manager can connect Gmail.' },
  'missing-env': { ok: false, text: 'Gmail env vars are missing in Vercel (named below).' },
}

export function CsSettingsPage() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [emails, setEmails] = useState('')
  const [hours, setHours] = useState('4')
  const [model, setModel] = useState('')
  const [result, setResult] = useState<string | null>(null)
  const [subjects, setSubjects] = useState<string[] | null>(null)
  const [confirm, setConfirm] = useState<null | { kind: 'override'; key: string; why: string } | { kind: 'auto' } | { kind: 'disconnect' }>(null)

  // fill = put the saved values into the text boxes (first load only): a later reload must not wipe
  // what someone is typing in another box.
  const load = useCallback(async (fill = false) => {
    const r = await api<Data>('/api/cs/settings')
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    setError(null); setData(r.data)
    if (fill) { setEmails(r.data.settings.escalationEmails); setHours(String(r.data.settings.firstReplyHours)); setModel(r.data.settings.model) }
  }, [])
  useEffect(() => {
    setResult(new URLSearchParams(window.location.search).get('gmail'))
    void load(true)
  }, [load])

  const post = async (tag: string, body: Record<string, unknown>) => {
    setBusy(tag)
    const r = await api<{ ok?: boolean; subjects?: string[]; needsOverride?: boolean }>('/api/cs/settings', { method: 'POST', body: JSON.stringify(body) })
    setBusy(null)
    return r
  }
  const save = async (key: string, value: string, label: string) => {
    const r = await post(key, { action: 'save', key, value })
    if (!r.ok) toast.error(r.data.error ?? 'Not saved'); else toast.success(`${label} saved`)
    await load()
  }
  const auto = async (key: string, on: boolean, override = false) => {
    const r = await post(`auto-${key}`, { action: 'auto', key, on, override })
    if (r.status === 409 && r.data.needsOverride) { setConfirm({ kind: 'override', key, why: r.data.error ?? '' }); return }
    if (!r.ok) toast.error(r.data.error ?? 'Not saved'); else toast.success(`${topicLabel(key)}: Auto ${on ? 'on' : 'off'}`)
    setConfirm(null); await load()
  }

  if (error) return <div className="p-3 sm:p-4 lg:p-6"><div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={() => load(true)}>Try again</button></div></div>
  if (!data) return <div className="p-6 flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
  const g = data.gmail
  const s = data.settings
  const res = result ? RESULT[result] : null

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/cs" className={btnLight} data-testid="cs-back"><ArrowLeft className="h-4 w-4" /> Inbox</Link>
        <h1 className="text-lg font-bold">Customer service settings</h1>
      </div>

      {res && (
        <div data-testid="cs-gmail-result" className={cn('flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm', res.ok ? 'border-green-200 bg-green-50 text-green-900' : 'border-red-200 bg-red-50 text-red-800')}>
          <span className="flex-1 min-w-0">{res.text}</span>
          {!res.ok && result !== 'not-admin' && result !== 'missing-env' && <a data-testid="cs-gmail-retry" href="/api/cs/gmail/connect" className={btnDark}>Connect Gmail again</a>}
          <button className={btnLight} onClick={() => { setResult(null); history.replaceState(null, '', '/admin/cs/settings') }}>Dismiss</button>
        </div>
      )}

      {/* Gmail */}
      <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="cs-gmail">
        <h2 className="font-semibold">Gmail ({'info@xocks.co'})</h2>
        {g.missingEnv.length > 0 ? (
          <p className="text-sm text-red-700" data-testid="cs-missing-env">Not set in Vercel: <b>{g.missingEnv.join(', ')}</b>. Add them (Google Cloud → OAuth client), redeploy, then Connect.</p>
        ) : g.connected ? (
          <p className="text-sm text-green-800" data-testid="cs-connected">Connected as {g.account} since {g.connectedAt ? fmtDayTime(g.connectedAt) : '—'}</p>
        ) : g.status === 'disconnected' ? (
          <p className="text-sm text-red-700" data-testid="cs-disconnected">Disconnected — reconnect. The inbox is not read until then.</p>
        ) : <p className="text-sm text-gray-700">Not connected. Sign in as info@xocks.co and tick the Gmail box.</p>}
        {g.backfillLeft != null && <p className="text-sm text-blue-800" data-testid="cs-catching-up">Catching up on the last 7 days — {g.backfillLeft} email{g.backfillLeft === 1 ? '' : 's'} left</p>}
        {g.lastPoll ? (
          <p className={cn('text-xs', g.lastPoll.ok ? 'text-gray-600' : 'text-red-700')} data-testid="cs-last-poll">Last check {fmtDayTime(g.lastPoll.at)}: {g.lastPoll.text}</p>
        ) : g.lastPollAt && <p className="text-xs text-gray-500">Inbox last read {fmtDayTime(g.lastPollAt)}</p>}
        {data.today && <p className="text-sm text-gray-800" data-testid="cs-today-counts">Today: Imported {data.today.imported} · Skipped {data.today.skipped} (sender {data.today.sender} / already replied {data.today.already_replied} / not CS {data.today.not_cs}) · Closed (thanks only) {data.today.closedThanks ?? 0}</p>}
        <p className="text-xs text-gray-500 break-all">Redirect URI (add it to the Google OAuth client): <code>{g.redirectUri}</code></p>
        <div className="flex flex-wrap gap-2">
          <a data-testid="cs-connect" href="/api/cs/gmail/connect" className={cn(btnDark, g.missingEnv.length && 'pointer-events-none opacity-50')} aria-disabled={g.missingEnv.length > 0}>
            <PlugZap className="h-4 w-4" /> {g.connected ? 'Reconnect' : 'Connect Gmail'}
          </a>
          {g.connected && <button data-testid="cs-test" className={btnLight} disabled={!!busy} onClick={async () => {
            const r = await post('test', { action: 'test' })
            if (!r.ok) { toast.error(r.data.error ?? 'Test failed'); setSubjects(null) } else { setSubjects(r.data.subjects ?? []); toast.success('Gmail read OK (nothing written)') }
          }}>{busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" />}Test</button>}
          {g.connected && <button data-testid="cs-disconnect" className={btnRed} disabled={!!busy} onClick={() => setConfirm({ kind: 'disconnect' })}>Disconnect</button>}
        </div>
        {subjects && (
          <div className="rounded-lg bg-gray-50 p-2 text-sm" data-testid="cs-test-result">
            <p className="text-xs text-gray-500">3 newest inbox subjects (read only):</p>
            <ul className="list-disc pl-5">{subjects.map((x, i) => <li key={i} className="break-words">{x}</li>)}</ul>
          </div>
        )}
        {!data.anthropicKey && <p className="text-sm text-red-700">ANTHROPIC_API_KEY is not set: the AI can't draft (every email goes to Needs person).</p>}
      </section>

      {/* Sending */}
      <section className="rounded-xl border bg-white p-3 space-y-3" data-testid="cs-sending">
        <h2 className="font-semibold">Sending</h2>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Send mode">
          <button data-testid="cs-mode-testing" role="radio" aria-checked={s.sendMode === 'gmail_draft'} className={s.sendMode === 'gmail_draft' ? btnDark : btnLight} disabled={!!busy}
            onClick={() => s.sendMode !== 'gmail_draft' && save('cs_send_mode', 'gmail_draft', 'Testing mode')}>Testing (Gmail drafts)</button>
          <button data-testid="cs-mode-auto" role="radio" aria-checked={s.sendMode === 'send'} className={s.sendMode === 'send' ? btnDark : btnLight} disabled={!!busy}
            onClick={() => s.sendMode !== 'send' && setConfirm({ kind: 'auto' })}>Auto</button>
        </div>
        <p className="text-xs text-gray-600">Testing: every reply is a Gmail draft a person sends. Auto: only topics switched to Auto below are sent by XCMS; the rest stay drafts.</p>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input data-testid="cs-pause" type="checkbox" className="h-5 w-5" checked={s.paused} disabled={!!busy} onChange={(e) => save('cs_paused', String(e.target.checked), e.target.checked ? 'Paused' : 'Un-paused')} />
          <span><b>Pause all sending</b> — everything goes to Gmail drafts, even Auto topics.</span>
        </label>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input data-testid="cs-enabled" type="checkbox" className="h-5 w-5" checked={s.enabled} disabled={!!busy} onChange={(e) => save('cs_enabled', String(e.target.checked), 'Customer service on/off')} />
          <span>Read the inbox (cs_enabled)</span>
        </label>
        {!s.bankSet && <p className="text-sm text-red-700">Company bank details are not set (Settings → Company Info): replies can't quote them.</p>}
      </section>

      {/* Escalation */}
      <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="cs-escalation">
        <h2 className="font-semibold">Escalation</h2>
        <label className="block text-sm">Escalation emails (comma separated)
          <input data-testid="cs-emails" className={cn(input, 'mt-1')} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="wayne@xocks.co, ops@xocks.co" />
        </label>
        {!s.escalationEmails && <p className="text-sm font-semibold text-red-700" data-testid="cs-no-emails">No escalation emails set</p>}
        <button data-testid="cs-emails-save" className={btnLight} disabled={!!busy || emails === s.escalationEmails} onClick={() => save('cs_escalation_emails', emails, 'Escalation emails')}>Save emails</button>
        <div className="flex flex-wrap items-end gap-2 pt-2">
          <label className="block text-sm">First reply within (working hours)
            <input data-testid="cs-hours" type="number" min={1} max={72} className={cn(input, 'mt-1 w-28')} value={hours} onChange={(e) => setHours(e.target.value)} />
          </label>
          <button data-testid="cs-hours-save" className={btnLight} disabled={!!busy || hours === String(s.firstReplyHours)} onClick={() => save('cs_first_reply_hours', hours, 'First reply hours')}>Save</button>
        </div>
        <div className="flex flex-wrap items-end gap-2 pt-2">
          <label className="block text-sm">AI model
            <input data-testid="cs-model" className={cn(input, 'mt-1 w-64 max-w-full')} value={model} onChange={(e) => setModel(e.target.value)} />
          </label>
          <button data-testid="cs-model-save" className={btnLight} disabled={!!busy || model === s.model} onClick={() => save('cs_ai_model', model, 'AI model')}>Save</button>
        </div>
      </section>

      {/* Topics */}
      <section className="rounded-xl border bg-white p-3 space-y-2" data-testid="cs-topics">
        <h2 className="font-semibold">Topics: Auto send</h2>
        <p className="text-xs text-gray-600">Ready for auto = at least 20 drafts in 14 days, 95% approved unchanged, 0 blocked in the last 7 days. Topics that always need a person send only a holding reply.</p>
        <ul className="divide-y">
          {data.topics.map((t) => (
            <li key={t.key} className="py-2 flex flex-wrap items-center gap-2" data-testid={`cs-topic-${t.key}`}>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-sm">{t.title} {t.needs_person && <span className="text-xs font-normal text-gray-500">(needs a person)</span>}</p>
                <p className="text-xs text-gray-600">
                  {t.stats ? `${t.stats.drafts} drafts · ${t.stats.unchangedPct}% unchanged · ${t.stats.editedPct}% edited · ${t.stats.rejectedPct}% rejected · ${t.stats.blockedPct}% blocked${t.stats.autoSent ? ` · ${t.stats.autoSent} auto-sent` : ''}` : 'No drafts yet'}
                  {' · '}{t.stats?.readyForAuto ? <b className="text-green-700">Ready for auto</b> : <span>Not ready{t.stats?.whyNot ? `: ${t.stats.whyNot}` : ''}</span>}
                </p>
              </div>
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" data-testid={`cs-auto-${t.key}`} className="h-5 w-5" checked={t.auto_send} disabled={!!busy} onChange={(e) => auto(t.key, e.target.checked)} /> Auto
              </label>
            </li>
          ))}
        </ul>
      </section>

      {confirm && (
        <Modal label="Confirm" className="max-w-md p-4 space-y-3" onBackdrop={() => setConfirm(null)}>
          {confirm.kind === 'override' && (<><h3 className="font-semibold">Switch {topicLabel(confirm.key)} to Auto anyway?</h3><p className="text-sm text-gray-700">{confirm.why}</p></>)}
          {confirm.kind === 'auto' && (<><h3 className="font-semibold">Turn on Auto mode?</h3><p className="text-sm text-gray-700">XCMS will SEND replies to customers for topics switched to Auto (now: {data.topics.filter((t) => t.auto_send).length}). Other topics stay Gmail drafts.</p></>)}
          {confirm.kind === 'disconnect' && (<><h3 className="font-semibold">Disconnect Gmail?</h3><p className="text-sm text-gray-700">The inbox stops being read until someone connects again.</p></>)}
          <div className="flex flex-wrap gap-2 justify-end">
            <button data-testid="cs-confirm-cancel" className={btnLight} onClick={() => setConfirm(null)}>Cancel</button>
            <button data-testid="cs-confirm-ok" className={confirm.kind === 'disconnect' ? btnRed : btnDark} disabled={!!busy} onClick={async () => {
              if (confirm.kind === 'override') await auto(confirm.key, true, true)
              else if (confirm.kind === 'auto') { setConfirm(null); await save('cs_send_mode', 'send', 'Auto mode') }
              else { setConfirm(null); const r = await post('disconnect', { action: 'disconnect' }); if (!r.ok) toast.error(r.data.error ?? 'Failed'); else toast.success('Disconnected'); setSubjects(null); await load() }
            }}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Confirm</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
