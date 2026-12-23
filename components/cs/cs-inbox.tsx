'use client'

// /admin/cs — the customer service inbox (admin + ops). Phone-first list of conversations by tab.
// "Check now" reads Gmail straight away (it only reads mail, drafts and labels).
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { BookOpen, Download, Loader2, RefreshCw, Search, Settings } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import { CS_TABS, type CsTab } from '@/lib/cs/types'
import { ago, api, Badge, Banners, btnDark, btnLight, input, LANG, topicLabel, type Banner } from './shared'

interface Row {
  id: string; customer: string; email: string | null; subject: string | null; order: string | null; topic: string | null
  language: string; status: string; needsReason: string | null; notCsReason: string | null; since: string; badges: string[]; overdue: string | null
}
interface Data { rows: Row[]; counts: Record<CsTab, number> & { skipped?: number }; banner: Banner }
interface SkippedRow {
  id: string; from_email: string | null; from_name: string | null; subject: string | null; received_at: string | null
  reason: 'sender' | 'already_replied' | 'not_cs'; ai_note: string | null; created_at: string
}
/** The inbox tabs plus "Skipped": emails the gate did not import (Import anyway moves one in). */
type View = CsTab | 'skipped'
const REASON: Record<SkippedRow['reason'], string> = { sender: 'Sender', already_replied: 'Already replied', not_cs: 'Not CS' }

