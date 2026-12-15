// Event Layout Builder — shape of the admin layout page data (GET /api/events/[id]/layout).
// Types only: safe to import from client components.
import type { LayoutOutputs } from './outputs'
import type { FixtureDef, FixtureStyle, HookType, HooksPerBoard, LayoutContent } from './types'
import type { PartsList } from './parts-list'
import type { PartVariant, PartDef } from './parts'
import type { HookPairs } from './hooks'
import type { ChecklistView } from './pack-server'
import type { PackStage } from './pack'
import type { EventSize } from './event-size'

export interface ChangeLine {
  /** The layout version the line belongs to; null for an event size change (no layout version). */
  version_no: number | null
  description: string
  after_final: boolean
  reason: string | null
  changed_at: string
  changed_by_name: string | null
}

export interface VersionRow {
  version_no: number
  change_count: number
  after_final: boolean
  reason: string | null
  created_at: string
  created_by_name: string | null
}

export interface ColourOption {
  id: string
  sku: string
  name: string
  image_url: string | null
  category: string
}

export interface AdminLayoutView {
  event: { id: string; name: string; start_date: string; end_date: string | null; status: 'active' | 'closed'; event_size: EventSize }
  today: string
  status: 'draft' | 'final'
  /** Who marked the layout final, and when (ISO). null = Draft. */
  final: { at: string; by_name: string | null } | null
  /** Yellow "mark it final" note from 1 day before the start until the last day, while Draft. */
  final_reminder: 'tomorrow' | 'started' | null
  layout: { version: number; content: LayoutContent; updated_at: string | null; updated_by_name: string | null }
  fixtures: FixtureDef[]
  colours: ColourOption[]
  outputs: LayoutOutputs
  backup: { event_days: number; past_event_days: number; multiplier: number; has_history: boolean }
  share: { token: string | null }
  versions: VersionRow[]
  changes: ChangeLine[]
  changes_after_final: ChangeLine[]
  /** Parts library (owned quantities included). Admin view only. */
  parts: (Pick<PartDef, 'id' | 'name' | 'photo_url' | 'notes' | 'active'> & { size_variant: PartVariant; qty_owned: number })[]
  /** Parts list for the layout: needed per part, owned, short. */
  parts_list: PartsList
  hook_pairs: HookPairs
  /** Packing checklist: three stages, lines with counts, losses, history. */
  checklist: ChecklistView
  /** Packing photos per stage (pack-out / pack-back). */
  photo_counts: { out: number; back: number }
}

/** A part's name and recipe line as the 3D and share views use them. */
export interface PublicRecipeLine {
  part_id: string
  part_name: string
  qty: number
  role: 'stand' | 'pegboard' | 'other'
  optional: boolean
}

/** Public share page data (GET /api/layout-view/[token]). No internal notes, no names. */
export interface PublicLayoutView {
  event: { name: string; start_date: string; end_date: string | null; event_size: EventSize }
  status: 'draft' | 'final'
  /** When it was marked final (ISO), or null while Draft. */
  final_at: string | null
  version: number
  updated_at: string
  content: LayoutContent
  fixtures: { id: string; name: string; width: number; depth: number; unit: FixtureDef['unit']; height: number | null; color: string | null; photo_url: string | null; display_capacity: number; style: FixtureStyle; top_image_url: string | null; recipe: PublicRecipeLine[] }[]
  colours: ColourOption[]
  outputs: LayoutOutputs
  changes_after_final: { version_no: number | null; description: string; reason: string | null; changed_at: string }[]
  parts: { id: string; name: string }[]
  hooks: { perBoard: HooksPerBoard; type: HookType }
  /** Pairs per hook (settings), for the 3D view's hook placement. */
  hook_pairs: HookPairs
  parts_list: {
    lines: { part_id: string; name: string; size_variant: PartVariant; needed: number }[]
    hook_notes: { fixture: string; panels: number; per_board: number; hook_type: HookType; hooks: number; part: string; text: string }[]
    stand_runs: { text: string }[]
  }
  /** Checklist for the share page: counts and progress only (no owned stock, no names of who typed). */
  checklist: Omit<ChecklistView, 'history' | 'losses'> & { losses: { confirmed: never[]; outstanding_lines: 0; outstanding_qty: 0 }; history: never[] }
  photo_counts: { out: number; back: number }
  /** Stage keys, for the share page's buttons. */
  stage_keys: PackStage[]
}
