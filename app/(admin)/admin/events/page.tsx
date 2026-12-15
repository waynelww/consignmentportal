'use client'

import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { Plus, X, CalendarDays, MapPin, Package2, Settings2, Link2 } from 'lucide-react'
import { cn, formatMYDate } from '@/lib/utils'
import { toast } from 'sonner'
import { TargetSettingsDialog } from '@/components/events/target-settings-dialog'
import { Modal, StickyActionBar } from '@/components/shared/mobile'

interface ShopifyLocation { id: string; name: string }
interface UnlinkedTarget { id: string; name: string; start_date: string | null; tier2_total: number; created_at: string }
interface EventRow {
  id: string
  name: string
  location: string | null
  shopify_location_name: string | null
  start_date: string
  end_date: string | null
  status: 'active' | 'closed'
  sku_count: number
  total_taken: number
  is_test: boolean
}

export default function EventsPage() {
  const [events, setEvents] = useState<EventRow[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<'active' | 'closed' | 'all'>('active')
  const [hideTest, setHideTest] = useState(true)
  const [isTest, setIsTest] = useState(false)

  const [createModal, setCreateModal] = useState(false)
  const [name, setName] = useState('')
  const [location, setLocation] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [notes, setNotes] = useState('')
  const [shopifyLocations, setShopifyLocations] = useState<ShopifyLocation[]>([])
  const [shopifyLocationId, setShopifyLocationId] = useState('')
  const [loadingLocations, setLoadingLocations] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [unlinked, setUnlinked] = useState<UnlinkedTarget[]>([])
  const [linking, setLinking] = useState<UnlinkedTarget | null>(null)
  const [linkEventId, setLinkEventId] = useState('')

  const fetchEvents = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/events')
    const body = await res.json().catch(() => ({}))
    if (res.ok) setEvents(body.events ?? [])
    setLoading(false)
    const u = await fetch('/api/event-targets?unlinked=1').then((r) => r.json()).catch(() => ({}))
    setUnlinked(u.events ?? [])
  }, [])

  async function linkTarget() {
    if (!linking || !linkEventId) return
    const res = await fetch(`/api/event-targets/${linking.id}/link`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event_id: linkEventId }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(body.error ?? 'Could not link'); return }
    toast.success('Target linked to the event')
    setLinking(null); setLinkEventId('')
    fetchEvents()
  }

  useEffect(() => { fetchEvents() }, [fetchEvents])

  function openCreate() {
    setIsTest(false)
    setCreateModal(true)
    setName(''); setLocation(''); setStartDate(''); setEndDate(''); setNotes(''); setShopifyLocationId('')
    setLoadingLocations(true)
    fetch('/api/shopify/locations')
      .then((r) => r.json())
      .then((body) => setShopifyLocations(body.locations ?? []))
      .catch(() => toast.error('Could not load Shopify locations — you can still create the event without one'))
      .finally(() => setLoadingLocations(false))
  }

  async function createEvent() {
    if (!name.trim() || !startDate) { toast.error('Name and start date are required'); return }
    setSubmitting(true)
    try {
      // A test event never gets a Shopify location (it never talks to Shopify).
      const chosenLocation = isTest ? undefined : shopifyLocations.find((l) => l.id === shopifyLocationId)
      const res = await fetch('/api/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          location: location.trim() || null,
          shopify_location_id: chosenLocation?.id ?? null,
          shopify_location_name: chosenLocation?.name ?? null,
          start_date: startDate,
          end_date: endDate || null,
          notes: notes.trim() || null,
          is_test: isTest,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Failed to create event'); return }
      toast.success('Event created')
      setCreateModal(false)
      fetchEvents()
    } finally {
      setSubmitting(false)
    }
  }

  const filtered = events
    .filter((e) => tab === 'all' ? true : e.status === tab)
    .filter((e) => !(hideTest && e.is_test))

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-sm text-gray-500">Track stock checked out to pop-ups, roadshows, and one-off events — separate from the consignment store network.</p>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a href="/admin/events/history"
            className="flex items-center gap-2 px-3 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50 transition-colors">
            Event history
          </a>
          <button onClick={() => setSettingsOpen(true)}
            className="flex items-center gap-2 px-3 py-2 border border-gray-200 rounded-lg text-sm hover:bg-gray-50 transition-colors">
            <Settings2 size={16} /> Target settings
          </button>
          <button onClick={openCreate}
            className="flex items-center gap-2 px-4 py-2 bg-[#0A0A0A] text-white rounded-lg text-sm hover:bg-gray-800 transition-colors">
            <Plus size={16} /> New Event
          </button>
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-gray-600">
        <input type="checkbox" checked={hideTest} onChange={(e) => setHideTest(e.target.checked)} />
        Hide test events
      </label>
      <div className="flex gap-2">
        {(['active', 'closed', 'all'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors capitalize',
              tab === t ? 'bg-[#0A0A0A] text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            )}>
            {t}
          </button>
        ))}
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-14 bg-gray-100 animate-pulse rounded-lg" />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-gray-400">
            <CalendarDays size={32} className="mx-auto mb-2 text-gray-300" />
            <p className="text-sm">No {tab !== 'all' ? tab : ''} events</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-50">
            {filtered.map((e) => (
              <Link key={e.id} href={`/admin/events/${e.id}`} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between px-4 sm:px-5 py-4 hover:bg-gray-50/50 transition-colors">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-gray-900">{e.name}</p>
                    <span className={cn(
                      'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                      e.status === 'active' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-500'
                    )}>
                      {e.status}
                    </span>
                    {e.is_test && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-red-600 text-white">TEST</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-xs text-gray-400">
                    <span>{formatMYDate(e.start_date)}{e.end_date ? ` – ${formatMYDate(e.end_date)}` : ''}</span>
                    {e.location && (
                      <span className="flex items-center gap-1"><MapPin size={11} /> {e.location}</span>
                    )}
                    {e.shopify_location_name && (
                      <span className="text-green-600">Shopify: {e.shopify_location_name}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-sm text-gray-600 shrink-0">
                  <Package2 size={14} className="text-gray-400" />
                  {e.sku_count} SKUs · {e.total_taken} pairs
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {unlinked.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
          <h3 className="text-sm font-semibold text-gray-900">Unlinked targets</h3>
          <p className="text-xs text-gray-500 mt-0.5 mb-3">Saved in the old Event Target Calculator before targets moved into events. Link each to its event (bonuses only work for linked targets).</p>
          <div className="divide-y divide-gray-50">
            {unlinked.map((t) => (
              <div key={t.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900 truncate">{t.name}</p>
                  <p className="text-xs text-gray-400">{t.start_date ? formatMYDate(t.start_date) : 'no date'} · Tier 2 RM{Math.round(Number(t.tier2_total)).toLocaleString('en-MY')}</p>
                </div>
                <button onClick={() => { setLinking(t); setLinkEventId('') }}
                  className="flex items-center gap-1.5 text-xs font-medium border border-gray-200 hover:bg-gray-50 rounded-lg px-3 py-1.5 shrink-0">
                  <Link2 size={13} /> Link to event
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {linking && (
        <Modal className="max-w-md p-6" label="Link target to event">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-gray-900">Link “{linking.name}”</h3>
              <button onClick={() => setLinking(null)} aria-label="Close"><X size={18} className="text-gray-400 hover:text-gray-600" /></button>
            </div>
            <label className="text-xs font-medium text-gray-600 block mb-1">Event</label>
            <select value={linkEventId} onChange={(e) => setLinkEventId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]">
              <option value="">Choose an event…</option>
              {events.map((e) => <option key={e.id} value={e.id}>{e.name} · {formatMYDate(e.start_date)}{e.status === 'closed' ? ' (closed)' : ''}</option>)}
            </select>
            <p className="text-xs text-gray-400 mt-2">The target takes the event&apos;s name and start date. An event can have one target.</p>
            <StickyActionBar className="flex gap-3 mt-5">
              <button onClick={() => setLinking(null)} className="flex-1 py-2.5 border border-gray-200 rounded-lg text-sm hover:bg-gray-50">Cancel</button>
              <button onClick={linkTarget} disabled={!linkEventId}
                className="flex-1 py-2.5 bg-[#0A0A0A] text-white rounded-lg text-sm hover:bg-gray-800 disabled:opacity-50">Link</button>
            </StickyActionBar>
        </Modal>
      )}

      {settingsOpen && <TargetSettingsDialog onClose={() => setSettingsOpen(false)} />}

      {createModal && (
        <Modal className="max-w-md p-6" label="New event">
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-base font-semibold text-gray-900">New Event</h3>
              <button onClick={() => setCreateModal(false)} aria-label="Close"><X size={18} className="text-gray-400 hover:text-gray-600" /></button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-xs font-medium text-gray-600 block mb-1">Event Name *</label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Pop-up @ KLCC Atrium"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]" />
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600 block mb-1">Venue / Location</label>
                <input type="text" value={location} onChange={(e) => setLocation(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-medium text-gray-600 block mb-1">Start Date *</label>
                  <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]" />
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-600 block mb-1">End Date</label>
                  <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]" />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600 block mb-1">
                  Shopify POS Location <span className="text-gray-400 font-normal">(for automatic sold-vs-returned tally)</span>
                </label>
                <select value={shopifyLocationId} onChange={(e) => setShopifyLocationId(e.target.value)} disabled={loadingLocations || isTest}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700] disabled:opacity-50">
                  <option value="">{loadingLocations ? 'Loading…' : 'None — I\'ll enter sold quantities manually'}</option>
                  {shopifyLocations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={isTest} onChange={(e) => setIsTest(e.target.checked)} className="mt-0.5" />
                <span>
                  <span className="font-medium text-gray-900">Test event</span>
                  <span className="block text-xs text-gray-500">Works like a real event but never counts in history, reports or targets.</span>
                </span>
              </label>
              <div>
                <label className="text-xs font-medium text-gray-600 block mb-1">Notes</label>
                <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700] resize-none" />
              </div>
            </div>
            <StickyActionBar className="flex gap-3 mt-5">
              <button onClick={() => setCreateModal(false)} className="flex-1 py-2.5 border border-gray-200 rounded-lg text-sm hover:bg-gray-50 transition-colors">Cancel</button>
              <button onClick={createEvent} disabled={submitting}
                className="flex-1 py-2.5 bg-[#0A0A0A] text-white rounded-lg text-sm hover:bg-gray-800 disabled:opacity-50 transition-colors">
                {submitting ? 'Creating...' : 'Create Event'}
              </button>
            </StickyActionBar>
        </Modal>
      )}
    </div>
  )
}
