// Per-topic quality over the last 14 days, to decide which topics can go on Auto.
//   approved unchanged % · edited % · rejected % · blocked %
//   "Ready for auto": ≥ 20 decided drafts, ≥ 95 % approved unchanged, 0 blocked in the last 7 days.
import type { SupabaseClient } from '@supabase/supabase-js'

export const AUTO_MIN_DRAFTS = 20
export const AUTO_MIN_UNCHANGED = 0.95

export interface TopicStats {
  topic: string
  drafts: number
  decided: number
  unchanged: number
  edited: number
  rejected: number
  blocked: number
  blocked7d: number
  autoSent: number
  unchangedPct: number
  editedPct: number
  rejectedPct: number
  blockedPct: number
  readyForAuto: boolean
  whyNot: string | null
}

interface Row { topic: string | null; kind: string; status: string; edited: boolean; checker_ok: boolean; created_at: string }

export function topicStats(rows: Row[], autoSent: Record<string, number>, now: Date): TopicStats[] {
  const since7 = now.getTime() - 7 * 86400_000
  const by = new Map<string, Row[]>()
  for (const r of rows) {
    if (r.kind === 'manual') continue
    const k = r.topic ?? 'other'
    by.set(k, [...(by.get(k) ?? []), r])
  }
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0)
  return [...by.entries()].map(([topic, list]) => {
    const approved = list.filter((r) => r.status === 'approved')
    const unchanged = approved.filter((r) => !r.edited).length
    const edited = approved.length - unchanged
    const rejected = list.filter((r) => r.status === 'rejected').length
    const decided = approved.length + rejected
    const blocked = list.filter((r) => !r.checker_ok).length
    const blocked7d = list.filter((r) => !r.checker_ok && Date.parse(r.created_at) >= since7).length
    const ready = decided >= AUTO_MIN_DRAFTS && decided > 0 && unchanged / decided >= AUTO_MIN_UNCHANGED && blocked7d === 0
    const whyNot = ready ? null
      : decided < AUTO_MIN_DRAFTS ? `${decided}/${AUTO_MIN_DRAFTS} drafts decided`
      : unchanged / decided < AUTO_MIN_UNCHANGED ? `${pct(unchanged, decided)}% approved unchanged (needs 95%)`
      : `${blocked7d} blocked in the last 7 days`
    return {
      topic, drafts: list.length, decided, unchanged, edited, rejected, blocked, blocked7d, autoSent: autoSent[topic] ?? 0,
      unchangedPct: pct(unchanged, decided), editedPct: pct(edited, decided), rejectedPct: pct(rejected, decided), blockedPct: pct(blocked, list.length),
      readyForAuto: ready, whyNot,
    }
  }).sort((a, b) => b.drafts - a.drafts)
}

export async function loadTopicStats(db: SupabaseClient, now = new Date()): Promise<TopicStats[]> {
  const since = new Date(now.getTime() - 14 * 86400_000).toISOString()
  const { data } = await db.from('cs_drafts').select('topic, kind, status, edited, checker_ok, created_at').gte('created_at', since).limit(5000)
  const { data: sent } = await db.from('cs_events').select('conversation_id').eq('kind', 'auto_sent').gte('at', since).limit(5000)
  const autoSent: Record<string, number> = {}
  const ids = [...new Set((sent ?? []).map((r) => r.conversation_id as string).filter(Boolean))]
  if (ids.length) {
    const { data: convs } = await db.from('cs_conversations').select('id, topic').in('id', ids)
    const topicOf = new Map((convs ?? []).map((c) => [c.id as string, (c.topic as string) ?? 'other']))
    for (const r of sent ?? []) {
      const t = topicOf.get(r.conversation_id as string) ?? 'other'
      autoSent[t] = (autoSent[t] ?? 0) + 1
    }
  }
  return topicStats((data ?? []) as Row[], autoSent, now)
}
