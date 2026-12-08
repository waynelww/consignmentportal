// Event Layout Builder — packing checklist: stages, progress and layout changes. Pure.
//
// Three stages per event, each a count per parts-list line:
//   packed_office  — packed at the office (tick, or a partial count)
//   set_up_booth   — set up at the booth (same)
//   packed_back    — packed back (the count that came back; missing = needed − returned)
// A line is done in the first two stages when its count reaches needed. In the
// third it is done once a returned count has been entered.
import type { PartsListLine } from './parts-list'
import type { PartKind } from './parts'

export const PACK_STAGES = ['packed_office', 'set_up_booth', 'packed_back'] as const
export type PackStage = (typeof PACK_STAGES)[number]

export const PACK_STAGE_LABELS: Record<PackStage, string> = {
  packed_office: 'Packed at office',
  set_up_booth: 'Set up at booth',
  packed_back: 'Packed back',
}

export function isPackStage(v: unknown): v is PackStage {
  return typeof v === 'string' && (PACK_STAGES as readonly string[]).includes(v)
}

/** The stage keys a share page shows, in order. Used by the server view and as the client fallback. */
export function packStageKeys(): PackStage[] {
  return [...PACK_STAGES]
}

/** The given stage keys, or all three stages when the list is missing or empty. */
export function stageKeysOrDefault(keys: readonly PackStage[] | null | undefined): PackStage[] {
  return keys && keys.length > 0 ? [...keys] : packStageKeys()
}

export interface PackEntry {
  stage: PackStage
  part_id: string
  qty: number
  prev_qty: number
  layout_version: number
  via: 'xcms' | 'share'
  actor_name: string
  changed_at: string
}

/** Latest entry per stage and part. Input must be in ascending changed_at order. */
export function latestEntries(entries: PackEntry[]): Map<string, PackEntry> {
  const out = new Map<string, PackEntry>()
  for (const e of entries) out.set(`${e.stage}|${e.part_id}`, e)
  return out
}

export function latestFor(latest: Map<string, PackEntry>, stage: PackStage, partId: string): PackEntry | undefined {
  return latest.get(`${stage}|${partId}`)
}

/** Is a line done in this stage? See the header. */
export function isLineDone(stage: PackStage, needed: number, entry: PackEntry | undefined): boolean {
  if (!entry) return false
  if (stage === 'packed_back') return true
  return entry.qty >= needed
}

export function stageProgress(stage: PackStage, lines: Pick<PartsListLine, 'part_id' | 'needed'>[], latest: Map<string, PackEntry>): { done: number; total: number } {
  let done = 0
  for (const l of lines) {
    if (isLineDone(stage, l.needed, latestFor(latest, stage, l.part_id))) done++
  }
  return { done, total: lines.length }
}

/** Missing or broken for a line: needed − returned (never below 0). Returned = the latest packed_back count, or 0. */
export function missingFor(needed: number, returned: number | null | undefined): number {
  return Math.max(0, needed - (returned ?? 0))
}

/**
 * Consumables (ziplock bags, patches, free socks) are used up at events: they are
 * checked on all three stages, but a short return is never a loss. Returns null for them.
 */
export function missingForKind(kind: PartKind, needed: number, returned: number | null | undefined): number | null {
  if (kind !== 'equipment') return null
  return missingFor(needed, returned)
}

/** Outstanding loss to confirm: needed − returned − already confirmed. Consumables never have one. */
export function outstandingFor(kind: PartKind, needed: number, returned: number | null | undefined, confirmed: number): number {
  if (kind !== 'equipment' || returned === null || returned === undefined) return 0
  return Math.max(0, needed - returned - confirmed)
}

export interface SnapshotLine {
  part_id: string
  name: string
  needed: number
}

export interface LayoutChangeSet {
  added: string[]
  removed: string[]
  changed: string[]
}

/** Lines added, removed or changed between two parts lists (the one the stage started on, and now). */
export function diffPartsLines(before: SnapshotLine[], after: SnapshotLine[]): LayoutChangeSet {
  const a = new Map(before.map((l) => [l.part_id, l]))
  const b = new Map(after.map((l) => [l.part_id, l]))
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const l of after) {
    const old = a.get(l.part_id)
    if (!old) added.push(`${l.name} ×${l.needed}`)
    else if (old.needed !== l.needed) changed.push(`${l.name}: ${old.needed} → ${l.needed}`)
  }
  for (const l of before) {
    if (!b.has(l.part_id)) removed.push(`${l.name} (was ${l.needed})`)
  }
  return { added, removed, changed }
}

export function changeCount(c: LayoutChangeSet): number {
  return c.added.length + c.removed.length + c.changed.length
}

/**
 * The stage's layout note:
 *  - 'changed'  : the layout was saved after the stage started and the lines differ
 *  - 'saved'    : it was saved after the stage started, but the lines are the same
 *  - 'same'     : no layout save since the stage started
 */
export function layoutNote(startedVersion: number, currentVersion: number, changes: LayoutChangeSet): 'changed' | 'saved' | 'same' {
  if (currentVersion <= startedVersion) return 'same'
  return changeCount(changes) > 0 ? 'changed' : 'saved'
}
