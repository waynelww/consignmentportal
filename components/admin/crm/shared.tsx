'use client'

import { useState } from 'react'

export const input = 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm'
export const btn = 'rounded-full bg-black text-white px-4 py-2 text-sm disabled:opacity-50'
export const btnLine = 'rounded-full border border-gray-400 px-3 py-1.5 text-xs disabled:opacity-50'

/** Fetch JSON with a readable error. Throws the server's message. */
export async function api<T = unknown>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((json as { error?: string }).error ?? 'Something went wrong')
  return json as T
}

export function useAction() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  async function run<T>(key: string, fn: () => Promise<T>, done?: string): Promise<T | undefined> {
    setBusy(key); setError(null); setNotice(null)
    try {
      const out = await fn()
      if (done) setNotice(done)
      return out
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed')
      return undefined
    } finally {
      setBusy(null)
    }
  }
  return { busy, error, notice, run, setError, setNotice }
}

export function Banner({ error, notice }: { error?: string | null; notice?: string | null }) {
  return (
    <>
      {error && <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-800">{notice}</div>}
    </>
  )
}

export function Stat({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-2xl font-black tabular-nums">{value}</p>
      {sub && <p className="text-xs text-gray-500 mt-0.5">{sub}</p>}
    </div>
  )
}

export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
export const fmtDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric' }) : '—'
export const rm = (n: number | null | undefined) => `RM${Number(n ?? 0).toFixed(2)}`
