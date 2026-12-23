// The AI calls for customer service: classify, draft, check. Anthropic SDK, model from
// settings cs_ai_model. Structured outputs (output_config.format json_schema); stop_reason is
// checked before the output is read. One app-level retry; errors surface as AiError with a short
// reason (never email text). Injectable (CsAi) so tests run on a mock.
import Anthropic from '@anthropic-ai/sdk'
import { ACK_SYSTEM, CHECKER_SYSTEM, CLASSIFIER_SYSTEM, FIXED_RULES, GATE_SYSTEM, LANGUAGE_NAMES } from './prompts'
import type { CsLanguage, DraftFact, NewAddress } from './types'

export class AiError extends Error {}

export interface ClassifyInput {
  topics: { key: string; title: string; when_to_use: string }[]
  subject: string
  conversation: string
}
export interface ClassifyResult {
  topic: string
  language: CsLanguage
  is_angry: boolean
  asks_for_human: boolean
  confidence: 'high' | 'medium' | 'low'
  order_numbers: string[]
  summary: string
  /** The customer's full name as they write it in the email ("this is Aina Rahman", a signature); null if none. */
  customer_full_name?: string | null
  /** Not from a retail customer: an automated report/notification, internal or business mail. */
  not_customer?: boolean
}

export interface DraftResult {
  body: string
  facts: DraftFact[]
  actions: { key: string; label: string }[]
  promised_update_at: string | null
  needs_person: boolean
  needs_person_reason: string | null
  address: NewAddress | null
  missing_address_fields: string[]
}

export interface CheckInput {
  body: string
  language: CsLanguage
  orderName: string | null
  allowedPromises: string[]
  allowedDates: string[]
  /** Facts the reply may state (firm update time, SOP facts, tracking, carrier): never new promises/dates. */
  allowedFacts?: string[]
  /** Lines always accepted (e.g. "I'll always be here until this is sorted." while the issue is open). */
  allowedLines?: string[]
  conversation: string
}
export interface CheckResult { ok: boolean; reasons: string[] }

/** The email gate: is this a customer-service enquiry that needs our reply? */
export interface RelevanceInput { subject: string; text: string }
export interface RelevanceResult { decision: 'import' | 'skip' | 'unsure'; note: string }

/** The cheap model for the email gate (a short prompt per new thread). */
export const CS_GATE_MODEL = 'claude-haiku-5-5'
/** How much of the newest customer message the gate reads. */
export const GATE_TEXT_CHARS = 1500

/** Is a customer message ONLY an acknowledgement ("thanks", "ok noted")? Cheap model. */
export interface AckAiInput { text: string }
export interface AckAiResult { answer: 'ack_only' | 'needs_reply' }

export interface CsAi {
  relevance(p: RelevanceInput): Promise<RelevanceResult>
  ack(p: AckAiInput): Promise<AckAiResult>
  classify(p: ClassifyInput): Promise<ClassifyResult>
  draft(prompt: string): Promise<DraftResult>
  check(p: CheckInput): Promise<CheckResult>
}

const nullable = (type: string) => ({ type: [type, 'null'] })

const CLASSIFY_SCHEMA = (topics: string[]) => ({
  type: 'object',
  additionalProperties: false,
  required: ['topic', 'language', 'is_angry', 'asks_for_human', 'confidence', 'order_numbers', 'summary', 'customer_full_name', 'not_customer'],
  properties: {
    topic: { type: 'string', enum: [...topics, 'other'] },
    language: { type: 'string', enum: ['en', 'ms', 'zh'] },
    is_angry: { type: 'boolean' },
    asks_for_human: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    order_numbers: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
    customer_full_name: nullable('string'),
    not_customer: { type: 'boolean' },
  },
})

const ADDRESS_SCHEMA = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['name', 'phone', 'address1', 'address2', 'city', 'zip', 'province'],
  properties: {
    name: { type: 'string' }, phone: { type: 'string' }, address1: { type: 'string' }, address2: { type: 'string' },
    city: { type: 'string' }, zip: { type: 'string' }, province: { type: 'string' },
  },
}

const DRAFT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['body', 'facts', 'actions', 'promised_update_at', 'needs_person', 'needs_person_reason', 'address', 'missing_address_fields'],
  properties: {
    body: { type: 'string' },
    facts: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['label', 'value'], properties: { label: { type: 'string' }, value: { type: 'string' } } },
    },
    actions: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['key', 'label'], properties: { key: { type: 'string' }, label: { type: 'string' } } },
    },
    promised_update_at: nullable('string'),
    needs_person: { type: 'boolean' },
    needs_person_reason: nullable('string'),
    address: ADDRESS_SCHEMA,
    missing_address_fields: { type: 'array', items: { type: 'string' } },
  },
}

const RELEVANCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['decision', 'note'],
  properties: { decision: { type: 'string', enum: ['import', 'skip', 'unsure'] }, note: { type: 'string' } },
}

const ACK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer'],
  properties: { answer: { type: 'string', enum: ['ack_only', 'needs_reply'] } },
}

const CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'reasons'],
  properties: { ok: { type: 'boolean' }, reasons: { type: 'array', items: { type: 'string' } } },
}

function client(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) throw new AiError('ANTHROPIC_API_KEY is not set in Vercel')
  // maxRetries 0: the app retries once itself, so a failure surfaces quickly with its reason.
  return new Anthropic({ maxRetries: 0, timeout: 50_000 })
}

function shortReason(e: unknown): string {
  if (e instanceof AiError) return e.message
  if (e instanceof Anthropic.APIError) return `Anthropic ${e.status ?? ''} ${e.message}`.replace(/\s+/g, ' ').slice(0, 160)
  return (e instanceof Error ? e.message : String(e)).slice(0, 160)
}

async function structured<T>(model: string, system: string, user: string, schema: object, maxTokens: number): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await client().messages.create({
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: user }],
        output_config: { format: { type: 'json_schema', schema: schema as Record<string, unknown> }, effort: 'low' },
      })
      const stop = res.stop_reason as string | null
      if (stop === 'refusal') throw new AiError('the model declined this email')
      if (stop === 'max_tokens') throw new AiError('the reply ran too long')
      if (stop === 'schema_enforcement_failed') throw new AiError('the model output did not match the format')
      const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('')
      try {
        return JSON.parse(text) as T
      } catch {
        throw new AiError('the model output was not valid JSON')
      }
    } catch (e) {
      last = e
      // A configuration problem won't fix itself on a retry.
      if (e instanceof AiError && /ANTHROPIC_API_KEY/.test(e.message)) break
      if (e instanceof Anthropic.APIError && (e.status === 400 || e.status === 401 || e.status === 403 || e.status === 404)) break
    }
  }
  throw new AiError(shortReason(last))
}

export function anthropicAi(model: string): CsAi {
  return {
    relevance: async (p) =>
      structured<RelevanceResult>(
        CS_GATE_MODEL,
        GATE_SYSTEM,
        `SUBJECT: ${p.subject.slice(0, 200)}\n\nNEWEST MESSAGE (first ${GATE_TEXT_CHARS} characters):\n${p.text.slice(0, GATE_TEXT_CHARS)}`,
        RELEVANCE_SCHEMA,
        1000,
      ),
    ack: async (p) =>
      structured<AckAiResult>(CS_GATE_MODEL, ACK_SYSTEM, `CUSTOMER MESSAGE (quoted history and signature removed):\n${p.text.slice(0, 600)}`, ACK_SCHEMA, 200),
    classify: async (p) => {
      const topics = p.topics.map((t) => `- ${t.key}: ${t.title} — ${t.when_to_use}`).join('\n')
      const r = await structured<ClassifyResult>(
        model,
        CLASSIFIER_SYSTEM,
        `TOPICS:\n${topics}\n- other: anything else, or unsure\n\nSUBJECT: ${p.subject}\n\nCONVERSATION (newest last):\n${p.conversation}`,
        CLASSIFY_SCHEMA(p.topics.map((t) => t.key).filter((k) => k !== 'other')),
        800,
      )
      return r
    },
    draft: async (prompt) => {
      const r = await structured<DraftResult>(model, FIXED_RULES, prompt, DRAFT_SCHEMA, 3000)
      if (!r.body?.trim()) throw new AiError('the model returned an empty reply')
      return r
    },
    check: async (p) =>
      structured<CheckResult>(
        model,
        CHECKER_SYSTEM,
        [
          `EXPECTED LANGUAGE: ${LANGUAGE_NAMES[p.language]}`,
          `ORDER NUMBER: ${p.orderName ?? 'unknown (the reply should ask for it if it is about an order, and must not name any order number)'}`,
          `ALLOWED PROMISES: ${p.allowedPromises.join('; ') || '(none)'}`,
          `ALLOWED DATES: ${p.allowedDates.join(' | ')}`,
          `ALLOWED FACTS (never block for these):\n${(p.allowedFacts ?? []).map((f) => `- ${f}`).join('\n') || '(none)'}`,
          `ALLOWED LINES (never block for these): ${(p.allowedLines ?? []).map((l) => `"${l}"`).join(' ') || '(none)'}`,
          `CONVERSATION:\n${p.conversation}`,
          `DRAFT TO CHECK:\n${p.body}`,
        ].join('\n\n'),
        CHECK_SCHEMA,
        800,
      ),
  }
}
