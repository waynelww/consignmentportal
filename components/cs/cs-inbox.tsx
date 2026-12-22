'use client'

// /admin/cs — the customer service inbox (admin + ops). Phone-first list of conversations by tab.
// "Check now" reads Gmail straight away (it only reads mail, drafts and labels).
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { BookOpen, Loader2, RefreshCw, Search, Settings } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import { CS_TABS, type CsTab } from '@/lib/cs/types'
import { ago, api, Badge, Banners, btnDark, btnLight, input, LANG, topicLabel, type Banner } from './shared'

interface Row {
  id: string; customer: string; email: string | null; subject: string | null; order: string | null; topic: string | null
  language: string; status: string; needsReason: string | null; notCsReason: string | null; since: string; badges: string[]; overdue: string | null
}
interface Data { rows: Row[]; counts: Record<CsTab, number>; banner: Banner }

export function CsInbox() {
  const [tab, setTab] = useState<CsTab>('ready')
  const [q, setQ] = useState('')
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)

  const load = useCallback(async (t: CsTab, query: string) => {
    setLoading(true)
    const r = await api<Data>(`/api/cs/conversations?tab=${t}&q=${encodeURIComponent(query)}`)
    setLoading(false)
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    setError(null); setData(r.data)
  }, [])

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab') as CsTab | null
    const start = t && t in CS_TABS ? t : 'ready'
    setTab(start)
    void load(start, '')
  }, [load])

  const pick = (t: CsTab) => { setTab(t); history.replaceState(null, '', `/admin/cs?tab=${t}`); void load(t, q) }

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
      </div>

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void load(tab, q) }}>
        <input data-testid="cs-search" className={input} placeholder="Search subject, email, name or order" value={q} onChange={(e) => setQ(e.target.value)} />
        <button data-testid="cs-search-go" className={btnLight} type="submit" aria-label="Search"><Search className="h-4 w-4" /></button>
      </form>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={() => load(tab, q)}>Try again</button></div>}
      {loading && !data ? <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div> : null}

      {data && !data.rows.length && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-gray-500" data-testid="cs-empty">Nothing here.</p>}
      <ul className="space-y-2" data-testid="cs-list">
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
      </ul>
    </div>
  )
}
