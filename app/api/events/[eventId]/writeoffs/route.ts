import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { POS_PHOTO_BUCKET, POS_WRITEOFF_FLAG_KEY, flagByDay, parseFlagThreshold, posWriteoffReasonLabel } from '@/lib/pos/writeoffs'
import { signedPhotoUrls } from '@/lib/photos/server'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')
const cell = (v: unknown) => { const t = v == null ? '' : String(v); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }

// GET — this event's damaged-sock write-offs (admin / ops manager). Voided rows stay
// listed, marked, and are left out of totals and flags. Photos are short-lived signed
// URLs from the private bucket. ?format=csv downloads every row.
// Not sales: none of this is in any POS sales, cash/card/QR, bonus or profit figure.
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const ctx = await requireEventsAccess()
  if (ctx.error) return ctx.error
  const { eventId } = await params
  const db = await createServiceClient()

  const [{ data: event }, { data: setting }, res] = await Promise.all([
    db.from('events').select('id, name').eq('id', eventId).maybeSingle(),
    db.from('settings').select('value').eq('key', POS_WRITEOFF_FLAG_KEY).maybeSingle(),
    db.from('pos_writeoffs')
      .select('id, created_at, event_day, staff_id, sku, name, qty, reason, note, photo_path, voided_at, void_reason, staff:pos_staff!staff_id(name), voider:profiles!voided_by(full_name)')
      .eq('event_id', eventId)
      .order('created_at')
      .limit(5000),
  ])
  if (!event) return Response.json({ error: 'Event not found' }, { status: 404 })
  if (res.error) return Response.json({ error: res.error.message }, { status: 500 })
  const threshold = parseFlagThreshold(setting?.value)

  const rows = (res.data ?? []).map((r) => {
    const v = r.voider as { full_name: string | null } | { full_name: string | null }[] | null
    return {
      id: r.id as string,
      created_at: r.created_at as string,
      event_day: r.event_day as string,
      staff_id: r.staff_id as string,
      staff: nameOf(r.staff as Named),
      sku: r.sku as string,
      name: r.name as string,
      qty: Number(r.qty),
      reason: r.reason as string,
      reason_label: posWriteoffReasonLabel(r.reason as string),
      note: (r.note as string | null) ?? null,
      photo_path: r.photo_path as string,
      voided_at: (r.voided_at as string | null) ?? null,
      void_reason: (r.void_reason as string | null) ?? null,
      voided_by: (Array.isArray(v) ? v[0]?.full_name : v?.full_name) ?? null,
    }
  })
  const flags = flagByDay(rows, threshold).map((f) => ({ ...f, staff: rows.find((r) => r.staff_id === f.staff_id)?.staff ?? '' }))
  const flagged = new Set(flags.map((f) => `${f.event_day}|${f.staff_id}`))

  if (request.nextUrl.searchParams.get('format') === 'csv') {
    const head = ['created_at', 'event_day', 'staff', 'sku', 'name', 'qty', 'reason', 'note', 'flagged', 'voided_at', 'void_reason', 'voided_by', 'photo_path']
    const body = rows.map((r) => [r.created_at, r.event_day, r.staff, r.sku, r.name, r.qty, r.reason_label, r.note,
      flagged.has(`${r.event_day}|${r.staff_id}`), r.voided_at, r.void_reason, r.voided_by, r.photo_path].map(cell).join(','))
    const safe = (event.name as string).replace(/[^\w-]+/g, '-').slice(0, 40)
    return new Response('﻿' + [head.join(','), ...body].join('\r\n') + '\r\n', {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="event-writeoffs-${safe}.csv"` },
    })
  }

  const live = rows.filter((r) => !r.voided_at)
  const byPt = new Map<string, { key: string; records: number; pairs: number }>()
  for (const r of live) {
    const t = byPt.get(r.staff) ?? { key: r.staff, records: 0, pairs: 0 }
    t.records += 1
    t.pairs += r.qty
    byPt.set(r.staff, t)
  }
  const urls = await signedPhotoUrls(db, POS_PHOTO_BUCKET, rows.map((r) => r.photo_path))
  return Response.json({
    threshold,
    rows: rows.map((r) => ({ ...r, photo_url: urls.get(r.photo_path) ?? null, flagged: flagged.has(`${r.event_day}|${r.staff_id}`) })),
    flags,
    totals: {
      pairs: live.reduce((n, r) => n + r.qty, 0),
      records: live.length,
      voided: rows.length - live.length,
      by_pt: [...byPt.values()].sort((a, b) => b.pairs - a.pairs || a.key.localeCompare(b.key)),
    },
  }, { headers: { 'Cache-Control': 'no-store' } })
}
