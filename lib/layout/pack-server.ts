// Event Layout Builder — the packing checklist on the server (three stages per event).
// Service-role client only. Callers check access first: admin routes use
// requireEventsAccess; the share route checks the public token and rate-limits.
// Takes the layout and library as arguments, so it does not import server.ts.
import { buildPartsList, type PartsList } from './parts-list'
import { PACK_STAGES, changeCount, diffPartsLines, isLineDone, latestEntries, latestFor, layoutNote, missingForKind, outstandingFor, stageProgress, type LayoutChangeSet, type PackEntry, type PackStage } from './pack'
import { PartsError } from './parts-server'
import type { PartDef } from './parts'
import type { FixtureDef, LayoutContent, PackOverride } from './types'
import { createServiceClient } from '@/lib/supabase/server'

type Svc = Awaited<ReturnType<typeof createServiceClient>>

/** Share-link writes allowed per event in a rolling 10 minutes (keeps a stuck page from flooding the log). */
export const SHARE_WRITES_PER_10_MIN = 600

export interface CountView {
  qty: number
  by: string | null
  at: string
  via: 'xcms' | 'share'
}

export interface StageView {
  stage: PackStage
  label: string
  started: boolean
  started_version: number | null
  started_at: string | null
  started_by: string | null
  done: number
  total: number
  /** Layout note for this stage: same / saved (no change to the lines) / changed. */
  layout: { note: 'same' | 'saved' | 'changed'; changes: LayoutChangeSet; change_count: number }
}

export interface LineView {
  part_id: string
  name: string
  size_variant: PartDef['size_variant']
  kind: PartDef['kind']
  /** The amount this event brings (recipe amount, or the checklist override). */
  needed: number
  /** The recipe amount for this layout. */
  recipe: number
  /** A checklist amount was set for this line (shown as "Edited"). */
  edited: boolean
  /** Set to 0: listed on the admin checklist as "Not bringing", left out of the packing stages and totals. */
  not_bringing: boolean
  /** The override itself (admin view only; the share page sees `edited` only). */
  override: PackOverride | null
  counts: Record<PackStage, CountView | null>
  /** needed − returned, once a returned count is entered. */
  missing: number | null
  /** Outstanding losses not yet confirmed (for "Confirm losses"). */
  outstanding: number
  confirmed: number
}

export interface LossView {
  part_id: string
  name: string
  qty: number
  reason: string
  by: string | null
  at: string
}

export interface ChecklistView {
  version: number
  stages: StageView[]
  lines: LineView[]
  totals: { lines: number; needed: number }
  losses: { confirmed: LossView[]; outstanding_lines: number; outstanding_qty: number }
  /** Latest 200 entries, newest first (admin only). */
  history: { stage: PackStage; part_name: string; qty: number; prev_qty: number; via: 'xcms' | 'share'; by: string; at: string }[]
  warnings: string[]
}

export const STAGE_LABEL: Record<PackStage, string> = {
  packed_office: 'Packed at office',
  set_up_booth: 'Set up at booth',
  packed_back: 'Packed back',
}