export function CsInbox() {
  const [tab, setTab] = useState<View>('ready')
  const [q, setQ] = useState('')
  const [data, setData] = useState<Data | null>(null)
  const [skipped, setSkipped] = useState<SkippedRow[] | null>(null)
  const [importing, setImporting] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)

  const load = useCallback(async (t: View, query: string) => {
    setLoading(true)
    const [r, sk] = await Promise.all([
      api<Data>(`/api/cs/conversations?tab=${t === 'skipped' ? 'ready' : t}&q=${encodeURIComponent(query)}`),
      t === 'skipped' ? api<{ rows: SkippedRow[] }>('/api/cs/skipped') : Promise.resolve(null),
    ])
    setLoading(false)
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    if (sk && !sk.ok) { setError(sk.data.error ?? 'Could not load'); return }
    setError(null); setData(r.data); setSkipped(sk ? sk.data.rows : null)
  }, [])

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab') as View | null
    const start: View = t && (t in CS_TABS || t === 'skipped') ? t : 'ready'
    setTab(start)
    void load(start, '')
  }, [load])

  const importAnyway = async (row: SkippedRow) => {
    setImporting(row.id)
    const r = await api<{ ok: boolean; conversationId: string }>('/api/cs/skipped/import', { method: 'POST', body: JSON.stringify({ id: row.id }) })
    setImporting(null)
    if (!r.ok) { toast.error(r.data.error ?? 'Import failed'); return }
    toast.success('Imported into the inbox', { action: { label: 'Open', onClick: () => { window.location.href = `/admin/cs/${r.data.conversationId}` } } })
    void load(tab, q)
  }

  const needle = q.trim().toLowerCase()
  const skippedShown = (skipped ?? []).filter((r) => !needle || [r.from_email, r.from_name, r.subject].some((v) => (v ?? '').toLowerCase().includes(needle)))

  const pick = (t: View) => { setTab(t); history.replaceState(null, '', `/admin/cs?tab=${t}`); void load(t, q) }

  const checkNow = async () => {
    setChecking(true)
    const r = await api<{ ok: boolean; stopped?: string; rateLimited?: boolean; fetched: number; newConversations: number; processed: number; aiErrors: number; leftForNextRun: number }>('/api/cs/check-now', { method: 'POST' })
    setChecking(false)
    if (!r.ok || !r.data.ok) toast.error(r.data.error ?? r.data.stopped ?? 'Check failed', { description: 'Fix it in Settings, then Check now again.' })
    else if (r.data.rateLimited) toast.info(`Checked: ${r.data.fetched} email(s) read, ${r.data.processed} drafted`, { description: `Gmail rate limit — continues next run${r.data.leftForNextRun ? ` (${r.data.leftForNextRun} left)` : ''}. Nothing is lost.` })
    else toast.success(`Checked: ${r.data.fetched} email(s) read, ${r.data.processed} drafted${r.data.aiErrors ? `, ${r.data.aiErrors} AI error(s)` : ''}${r.data.leftForNextRun ? ` — ${r.data.leftForNextRun} left for the next run` : ''}`)
    void load(tab, q)
  }

  return (
    <div className="p-3 sm:p-4 lg:p-6 space-y-3 max-w-6xl">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold mr-auto">Customer service</h1>
        <button data-testid="cs-check-now" className={btnDark} onClick={checkNow} disabled={checking}>
          {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Check now
        </button>
        <Link data-testid="cs-link-sops" href="/admin/cs/sops" className={btnLight}><BookOpen className="h-4 w-4" /> SOPs</Link>
        <Link data-testid="cs-link-settings" href="/admin/cs/settings" className={btnLight}><Settings className="h-4 w-4" /> Settings</Link>
      </div>
      <Banners b={data?.banner ?? null} />
      {data?.banner.backfillLeft != null && <p className="text-sm text-blue-800" data-testid="cs-catching-up">Catching up on the last 7 days — {data.banner.backfillLeft} email{data.banner.backfillLeft === 1 ? '' : 's'} left</p>}
      {data?.banner.lastPollAt && <p className="text-xs text-gray-500">Inbox last read {fmtDayTime(data.banner.lastPollAt)} · {data.banner.sendMode === 'send' ? 'Auto mode' : 'Testing: replies go to Gmail drafts'}</p>}

      <div className="flex gap-1 overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0 pb-1" role="tablist">
        {(Object.keys(CS_TABS) as CsTab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} data-testid={`cs-tab-${t}`} onClick={() => pick(t)}
            className={cn('shrink-0 min-h-10 rounded-lg px-3 text-sm font-medium whitespace-nowrap', tab === t ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}>
            {CS_TABS[t].label}{data ? <span className="ml-1 opacity-80">({data.counts[t] ?? 0})</span> : null}
          </button>
        ))}
        <button role="tab" aria-selected={tab === 'skipped'} data-testid="cs-tab-skipped" onClick={() => pick('skipped')}
          className={cn('shrink-0 min-h-10 rounded-lg px-3 text-sm font-medium whitespace-nowrap', tab === 'skipped' ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-500 hover:bg-gray-200')}>
          Skipped{data?.counts.skipped != null ? <span className="ml-1 opacity-80">({data.counts.skipped})</span> : null}
        </button>
      </div>
      {tab === 'skipped' && <p className="text-xs text-gray-500" data-testid="cs-skipped-help">Emails XCMS read but did not import (not customer service, or already answered). Only the sender, subject and reason are kept. Import anyway moves the whole thread into the inbox.</p>}

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (tab !== 'skipped') void load(tab, q) }}>
        <input data-testid="cs-search" className={input} placeholder={tab === 'skipped' ? 'Filter sender or subject' : 'Search subject, email, name or order'} value={q} onChange={(e) => setQ(e.target.value)} />
        <button data-testid="cs-search-go" className={btnLight} type="submit" aria-label="Search"><Search className="h-4 w-4" /></button>
      </form>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={() => load(tab, q)}>Try again</button></div>}
      {loading && !data ? <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div> : null}

      {tab === 'skipped' && skipped && !skippedShown.length && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-gray-500" data-testid="cs-empty">Nothing here.</p>}
      {tab === 'skipped' && skipped && (
        <ul className="space-y-2" data-testid="cs-skipped-list">
          {skippedShown.map((r) => (
            <li key={r.id} data-testid="cs-skipped-row" className="rounded-xl border bg-white p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold truncate max-w-full">{r.from_name || r.from_email || '—'}</span>
                {r.from_name && r.from_email && <span className="text-xs text-gray-500 truncate max-w-full">{r.from_email}</span>}
                <span className="ml-auto text-xs text-gray-500">{fmtDayTime(r.received_at ?? r.created_at)}</span>
              </div>
              <div className="mt-1 text-sm text-gray-700 break-words">{r.subject || '(no subject)'}</div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full bg-gray-100 px-2 py-0.5" data-testid="cs-skipped-reason">{REASON[r.reason] ?? r.reason}</span>
                {r.ai_note && <span className="text-gray-600 break-words">{r.ai_note}</span>}
                <button data-testid="cs-import-anyway" className={cn(btnLight, 'ml-auto')} disabled={importing === r.id} onClick={() => importAnyway(r)}>
                  {importing === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Import anyway
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {tab !== 'skipped' && data && !data.rows.length && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-gray-500" data-testid="cs-empty">Nothing here.</p>}
      {tab !== 'skipped' && <ul className="space-y-2" data-testid="cs-list">
        {data?.rows.map((r) => (
          <li key={r.id}>
            <Link href={`/admin/cs/${r.id}`} data-testid="cs-row" className="block rounded-xl border bg-white p-3 hover:border-gray-400">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold truncate max-w-full">{r.customer}</span>
                {r.order && <span className="text-sm text-gray-600">{r.order}</span>}
                <span className="ml-auto text-xs text-gray-500">{ago(r.since)}</span>
              </div>
              <div className="mt-1 text-sm text-gray-700 truncate">{r.subject || '(no subject)'}</div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="rounded-full bg-gray-100 px-2 py-0.5 capitalize">{topicLabel(r.topic)}</span>
                <span className="rounded-full bg-gray-100 px-2 py-0.5">{LANG[r.language] ?? r.language}</span>
                {r.badges.map((b) => <Badge key={b} name={b} />)}
              </div>
              {(r.needsReason || r.notCsReason || r.overdue) && <p className="mt-1 text-xs text-gray-600 break-words">{r.overdue ?? r.needsReason ?? r.notCsReason}</p>}
            </Link>
          </li>
        ))}
      </ul>}
    </div>
  )
}
