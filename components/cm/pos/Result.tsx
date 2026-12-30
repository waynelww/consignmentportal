'use client'

// Shift result, shown only after the server accepted the count. Stock: "All tally" or
// the SKUs that are off, with likely-rung-wrong kept apart from missing and over.
// Cash: expected against counted, with the difference to the sen. Each part has its own
// WhatsApp share (no phone number: WhatsApp opens the chat picker).
import { useKiosk } from './kiosk'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { buildShareText, whatsappUrl } from '@/lib/cm/share'
import { fromSen, toSen } from '@/lib/cm/money'
import { buildCashMessage } from '@/lib/cm/cash-count'
import type { EndResponse } from '@/lib/cm/client-types'
import { FullScreen, rm } from './ui'

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`

export function Result({ response, onDone }: { response: EndResponse; onDone: () => void }) {
  const kiosk = useKiosk()
  const r = response
  const displayOff = r.display.filter((d) => d.variance !== 0)
  const backOff = r.back.filter((b) => b.variance !== 0)
  const rungWrong = displayOff.filter((d) => d.classification === 'likely_rung_wrong')
  const missing = displayOff.filter((d) => d.classification === 'missing')
  const over = displayOff.filter((d) => d.classification === 'over')
  const allTally = r.all_tally && displayOff.length === 0 && backOff.length === 0

  const stockText = buildShareText({
    ptName: r.pt_name,
    whenLabel: r.when_label,
    kind: 'stock',
    test: r.is_test === true,
    rows: [
      ...r.display.map((d) => ({ sku: d.sku, variance: d.variance })),
      ...r.back.map((b) => ({ sku: `BACK ${b.sku}`, variance: b.variance })),
    ],
  })
  const cashExpected = fromSen(toSen(r.cash_expected))
  const cashCounted = fromSen(toSen(r.cash_counted))
  const cashDiff = fromSen(toSen(r.cash_counted) - toSen(r.cash_expected))
  const cashText = buildShareText({
    ptName: r.pt_name,
    whenLabel: r.when_label,
    kind: 'cash',
    test: r.is_test === true,
    cash: { expected: cashExpected, counted: cashCounted },
  })
  const cardDiff = fromSen(toSen(r.card_terminal_total) - toSen(r.card_expected))
  // Built from the breakdown the server stored. Shown only when the server returned one.
  const cashMessage = r.cash_breakdown && r.business_day
    ? buildCashMessage({
      kind: r.closed_day ? 'closing' : 'handover',
      businessDay: r.business_day,
      breakdown: r.cash_breakdown,
      kioskName: kiosk.name,
      giftSets: r.gift_sets,
    })
    : null

  return (
    <FullScreen title="Shift result" onBack={onDone}>
      <div className="p-3 space-y-3 pb-28">
        <p className="text-sm text-gray-600 px-1">{r.pt_name} · {r.when_label}</p>

        <section className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wide text-gray-500">Stock check</h3>
          {allTally ? (
            <p className="text-2xl font-bold text-emerald-700">All tally ✅</p>
          ) : (
            <div className="space-y-3">
              <VarianceGroup title="Likely rung wrong" tone="amber" rows={rungWrong.map((d) => ({
                key: d.product_id, label: `${d.sku} ${signed(d.variance)}`,
                note: d.paired_with ? `paired with ${d.paired_with}` : undefined,
              }))} hint="A sale was rung as the wrong SKU of the same type." />
              <VarianceGroup title="Missing" tone="red" rows={missing.map((d) => ({ key: d.product_id, label: `${d.sku} ${signed(d.variance)}` }))} />
              <VarianceGroup title="Over" tone="sky" rows={over.map((d) => ({ key: d.product_id, label: `${d.sku} ${signed(d.variance)}` }))} />
              {backOff.length > 0 && (
                <VarianceGroup title="BACK" tone="red" rows={backOff.map((b) => ({
                  key: b.product_id, label: `${b.sku} ${signed(b.variance)}`, note: `expected ${b.expected}, counted ${b.counted}`,
                }))} />
              )}
            </div>
          )}
          <ShareButton text={stockText} label="Share stock result to WhatsApp" />
        </section>

        <section className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wide text-gray-500">Cash</h3>
          <Row label="Expected" value={rm(cashExpected)} />
          <Row label="Counted" value={rm(cashCounted)} />
          <div className={cn('flex justify-between items-baseline rounded-lg px-3 py-2',
            cashDiff === 0 ? 'bg-emerald-50 text-emerald-800' : cashDiff > 0 ? 'bg-sky-50 text-sky-800' : 'bg-red-50 text-red-800')}>
            <span className="text-sm font-semibold">{cashDiff === 0 ? 'Exact' : cashDiff > 0 ? 'Over' : 'Short'}</span>
            <span className="text-lg font-bold tabular-nums">{cashDiff === 0 ? rm(0) : `${cashDiff > 0 ? '+' : '−'}${rm(Math.abs(cashDiff))}`}</span>
          </div>
          <div className="border-t border-gray-100 pt-3 space-y-2">
            <Row label="Card terminal expected" value={rm(r.card_expected)} />
            <Row label="Card terminal total entered" value={rm(r.card_terminal_total)} />
            <Row label="Card difference" value={cardDiff === 0 ? 'Exact' : `${cardDiff > 0 ? '+' : '−'}${rm(Math.abs(cardDiff))}`} />
            <Row label="QR today" value={rm(r.qr_total)} />
          </div>
          <ShareButton text={cashText} label="Share cash result to WhatsApp" />
        </section>

        {cashMessage && (
          <section className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-gray-500">Cash message</h3>
            <pre className="whitespace-pre-wrap break-words rounded-lg bg-gray-50 p-3 text-[13px] leading-relaxed font-sans text-gray-900">{cashMessage}</pre>
            <div className="grid grid-cols-2 gap-2">
              <CopyButton text={cashMessage} />
              <a href={whatsappUrl(cashMessage)} target="_blank" rel="noopener noreferrer"
                className="flex items-center justify-center h-12 rounded-xl bg-[#25D366] active:bg-[#1ebe5a] text-white font-semibold text-sm">
                Send on WhatsApp
              </a>
            </div>
          </section>
        )}
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={onDone} className="w-full h-14 rounded-xl bg-gray-900 text-white font-semibold text-base active:bg-black">Done</button>
      </div>
    </FullScreen>
  )
}

function VarianceGroup({ title, tone, rows, hint }: {
  title: string; tone: 'amber' | 'red' | 'sky'; rows: { key: string; label: string; note?: string }[]; hint?: string
}) {
  if (rows.length === 0) return null
  const cls = { amber: 'border-amber-300 bg-amber-50', red: 'border-red-300 bg-red-50', sky: 'border-sky-300 bg-sky-50' }[tone]
  return (
    <div className={cn('rounded-lg border-2 p-3', cls)}>
      <p className="text-sm font-bold text-gray-900">{title}</p>
      {hint && <p className="text-xs text-gray-600">{hint}</p>}
      <ul className="mt-1.5 space-y-1">
        {rows.map((r) => (
          <li key={r.key} className="text-sm">
            <span className="font-mono font-bold">{r.label}</span>
            {r.note && <span className="text-gray-600"> · {r.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-sm">
      <span className="text-gray-600">{label}</span>
      <span className="font-semibold tabular-nums">{value}</span>
    </div>
  )
}

function CopyButton({ text }: { text: string }) {
  return (
    <button type="button"
      onClick={() => {
        navigator.clipboard.writeText(text)
          .then(() => toast.success('Cash message copied'))
          .catch(() => toast.error('Could not copy. Select the text and copy it.'))
      }}
      className="flex items-center justify-center h-12 rounded-xl bg-gray-900 active:bg-black text-white font-semibold text-sm">
      Copy
    </button>
  )
}

function ShareButton({ text, label }: { text: string; label: string }) {
  return (
    <a href={whatsappUrl(text)} target="_blank" rel="noopener noreferrer"
      className="flex items-center justify-center w-full h-12 rounded-xl bg-[#25D366] active:bg-[#1ebe5a] text-white font-semibold text-sm">
      {label}
    </a>
  )
}
