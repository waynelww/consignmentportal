// Customer service (email): shared types and constants. See docs/OPERATOR_HANDBOOK.md,
// "Customer service (email)". Customer data in these rows is admin/ops only (service role).

export const CS_MAILBOX = 'info@xocks.co'
export const SIGN_OFF = '— Xocks Team'

export const CS_STATUSES = ['new', 'draft_ready', 'needs_person', 'approved_draft_in_gmail', 'replied', 'done', 'not_cs'] as const
export type CsStatus = (typeof CS_STATUSES)[number]
export type CsLanguage = 'en' | 'ms' | 'zh'
export type SenderKind = 'person' | 'no_reply' | 'marketplace' | 'bulk' | 'self'
export type DraftKind = 'reply' | 'holding' | 'too_late' | 'address_update' | 'manual'
export type DraftStatus = 'ready' | 'blocked' | 'approved' | 'rejected' | 'superseded'

/** Tabs on /admin/cs and the statuses each shows. */
export const CS_TABS = {
  ready: { label: 'Ready to approve', statuses: ['draft_ready'] as CsStatus[] },
  person: { label: 'Needs person', statuses: ['needs_person', 'new'] as CsStatus[] },
  waiting: { label: 'Waiting on customer', statuses: ['approved_draft_in_gmail', 'replied'] as CsStatus[] },
  done: { label: 'Done', statuses: ['done'] as CsStatus[] },
  notcs: { label: 'Not CS', statuses: ['not_cs'] as CsStatus[] },
} as const
export type CsTab = keyof typeof CS_TABS

export const STATUS_LABELS: Record<CsStatus, string> = {
  new: 'New',
  draft_ready: 'Ready to approve',
  needs_person: 'Needs person',
  approved_draft_in_gmail: 'Draft in Gmail',
  replied: 'Replied',
  done: 'Done',
  not_cs: 'Not CS',
}

/** Gmail labels XCMS adds/removes. It never moves, archives or reads mail otherwise. */
export const CS_LABELS = {
  new: 'XCMS/New',
  draftReady: 'XCMS/Draft ready',
  needsPerson: 'XCMS/Needs person',
  done: 'XCMS/Done',
  notCs: 'XCMS/Not CS',
} as const
export type CsLabelKey = keyof typeof CS_LABELS

/** Topics that are about one order (the draft must name it, or ask for it). */
export const ORDER_TOPICS = new Set([
  'wrong_or_defective', 'missing_item', 'furry_after_wash', 'colour_different', 'change_design', 'return_refund',
  'where_is_my_order', 'not_shipped', 'change_address', 'cancel_order', 'delivered_not_received',
])

export interface CsConversation {
  id: string
  channel: 'email'
  gmail_thread_id: string
  subject: string | null
  customer_email: string | null
  customer_name: string | null
  order_tracking_id: string | null
  shopify_order_name: string | null
  order_candidates: string[]
  topic: string | null
  status: CsStatus
  language: CsLanguage
  is_angry: boolean
  asks_for_human: boolean
  needs_reason: string | null
  last_error: string | null
  sender_kind: SenderKind
  not_cs_reason: string | null
  promised_update_at: string | null
  assigned_to: string | null
  flexship_pending: boolean
  last_customer_at: string | null
  last_reply_at: string | null
  draft_missing_since: string | null
  overdue_alerted_at: string | null
  escalated_at: string | null
  created_at: string
  updated_at: string
}

export interface CsMessage {
  id: string
  conversation_id: string
  gmail_message_id: string
  rfc_message_id: string | null
  direction: 'in' | 'out'
  from_email: string | null
  from_name: string | null
  sent_at: string | null
  subject: string | null
  body_text: string | null
  has_attachments: boolean
  attachment_names: string[]
}

export interface DraftFact { label: string; value: string }
/**
 * Draft fact: the update time this draft means to give the customer (value = ISO). It becomes the
 * conversation's promised_update_at only when the draft is really sent and the sent text names it
 * (lib/cs/promise.ts). The page shows it as a day and time.
 */
export const PROMISE_FACT = 'Update time in this reply (counts once sent)'
export interface DraftAction {
  key: string
  label: string
  done?: boolean
  done_by?: string | null
  done_at?: string | null
  /** change_address: the new address, run on Approve (Shopify, then Flexship). */
  address?: NewAddress | null
}

export interface NewAddress {
  name: string
  phone: string
  address1: string
  address2: string
  city: string
  zip: string
  province: string
}

export interface CsDraft {
  id: string
  conversation_id: string
  version: number
  kind: DraftKind
  body: string
  topic: string | null
  sop_key: string | null
  facts: DraftFact[]
  actions: DraftAction[]
  checker_ok: boolean
  checker_reasons: string[]
  check_overridden: boolean
  status: DraftStatus
  gmail_draft_id: string | null
  edited: boolean
  approved_by: string | null
  approved_at: string | null
  reject_reason: string | null
  created_at: string
}

export interface CsSop {
  id: string
  key: string
  title: string
  when_to_use: string
  steps: string
  allowed_promises: string[]
  needs_person: boolean
  auto_send: boolean
  sort: number
  updated_at: string
}

export interface CsSettings {
  enabled: boolean
  sendMode: 'gmail_draft' | 'send'
  paused: boolean
  escalationEmails: string[]
  model: string
  firstReplyHours: number
  bank: { bankName: string; accountName: string; accountNo: string }
  /** Company WhatsApp / phone numbers a reply may contain. */
  companyPhones: string[]
}

export const CS_SETTING_KEYS = {
  enabled: 'cs_enabled',
  sendMode: 'cs_send_mode',
  paused: 'cs_paused',
  escalationEmails: 'cs_escalation_emails',
  model: 'cs_ai_model',
  firstReplyHours: 'cs_first_reply_hours',
} as const

export const DEFAULT_CS_MODEL = 'claude-sonnet-5-5'
