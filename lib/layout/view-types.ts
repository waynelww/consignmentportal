// Event Layout Builder — shape of the admin layout page data (GET /api/events/[id]/layout).
// Types only: safe to import from client components.
import type { LayoutOutputs } from './outputs'
import type { FixtureDef, LayoutContent } from './types'

export interface ChangeLine {
  version_no: number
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
  event: { id: string; name: string; start_date: string; end_date: string | null; status: 'active' | 'closed' }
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
}

/** Public share page data (GET /api/layout-view/[token]). No internal notes, no names. */
export interface PublicLayoutView {
  event: { name: string; start_date: string; end_date: string | null }
  status: 'draft' | 'final'
  /** When it was marked final (ISO), or null while Draft. */
  final_at: string | null
  version: number
  updated_at: string
  content: LayoutContent
  fixtures: { id: string; name: string; width: number; depth: number; unit: FixtureDef['unit']; height: number | null; color: string | null; photo_url: string | null; display_capacity: number }[]
  colours: ColourOption[]
  outputs: LayoutOutputs
  changes_after_final: { version_no: number; description: string; reason: string | null; changed_at: string }[]
}
