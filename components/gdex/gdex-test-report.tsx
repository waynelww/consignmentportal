'use client'

// /admin/gdex/test-report — every GDEX call made in TEST mode, for GDEX's go-live review.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Copy } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import type { TestCall } from '@/lib/gdex/report'
import { api, btnDark, btnLight, copyText, GdexBanner } from './shared'

export function GdexTestReport() {
  const [data, setData] = useState<{ env: 'test' | 'live' | null; calls: TestCall[]; text: string } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    void (async () => {
      const r = await api<{ env: 'test' | 'live' | null; calls: TestCall[]; text: string }>('/api/gdex/test-report')
      if (!r.ok) setErr(r.data.error ?? 'Could not load the test report')
      else setData(r.data)
    })()
  }, [])
  return (
    <div className="space-y-3 max-w-5xl" data-testid="gdex-test-report">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link className={btnLight} href="/admin/gdex"><ArrowLeft className="h-4 w-4" /> GDEX pickups</Link>
        <button data-testid="gdex-report-copy" className={btnDark} disabled={!data} onClick={() => data && void copyText(data.text, 'Test report')}><Copy className="h-4 w-4" /> Copy as text</button>
      </div>
      <h1 className="text-xl font-bold">GDEX test report</h1>
      {data && <GdexBanner env={data.env} banner={data.env === 'test' ? 'GDEX TEST — sandbox, nothing is real' : data.env === 'live' ? 'Live — real pickups, GDEX charges apply' : null} />}
      <p className="text-sm text-gray-600">Every call made to GDEX&apos;s test (demo) host, oldest first. No tokens, keys or customer addresses are kept.</p>
      {err && <p className="text-sm text-red-700">{err}</p>}
      {data && data.calls.length === 0 && <p className="text-sm text-gray-600 rounded-lg border bg-white p-4" data-testid="gdex-report-empty">No test calls yet.</p>}
      {data && data.calls.length > 0 && (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs text-gray-600">
              <tr><th className="p-2">Time</th><th className="p-2">Operation</th><th className="p-2">Result</th><th className="p-2">CN</th><th className="p-2">GDEX error</th></tr>
            </thead>
            <tbody>
              {data.calls.map((c, i) => (
                <tr key={i} className="border-t" data-testid="gdex-report-row">
                  <td className="p-2 whitespace-nowrap">{fmtDayTime(c.at)}</td>
                  <td className="p-2">{c.operation}</td>
                  <td className={cn('p-2 font-semibold', c.ok ? 'text-green-700' : 'text-red-700')}>{c.ok ? 'OK' : 'FAIL'}</td>
                  <td className="p-2">{c.consignment_no ?? '—'}</td>
                  <td className="p-2 break-words">{c.ok ? '' : c.error_text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