async function fetchAllEntries(svc: Svc, eventId: string): Promise<PackEntry[]> {
  const out: PackEntry[] = []
  const size = 1000
  for (let from = 0; ; from += size) {
    const { data, error } = await svc.from('event_pack_entries')
      .select('stage, part_id, qty, prev_qty, layout_version, via, actor_name, changed_at')
      .eq('event_id', eventId)
      .order('changed_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + size - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as PackEntry[]
    out.push(...rows)
    if (rows.length < size) break
  }
  return out
}

/**
 * The whole checklist for an event: stages (with layout notes), lines with counts,
 * losses, and (admins) the recent history. `version` is the current layout version.
 */
export async function buildChecklist(args: {
  svc: Svc
  eventId: string
  version: number
  content: LayoutContent
  fixtures: FixtureDef[]
  parts: PartDef[]
  cellMetres: number
  includeHistory: boolean
}): Promise<{ checklist: ChecklistView; partsList: PartsList }> {
  const { svc, eventId, version, content, fixtures, parts, cellMetres } = args
  const partsList = buildPartsList({ content, fixtures, parts, cellMetres })
  const partName = new Map(parts.map((p) => [p.id, p.name]))

  const [stageRows, entries, confirmRows, versionRows] = await Promise.all([
    svc.from('event_pack_stages').select('stage, started_version, started_at, started_by_name').eq('event_id', eventId).then(({ data, error }) => { if (error) throw new Error(error.message); return (data ?? []) as { stage: PackStage; started_version: number; started_at: string; started_by_name: string }[] }),
    fetchAllEntries(svc, eventId),
    svc.from('event_pack_loss_confirms').select('part_id, qty, reason, confirmed_by, confirmed_at').eq('event_id', eventId).order('confirmed_at', { ascending: true }).then(({ data, error }) => { if (error) throw new Error(error.message); return (data ?? []) as { part_id: string; qty: number; reason: string; confirmed_by: string | null; confirmed_at: string }[] }),
    svc.from('event_layout_versions').select('version_no, content').eq('event_id', eventId).then(({ data, error }) => { if (error) throw new Error(error.message); return (data ?? []) as { version_no: number; content: LayoutContent }[] }),
  ])
  const latest = latestEntries(entries)
  // Lines set to 0 ("Not bringing") are not packed, so they are left out of progress and totals.
  const lines = partsList.lines.filter((l) => !l.not_bringing).map((l) => ({ part_id: l.part_id, needed: l.needed }))

  // Who did what: names for profiles and for share-link typists (kept on the entry).
  const userIds = [...new Set(confirmRows.map((c) => c.confirmed_by).filter((x): x is string => !!x))]
  const userNames = new Map<string, string>()
  if (userIds.length) {
    const { data } = await svc.from('profiles').select('id, full_name').in('id', userIds)
    for (const u of (data ?? []) as { id: string; full_name: string | null }[]) if (u.full_name?.trim()) userNames.set(u.id, u.full_name.trim())
  }

  // Snapshot of the parts list at each stage's start version, to report layout changes.
  const versionContent = new Map(versionRows.map((v) => [v.version_no, v.content]))
  const stageRowBy = new Map(stageRows.map((s) => [s.stage, s]))
  const warnings = [...partsList.warnings]

  const stages: StageView[] = PACK_STAGES.map((stage) => {
    const row = stageRowBy.get(stage)
    const progress = stageProgress(stage, lines, latest)
    if (!row) {
      return {
        stage, label: STAGE_LABEL[stage], started: false, started_version: null, started_at: null, started_by: null,
        done: progress.done, total: progress.total, layout: { note: 'same', changes: { added: [], removed: [], changed: [] }, change_count: 0 },
      }
    }
    let changes: LayoutChangeSet = { added: [], removed: [], changed: [] }
    if (row.started_version < version) {
      const old = row.started_version === 0 ? null : versionContent.get(row.started_version)
      const oldLines = old ? buildPartsList({ content: old, fixtures, parts, cellMetres }).lines.map((l) => ({ part_id: l.part_id, name: l.name, needed: l.needed })) : []
      changes = diffPartsLines(oldLines, partsList.lines.map((l) => ({ part_id: l.part_id, name: l.name, needed: l.needed })))
    }
    return {
      stage, label: STAGE_LABEL[stage], started: true, started_version: row.started_version, started_at: row.started_at, started_by: row.started_by_name,
      done: progress.done, total: progress.total,
      layout: { note: layoutNote(row.started_version, version, changes), changes, change_count: changeCount(changes) },
    }
  })

  // Confirmed losses per part, so the outstanding figure never double-counts.
  const confirmedBy = new Map<string, number>()
  for (const c of confirmRows) confirmedBy.set(c.part_id, (confirmedBy.get(c.part_id) ?? 0) + Number(c.qty))

  const lineViews: LineView[] = partsList.lines.map((l) => {
    const counts = Object.fromEntries(PACK_STAGES.map((stage) => {
      const e = latestFor(latest, stage, l.part_id)
      return [stage, e ? { qty: e.qty, by: e.actor_name, at: e.changed_at, via: e.via } : null]
    })) as Record<PackStage, CountView | null>
    const returned = counts.packed_back ? counts.packed_back.qty : null
    const confirmed = confirmedBy.get(l.part_id) ?? 0
    return {
      part_id: l.part_id,
      name: l.name,
      size_variant: l.size_variant,
      kind: l.kind,
      needed: l.needed,
      recipe: l.recipe,
      edited: l.override !== null,
      not_bringing: l.not_bringing,
      override: l.override,
      counts,
      missing: returned === null ? null : missingForKind(l.kind, l.needed, returned),
      outstanding: outstandingFor(l.kind, l.needed, returned, confirmed),
      confirmed,
    }
  })

  const confirmed: LossView[] = confirmRows.map((c) => ({
    part_id: c.part_id,
    name: partName.get(c.part_id) ?? 'Part no longer listed',
    qty: Number(c.qty),
    reason: c.reason,
    by: c.confirmed_by ? userNames.get(c.confirmed_by) ?? null : null,
    at: c.confirmed_at,
  }))

  let history: ChecklistView['history'] = []
  if (args.includeHistory) {
    history = entries.slice(-200).reverse().map((e) => ({
      stage: e.stage,
      part_name: partName.get(e.part_id) ?? 'Part no longer listed',
      qty: e.qty,
      prev_qty: e.prev_qty,
      via: e.via,
      by: e.actor_name,
      at: e.changed_at,
    }))
  }

  return {
    partsList,
    checklist: {
      version,
      stages,
      lines: lineViews,
      totals: { lines: lines.length, needed: lines.reduce((s, l) => s + l.needed, 0) },
      losses: {
        confirmed,
        outstanding_lines: lineViews.filter((l) => l.outstanding > 0).length,
        outstanding_qty: lineViews.reduce((s, l) => s + l.outstanding, 0),
      },
      history,
      warnings,
    },
  }
}

/** Records one count (a tick, an untick, or a partial or returned count). Append-only. */
export async function recordCount(svc: Svc, args: {
  eventId: string
  stage: PackStage
  partId: string
  qty: number
  needed: number
  version: number
  via: 'xcms' | 'share'
  actorUserId: string | null
  actorName: string
}): Promise<void> {
  if (!Number.isInteger(args.qty) || args.qty < 0 || args.qty > args.needed) {
    throw new PartsError(400, `The count must be between 0 and ${args.needed}.`)
  }
  // The stage remembers the layout version it started on (first write only).
  const { error: stageError } = await svc.from('event_pack_stages').upsert(
    { event_id: args.eventId, stage: args.stage, started_version: args.version, started_by_name: args.actorName, started_at: new Date().toISOString() },
    { onConflict: 'event_id,stage', ignoreDuplicates: true },
  )
  if (stageError) throw new PartsError(500, `Could not start the stage: ${stageError.message}`)

  const { data: prev, error: prevError } = await svc.from('event_pack_entries')
    .select('qty')
    .eq('event_id', args.eventId)
    .eq('stage', args.stage)
    .eq('part_id', args.partId)
    .order('changed_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (prevError) throw new PartsError(500, prevError.message)

  const { error } = await svc.from('event_pack_entries').insert({
    event_id: args.eventId,
    stage: args.stage,
    part_id: args.partId,
    qty: args.qty,
    prev_qty: (prev as { qty: number } | null)?.qty ?? 0,
    layout_version: args.version,
    via: args.via,
    actor_user: args.actorUserId,
    actor_name: args.actorName,
  })
  if (error) throw new PartsError(500, `Could not save the count: ${error.message}`)
}

/** Share-link writes in the last 10 minutes for this event. */
export async function shareWritesRecent(svc: Svc, eventId: string): Promise<number> {
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  const { count, error } = await svc.from('event_pack_entries')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', eventId)
    .eq('via', 'share')
    .gte('changed_at', since)
  if (error) throw new PartsError(500, error.message)
  return count ?? 0
}

/**
 * Admin "Confirm losses": for every line, the outstanding loss (needed − returned −
 * already confirmed) reduces the part's owned quantity, with the reason. One transaction.
 */
export async function confirmLosses(svc: Svc, args: { eventId: string; userId: string; reason: string; lines: { part_id: string; needed: number }[] }): Promise<{ part_id: string; qty: number }[]> {
  const { data, error } = await svc.rpc('event_pack_confirm_losses', {
    p_event_id: args.eventId,
    p_user: args.userId,
    p_reason: args.reason,
    p_lines: args.lines,
  })
  if (error) {
    if (error.message.includes('part_qty_negative')) {
      const m = error.message.match(/part_qty_negative: (.*)/)
      throw new PartsError(409, `Nothing was changed. A part has fewer owned than the loss: ${m ? m[1] : 'check the owned counts'}. Fix the owned count, then confirm again.`)
    }
    if (error.message.includes('losses_reason_required')) throw new PartsError(400, 'Say why (at least 3 letters).')
    if (error.message.includes('event_not_found')) throw new PartsError(404, 'Event not found')
    throw new PartsError(500, `Could not confirm the losses: ${error.message}`)
  }
  return (data ?? []) as { part_id: string; qty: number }[]
}

export { isLineDone }
