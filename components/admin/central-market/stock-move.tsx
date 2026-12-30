'use client'

// Central Market → Stock: add pairs to, or remove pairs from, the CM location.
// Office (HQ) stock is never read or changed by this panel. The paste list is
// the shared StockListReader; nothing is saved until the button is pressed.
import { useMemo, useState } from 'react'
import { Minus, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { StockListPanel, StockListToggle, type StockListLineIn } from '@/components/stock/StockListReader'
import { cn } from '@/lib/utils'
import { BTN_DARK, Card, INPUT, kioskApi, useAdminKiosk } from './ui'

export interface MoveProduct { id: string; sku: string; name: string; back: number }

export function CmStockMove({ products, onDone }: { products: MoveProduct[]; onDone: () => void }) {
  const kiosk = useAdminKiosk()
  const [mode, setMode] = useState<'add' | 'remove'>('add')
  const [open, setOpen] = useState(false)
  const [read, setRead] = useState<StockListLineIn[]>([])
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  const lines = read.map((l) => ({ ...l, product: byId.get(l.product_id) }))
  const overBack = mode === 'remove' && lines.some((l) => l.product && l.quantity > l.product.back)
  const missingQty = lines.some((l) => l.quantity <= 0)
  const pairs = lines.reduce((s, l) => s + l.quantity, 0)
  const canSubmit = lines.length > 0 && !missingQty && !overBack && !busy
    && (mode === 'add' || reason.trim() !== '')

  function setMoveMode(next: 'add' | 'remove') {
    setMode(next)
    setRead([])
  }

  function setQty(productId: string, qty: number) {
    setRead((prev) => prev.map((l) => (l.product_id === productId ? { ...l, quantity: qty } : l)))
  }

  async function submit() {
    if (!canSubmit) return
    setBusy(true)
    try {
      const res = await fetch(kioskApi(`/api/admin/cm/stock/${mode}`, kiosk.code), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: read.map((l) => ({ product_id: l.product_id, quantity: l.quantity })),
          ...(mode === 'remove' ? { reason: reason.trim() } : {}),
        }),
      })
      const body = await res.json().catch(() => ({})) as { error?: string; details?: string[]; done?: string[] }
      const done = new Set<string>(Array.isArray(body.done) ? body.done : [])
      if (!res.ok || res.status === 207) {
        // Lines that went through are dropped so a retry never applies them twice.
        if (done.size > 0) { setRead((prev) => prev.filter((l) => !done.has(l.product_id))); onDone() }
        const details = Array.isArray(body.details) ? body.details.join(' · ') : ''
        toast.error(`${body.error ?? 'Failed'}${details ? ` — ${details}` : ''}`)
        return
      }
      toast.success(mode === 'add' ? `Added ${pairs} pairs to ${kiosk.name} back stock` : `Removed ${pairs} pairs from ${kiosk.name} back stock`)
      setRead([])
      setReason('')
      setOpen(false)
      onDone()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title="Add or remove stock"
      action={<StockListToggle open={open} onClick={() => { setOpen((v) => !v); setRead([]) }} />}>
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
          <button type="button" onClick={() => setMoveMode('add')}
            className={cn('flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition-colors',
              mode === 'add' ? 'bg-[#0A0A0A] text-white' : 'text-gray-500 hover:bg-gray-50')}>
            <Plus size={12} /> Add stock
          </button>
          <button type="button" onClick={() => setMoveMode('remove')}
            className={cn('flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition-colors border-l border-gray-200',
              mode === 'remove' ? 'bg-[#0A0A0A] text-white' : 'text-gray-500 hover:bg-gray-50')}>
            <Minus size={12} /> Remove stock
          </button>
        </div>
        <p className="text-xs text-gray-500">
          {mode === 'add'
            ? `Adds pairs to ${kiosk.name} back stock (the store room). Office is not touched.`
            : `Takes pairs out of ${kiosk.name} back stock, out of the system. Never from display, never below 0, never into Office.`}
        </p>
      </div>

      {open && (
        <div className="space-y-2">
          <StockListPanel
            products={products}
            items={read}
            onApply={(next) => setRead(next.filter((l) => byId.has(l.product_id)))}
            label={mode === 'add'
              ? `Paste the list of stock to add to ${kiosk.name}, or add a photo of it`
              : `Paste the list of stock to remove from ${kiosk.name}, or add a photo of it`}
            placeholder={'A27, 6 / ankle black 6 / Teddy Brown = 4 (one per line)'}
            aiScope="event"
            allowTextFile
          />

          {lines.length > 0 && (
            <div className="border border-gray-200 rounded-lg p-3 bg-white space-y-1">
              <p className="text-xs font-semibold text-gray-700">
                Preview: {lines.length} SKU{lines.length === 1 ? '' : 's'}, {pairs} pairs to {mode === 'add' ? 'add' : 'remove'}
              </p>
              <div className="max-h-56 overflow-y-auto space-y-1">
                {lines.map((l) => {
                  const noQty = l.quantity <= 0
                  const short = mode === 'remove' && !!l.product && l.quantity > l.product.back
                  return (
                    <div key={l.product_id} className={cn('flex items-center gap-2 text-xs px-2 py-1.5 rounded',
                      noQty || short ? 'bg-red-50' : 'bg-gray-50')}>
                      <span className="font-mono text-gray-600 w-24 truncate shrink-0">{l.product?.sku}</span>
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-gray-700">{l.product?.name}</span>
                        {noQty && <span className="block text-[10px] text-red-600">No quantity read. Enter the pairs or skip.</span>}
                        {short && <span className="block text-[10px] text-red-600">Only {l.product?.back} in {kiosk.name} back stock. Lower the pairs.</span>}
                        {mode === 'remove' && l.product && !short && <span className="block text-[10px] text-gray-500">Back stock: {l.product.back}</span>}
                      </span>
                      <input type="number" min={0} value={l.quantity || ''} placeholder="pairs"
                        onChange={(e) => setQty(l.product_id, Number(e.target.value) || 0)}
                        className={cn(INPUT, 'w-16 text-center tabular-nums shrink-0', noQty && 'border-red-300')} />
                      <button type="button" title="Skip this line"
                        onClick={() => setRead((prev) => prev.filter((x) => x.product_id !== l.product_id))}
                        className="text-gray-400 hover:text-red-600 shrink-0">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>

              {mode === 'remove' && (
                <label className="block text-xs text-gray-500 pt-2">Reason (required)
                  <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200}
                    placeholder="e.g. damaged in wash" className={cn(INPUT, 'block mt-1 w-full')} />
                </label>
              )}

              <div className="flex justify-end pt-2">
                <button type="button" onClick={submit} disabled={!canSubmit} className={BTN_DARK}>
                  {busy ? 'Saving…' : mode === 'add' ? `Add ${pairs} pairs to ${kiosk.name}` : `Remove ${pairs} pairs from ${kiosk.name}`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
