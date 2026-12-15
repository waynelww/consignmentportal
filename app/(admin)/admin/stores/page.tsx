'use client'

import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { Search, Plus, Download, ChevronLeft, ChevronRight, Edit, ToggleLeft, ToggleRight, FileText, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { formatMYDate, formatCurrency, MALAYSIAN_STATES, cn } from '@/lib/utils'
import type { StoreStatus, StoreTypeRow, StoreWithOpener } from '@/types'
import { useXocksTeam } from '@/components/admin/useXocksTeam'
import { toast } from 'sonner'

type TabKey = 'active' | 'inactive' | 'drafts'

interface DraftRow {
  id: string
  title: string
  data: Record<string, unknown>
  updated_at: string
  created_at: string
}

const PAGE_SIZE = 25

function StatusBadge({ status }: { status: StoreStatus }) {
  const map: Record<StoreStatus, string> = {
    active: 'bg-green-100 text-green-700',
    inactive: 'bg-gray-100 text-gray-600',
    suspended: 'bg-red-100 text-red-700',
    pending: 'bg-yellow-100 text-yellow-700',
  }
  return (
    <span className={cn('px-2.5 py-0.5 rounded-full text-xs font-medium capitalize', map[status])}>
      {status}
    </span>
  )
}

function ScoreBadge({ score }: { score: number }) {
  const color = score >= 50 ? 'text-green-600' : score >= 20 ? 'text-amber-600' : 'text-red-600'
  return <span className={cn('font-semibold text-sm', color)}>{score}</span>
}

interface StoreRow extends StoreWithOpener {
  pairs_mtd: number
  last_sale: string | null
  stock: StoreStockSummary | null // on hand vs stocked level (low-stock rule)
}

import { storeStockSummary, formatStoreStock, type StoreStockSummary, type StockRowFields } from '@/lib/restock/low-stock'
import { loadLowStockSettings } from '@/lib/restock/low-stock-settings'
import { fetchLastSaleDates, monthStartMYT, storeSaleAge } from '@/lib/sales/last-sale'
import { fetchPairsSinceByStore } from '@/lib/sales/pairs'
import { SaleAgeBadge } from '@/components/shared/sale-age-badge'
import { TestBadge } from '@/components/shared/test-badge'
import { ResponsiveTable } from '@/components/shared/mobile'
export default function StoresPage() {
  const [stores, setStores] = useState<StoreRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [stateFilter, setStateFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  // '' = any, 'none' = not recorded, otherwise an xocks_team_members id
  const [openerFilter, setOpenerFilter] = useState('')
  const team = useXocksTeam({ includeHidden: true })

  // Tabs — Active is default; "drafts" loads from the store_drafts table instead of stores
  const [tab, setTab] = useState<TabKey>('active')
  const [drafts, setDrafts] = useState<DraftRow[]>([])
  const [counts, setCounts] = useState<{ active: number; inactive: number; drafts: number }>({ active: 0, inactive: 0, drafts: 0 })

  // Dynamic store types for filter dropdown + display
  const [storeTypes, setStoreTypes] = useState<StoreTypeRow[]>([])
  useEffect(() => {
    fetch('/api/store-types')
      .then((r) => r.json())
      .then((d) => setStoreTypes((d.store_types ?? []) as StoreTypeRow[]))
      .catch(() => {})
  }, [])
  const typeLabelMap: Record<string, string> = Object.fromEntries(storeTypes.map((t) => [t.value, t.label]))
  const labelForType = (v: string | null | undefined) => (v && typeLabelMap[v]) || v || '—'

  const supabase = createClient()

  const refreshCounts = useCallback(async () => {
    const [activeRes, inactiveRes, draftsRes] = await Promise.all([
      supabase.from('stores').select('id', { count: 'exact', head: true }).eq('status', 'active'),
      supabase
        .from('stores')
        .select('id', { count: 'exact', head: true })
        .in('status', ['inactive', 'suspended']),
      fetch('/api/store-drafts').then((r) => r.json()).catch(() => ({ drafts: [] })),
    ])
    setCounts({
      active: activeRes.count ?? 0,
      inactive: inactiveRes.count ?? 0,
      drafts: (draftsRes.drafts ?? []).length,
    })
  }, [supabase])

  const fetchDrafts = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetch('/api/store-drafts').then((r) => r.json())
      const list = (data.drafts ?? []) as DraftRow[]
      // Client-side search across title fields
      const filtered = search
        ? list.filter((d) => d.title.toLowerCase().includes(search.toLowerCase()))
        : list
      setDrafts(filtered)
      setTotal(filtered.length)
    } finally {
      setLoading(false)
    }
  }, [search])

  const fetchStores = useCallback(async () => {
    if (tab === 'drafts') {
      await fetchDrafts()
      return
    }
    setLoading(true)
    let query = supabase
      .from('stores')
      .select('*, opened_by:xocks_team_members(name)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)

    if (search) {
      query = query.or(
        `store_name.ilike.%${search}%,pic_name.ilike.%${search}%,store_code.ilike.%${search}%,city.ilike.%${search}%`
      )
    }
    if (stateFilter) query = query.eq('state', stateFilter)
    if (typeFilter) query = query.eq('store_type', typeFilter)

    // Tab filter: active vs inactive (which includes suspended)
    if (tab === 'active') {
      query = query.eq('status', 'active')
    } else if (tab === 'inactive') {
      query = query.in('status', ['inactive', 'suspended'])
    }
    // Manual status override within tab
    if (statusFilter) query = query.eq('status', statusFilter)
    if (openerFilter === 'none') query = query.is('opened_by_member_id', null)
    else if (openerFilter) query = query.eq('opened_by_member_id', openerFilter)

    const { data, count } = await query
    const storeList = (data || []) as StoreWithOpener[]
    setTotal(count || 0)

    // Units MTD and last sale for each store (Malaysia month)
    const ids = storeList.map((s) => s.id)

    if (ids.length === 0) {
      setStores([])
      setLoading(false)
      return
    }

    const [pairsMap, lastSaleMap] = await Promise.all([
      fetchPairsSinceByStore(supabase, ids, monthStartMYT()),
      fetchLastSaleDates(supabase, ids),
    ])

    // Stock per store on this page (same rule as the store page).
    const storeIds = storeList.map((s) => s.id)
    const lowSettings = await loadLowStockSettings(supabase)
    const { data: stockRows } = storeIds.length
      ? await supabase.from('store_inventory').select('store_id, quantity_on_hand, stocked_level, plan_level').in('store_id', storeIds)
      : { data: [] as { store_id: string; quantity_on_hand: number; stocked_level: number | null; plan_level: number | null }[] }
    const invByStore: Record<string, StockRowFields[]> = {}
    for (const r of stockRows ?? []) {
      ;(invByStore[r.store_id] ??= []).push(r)
    }

    setStores(
      storeList.map((s) => {
        const rows = invByStore[s.id] ?? []
        return {
          ...s,
          pairs_mtd: pairsMap[s.id] || 0,
          last_sale: lastSaleMap.get(s.id) ?? null,
          stock: rows.length ? storeStockSummary(rows, s, lowSettings.pct) : null,
        }
      })
    )
    setLoading(false)
  }, [page, search, stateFilter, typeFilter, statusFilter, openerFilter, tab, fetchDrafts])

  useEffect(() => {
    fetchStores()
    refreshCounts()
  }, [fetchStores, refreshCounts])

  // Reset page when tab or filters change
  useEffect(() => {
    setPage(0)
  }, [tab, search, stateFilter, typeFilter, statusFilter, openerFilter])

  async function toggleStatus(store: StoreRow) {
    const newStatus: StoreStatus = store.status === 'active' ? 'inactive' : 'active'
    const confirmed = window.confirm(
      `${newStatus === 'inactive' ? 'Deactivate' : 'Activate'} "${store.store_name}"?`
    )
    if (!confirmed) return
    const { error } = await supabase
      .from('stores')
      .update({ status: newStatus, updated_at: new Date().toISOString() })
      .eq('id', store.id)
    if (error) {
      toast.error('Failed to update status')
    } else {
      toast.success(`Store ${newStatus === 'active' ? 'activated' : 'deactivated'} — moved to ${newStatus === 'active' ? 'Active' : 'Inactive'} tab`)
      fetchStores()
      refreshCounts()
    }
  }

  async function deleteDraft(draft: DraftRow) {
    if (!confirm(`Delete draft "${draft.title}"? This cannot be undone.`)) return
    try {
      const res = await fetch(`/api/store-drafts/${draft.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error()
      toast.success('Draft deleted')
      fetchStores()
      refreshCounts()
    } catch {
      toast.error('Failed to delete')
    }
  }

  async function exportCSV() {
    let query = supabase.from('stores').select('*, opened_by:xocks_team_members(name)').order('store_name')
    if (search)
      query = query.or(
        `store_name.ilike.%${search}%,pic_name.ilike.%${search}%,store_code.ilike.%${search}%,city.ilike.%${search}%`
      )
    if (stateFilter) query = query.eq('state', stateFilter)
    if (typeFilter) query = query.eq('store_type', typeFilter)
    if (statusFilter) query = query.eq('status', statusFilter)
    if (openerFilter === 'none') query = query.is('opened_by_member_id', null)
    else if (openerFilter) query = query.eq('opened_by_member_id', openerFilter)

    const { data } = await query
    if (!data || data.length === 0) {
      toast.error('No data to export')
      return
    }

    const headers = [
      'Store Code', 'Store Name', 'PIC', 'Phone', 'Email', 'City', 'State',
      'Type', 'Status', 'Performance Score', 'Commission Rate', 'Opened by',
    ]
    const rows = (data as StoreWithOpener[]).map((s) => [
      s.store_code,
      s.store_name,
      s.pic_name,
      s.pic_phone,
      s.email || '',
      s.city,
      s.state,
      labelForType(s.store_type),
      s.status,
      s.performance_score,
      s.commission_rate,
      s.opened_by?.name ?? '',
    ])

    const csv = [headers, ...rows].map((r) => r.map((v) => `"${v}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `stores-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('CSV exported')
  }

  const totalPages = Math.ceil(total / PAGE_SIZE)

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-gray-500">{total} store{total !== 1 ? 's' : ''} found</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={exportCSV}
            className="flex items-center gap-2 px-4 py-2 border border-gray-200 rounded-lg text-sm text-gray-700 hover:bg-gray-50 transition-colors"
          >
            <Download size={16} />
            Export CSV
          </button>
          <Link
            href="/admin/stores/new"
            className="flex items-center gap-2 px-4 py-2 bg-[#0A0A0A] text-white rounded-lg text-sm hover:bg-gray-800 transition-colors"
          >
            <Plus size={16} />
            Add New Store
          </Link>
        </div>
      </div>

      {/* Tabs */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-1.5 flex gap-1">
        {([
          { key: 'active', label: 'Active', count: counts.active },
          { key: 'inactive', label: 'Inactive', count: counts.inactive },
          { key: 'drafts', label: 'Drafts', count: counts.drafts },
        ] as const).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              'flex-1 px-4 py-2 text-sm font-semibold rounded-lg flex items-center justify-center gap-2 transition-colors',
              tab === t.key
                ? 'bg-[#0A0A0A] text-[#FFD700]'
                : 'text-gray-600 hover:bg-gray-50',
            )}
          >
            {t.label}
            <span className={cn(
              'text-[10px] font-bold px-1.5 py-0.5 rounded-full',
              tab === t.key ? 'bg-[#FFD700] text-[#0A0A0A]' : 'bg-gray-100 text-gray-600',
            )}>
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {/* Filters — hidden when on Drafts tab */}
      {tab !== 'drafts' && (
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
        <div className="flex flex-wrap gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Search store name, PIC, code, city..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
            />
          </div>
          <select
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
          >
            <option value="">All States</option>
            {MALAYSIAN_STATES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
          >
            <option value="">All Types</option>
            {storeTypes.filter((t) => t.is_active).map((t) => (
              <option key={t.id} value={t.value}>{t.label}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
          >
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="suspended">Suspended</option>
            <option value="pending">Pending</option>
          </select>
          <select
            value={openerFilter}
            onChange={(e) => setOpenerFilter(e.target.value)}
            className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
          >
            <option value="">All Openers</option>
            <option value="none">Not recorded</option>
            {team.members.map((m) => (
              <option key={m.id} value={m.id}>{m.active ? m.name : `${m.name} (hidden)`}</option>
            ))}
          </select>
        </div>
      </div>
      )}

      {/* Drafts tab — separate table */}
      {tab === 'drafts' && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-gray-400">Loading…</div>
          ) : drafts.length === 0 ? (
            <div className="p-12 text-center">
              <FileText size={32} className="text-gray-300 mx-auto mb-2" />
              <p className="text-sm text-gray-500">No drafts yet.</p>
              <p className="text-xs text-gray-400 mt-1">
                Use the <strong>Save Draft</strong> button while creating a store to park an unfinished form here.
              </p>
            </div>
          ) : (
            <ResponsiveTable stickyFirstColumn><table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Draft Title</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Started</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Last Saved</th>
                  <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Actions</th>
                </tr>
              </thead>
              <tbody>
                {drafts.map((d) => (
                  <tr key={d.id} className="border-b border-gray-50 hover:bg-gray-50/50 transition-colors">
                    <td className="px-4 py-3 font-medium text-gray-900">{d.title}</td>
                    <td className="px-4 py-3 text-xs text-gray-500">{formatMYDate(d.created_at)}</td>
                    <td className="px-4 py-3 text-xs text-gray-500">{formatMYDate(d.updated_at)}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-2">
                        <Link
                          href={`/admin/stores/new?draft=${d.id}`}
                          className="px-3 py-1.5 text-xs font-bold bg-[#FFD700] text-[#0A0A0A] rounded-lg hover:opacity-90"
                        >
                          Resume
                        </Link>
                        <button
                          onClick={() => deleteDraft(d)}
                          className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                          title="Delete draft"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></ResponsiveTable>
          )}
        </div>
      )}

      {/* Active/Inactive tabs — stores table */}
      {tab !== 'drafts' && (
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Code</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Store Name</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">PIC</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">City / State</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Type</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Opened by</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Score</th>
                <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Units MTD</th>
                <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Stock</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Last Sale</th>
                <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading
                ? Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i} className="border-b border-gray-50">
                      {Array.from({ length: 11 }).map((_, j) => (
                        <td key={j} className="px-4 py-3">
                          <div className="h-4 bg-gray-100 animate-pulse rounded" />
                        </td>
                      ))}
                    </tr>
                  ))
                : stores.map((store) => (
                    <tr key={store.id} className="border-b border-gray-50 hover:bg-gray-50/50 transition-colors">
                      <td className="px-4 py-3 font-mono text-xs text-gray-500">{store.store_code}</td>
                      <td className="px-4 py-3 font-medium text-gray-900">
                        <Link
                          href={`/admin/stores/${store.id}?tab=overview`}
                          className="font-medium text-gray-900 hover:underline cursor-pointer"
                        >
                          {store.store_name}
                        </Link>
                        {store.is_test && <TestBadge />}
                      </td>
                      <td className="px-4 py-3 text-gray-600">{store.pic_name}</td>
                      <td className="px-4 py-3 text-gray-600">
                        {store.city}, {store.state}
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {labelForType(store.store_type)}
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {store.opened_by ? store.opened_by.name : <span className="text-gray-300">—</span>}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={store.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <ScoreBadge score={store.performance_score} />
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-gray-800">
                        {store.pairs_mtd}
                      </td>
                      <td className="px-4 py-3 text-right text-xs text-gray-700 whitespace-nowrap">
                        {store.stock ? formatStoreStock(store.stock) : '—'}
                        {store.on_stock_plan && (
                          <span className="ml-1.5 text-[10px] font-bold bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded-full">4-month plan</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-500 text-xs">
                        <div className="flex items-center gap-2 whitespace-nowrap">
                          <span>{store.last_sale ? formatMYDate(store.last_sale) : 'Never'}</span>
                          <SaleAgeBadge age={storeSaleAge(store.last_sale, store.created_at)} />
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <Link
                            href={`/admin/stores/${store.id}?tab=overview`}
                            className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
                            title="Edit"
                          >
                            <Edit size={15} />
                          </Link>
                          <button
                            onClick={() => toggleStatus(store)}
                            className={cn(
                              'p-1.5 rounded-lg transition-colors',
                              store.status === 'active'
                                ? 'text-green-500 hover:bg-green-50'
                                : 'text-gray-400 hover:bg-gray-100'
                            )}
                            title={store.status === 'active' ? 'Deactivate' : 'Activate'}
                          >
                            {store.status === 'active' ? <ToggleRight size={15} /> : <ToggleLeft size={15} />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
              {!loading && stores.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-4 py-12 text-center text-gray-400 text-sm">
                    No stores found
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-gray-100 flex items-center justify-between">
            <p className="text-xs text-gray-500">
              Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                className="p-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50 transition-colors"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="px-3 py-1 text-xs font-medium text-gray-600">
                {page + 1} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={page >= totalPages - 1}
                className="p-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50 transition-colors"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>
      )}
    </div>
  )
}
