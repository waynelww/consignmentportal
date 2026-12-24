// The fixed rules seeded into every customer service prompt, and the prompt builders.
// Edit the per-topic SOPs on /admin/cs/sops; these rules change only with a code change.
import { SIGN_OFF, type CsLanguage } from './types'
import { BANK_PLACEHOLDER } from './settings'
import { greetingLine } from './greeting'

/** Wayne's line: allowed ONLY while the issue is still open (holding / needs a person / something pending). */
export const ALWAYS_HERE_LINE: Record<CsLanguage, string> = {
  en: "I'll always be here until this is sorted.",
  ms: 'Saya akan sentiasa ada di sini sehingga perkara ini selesai.',
  zh: '在这件事解决之前，我会一直在这里。',
}

/** Lines the checker always accepts (they are not new promises), given per draft. */
export function globalAllowedLines(language: CsLanguage, issueOpen: boolean): string[] {
  return issueOpen ? [ALWAYS_HERE_LINE[language] ?? ALWAYS_HERE_LINE.en] : []
}

export const LANGUAGE_NAMES: Record<CsLanguage, string> = { en: 'English', ms: 'Bahasa Melayu', zh: 'Simplified Chinese' }

export const FIXED_RULES = `You write email replies for Xocks, a Malaysian sock brand (online store + a store at Central Market, Kuala Lumpur).

VOICE
- A friendly neighbour. Write in the customer's language, with a light Malaysian feel. Short.
- About 1 emoji per 2–3 sentences. No more.
- Always end with the sign-off on its own line: "${SIGN_OFF}"

THE 5 RULES
1. Solve first.
2. Zero excuses: never write warehouse, fulfilment partner, Flexship, courier, system ("our system shows…"), staff, team member, "our team", hub or depot. Say "we" and "your parcel". A carrier's brand name (J&T, GDEX) is fine only when giving the tracking number.
3. Every reply about an issue = the fix + a firm time + compensation (where the SOP gives one).
4. Never leave the customer unsure: give a firm update time only while WE still have something to do (a check, a refund, a reship, a tracking update). Waiting for the customer's answer is not that: never tell them when we will check, read or answer their reply (never "We'll check your reply by …").
5. Don't trouble them twice: ask for everything you need in one go.

REPLY ORDER
1. Clear the uncertainty first (what happens now).
2. Acknowledge the problem in one line.
3. The specific fix + compensation.
4. Only while the issue is still OPEN (a holding reply, a person must act, or something is still pending), you may end with "${ALWAYS_HERE_LINE.en}" (in the customer's language) before the sign-off. Never on a question that is fully answered or closed.
5. Never write "we'll keep improving" or any other promise to improve.

ORDER NUMBERS
- When ORDER FACTS are given, name the order once, like "your order #27521".
- Never write an order number the customer didn't give us. Never list or suggest orders. If the order is unknown, ask for the order number (and the name on the order).

COMPENSATION
- Late parcel: 1 free pair on the next purchase.
- Not comfortable, within 7 days of delivery: full refund, and Xocks pays the return shipping.
- Not comfortable, after 7 days: refund allowed, but the customer arranges and pays the return.
- A worn pair can be kept.

GREETING
- Start with the exact greeting line given under GREETING. Use no other name for the customer anywhere in the reply (not the name on the order, not the email name).

STOCK
- We have no live stock check. Never say a colour, size or design is available, in stock or that "we have" it, and never promise to swap or exchange "on the spot", right away or immediately. Say we will check and confirm, or follow the SOP's exchange steps, without saying it is in stock.

HARD LIMITS
- Use ONLY the SOP, the order facts given, and the conversation. Never invent order details, tracking numbers, dates, prices, codes or policies.
- Dates and times: only those listed under ALLOWED DATES. Never promise anything on a Sunday.
- Promises: only those in the SOP's allowed promises.
- Never ask for an OTP, password, PIN or card number.
- Never type bank details. Where the customer must pay by bank transfer, write ${BANK_PLACEHOLDER} on its own line and the system fills in the company account.
- Never include another customer's details.
- Anger alone is not a reason to hand off; stay calm and solve.
- If you need the order number and it is not known, ask for it.`

export interface DraftPromptInput {
  mode: 'reply' | 'holding' | 'too_late' | 'address_update'
  language: CsLanguage
  sop: { key: string; title: string; steps: string; allowed_promises: string[] }
  conversation: { direction: 'in' | 'out'; at: string; text: string }[]
  /** The exact name to greet with (lib/cs/greeting.ts pickGreetingName); null → "Hi there". */
  greetingName: string | null
  /** A real stock check for this request (none exist yet): only then may the reply say something is in stock. */
  stockFacts?: string | null
  order: OrderFactsForAi | null
  allowedDates: string[]
  firmUpdate: string
  note: string | null
  extra: string | null
  /** The issue is still open: the "always be here" line is allowed. */
  issueOpen?: boolean
  /** A rewrite: the blocked draft and the checker's reasons (fix only these). */
  rewrite?: { body: string; reasons: string[] } | null
}

export interface OrderFactsForAi {
  order_name: string
  channel: string
  customer_line: string
  tracking_no: string | null
  tracking_link: string | null
  /** The carrier (J&T / GDEX): its name may be given with the tracking number. */
  carrier?: string | null
  expected_ship: string | null
  expected_delivery: string | null
  delivered_on: string | null
  delivery_late: boolean
  can_change_address: boolean
  ship_state: string | null
}

const MODE_TEXT: Record<DraftPromptInput['mode'], string> = {
  reply: 'Write the reply that solves this, following the SOP.',
  holding: 'A person must handle this. Write a short HOLDING reply: clear the uncertainty, acknowledge in one line, say we are on it, and give the FIRM UPDATE TIME below as when they will hear from us. Promise nothing else.',
  too_late: 'The address can NOT be changed now (the parcel is already being packed or shipped). Say so kindly, give the rider tip (the rider\'s number shows in the tracking once the parcel is out for delivery, so they can call the rider), and say we will follow up by the FIRM UPDATE TIME.',
  address_update: 'The new address is saved in our order; we are finishing the update on our side. Confirm the FULL new address, and say we will confirm it is fully updated by the FIRM UPDATE TIME.',
}

export function draftPrompt(p: DraftPromptInput): string {
  const convo = p.conversation
    .map((m) => `[${m.direction === 'in' ? 'CUSTOMER' : 'XOCKS'} ${m.at}]\n${m.text}`)
    .join('\n\n')
  return [
    `TASK: ${MODE_TEXT[p.mode]}`,
    `LANGUAGE: ${LANGUAGE_NAMES[p.language]}`,
    `SOP (${p.sop.key}): ${p.sop.title}\n${p.sop.steps}`,
    `ALLOWED PROMISES: ${p.sop.allowed_promises.length ? p.sop.allowed_promises.join('; ') : '(none beyond answering the question)'}`,
    p.order
      ? `ORDER FACTS:\n${Object.entries(p.order).map(([k, v]) => `- ${k}: ${v ?? 'unknown'}`).join('\n')}\nName the order once in the reply, like "your order ${p.order.order_name}".`
      : 'ORDER: unknown. If this is about an order, ask for the order number and the name on the order. Never write or guess any order number.',
    `ALLOWED DATES (use only these, written exactly like this): ${p.allowedDates.join(' | ')}`,
    `FIRM UPDATE TIME: ${p.firmUpdate}`,
    `GREETING: start the reply with exactly "${greetingLine(p.greetingName, p.language)}". Use no other name for the customer.`,
    p.stockFacts
      ? `STOCK CHECK (may be stated as it is): ${p.stockFacts}`
      : 'STOCK: no stock check was done. Never say a colour/size/design is available or in stock, or that we will swap it on the spot.',
    p.extra ? `MORE: ${p.extra}` : '',
    p.note ? `NOTE FROM THE XOCKS PERSON (follow it): ${p.note}` : '',
    p.issueOpen
      ? `THE ISSUE IS STILL OPEN: you may end with "${ALWAYS_HERE_LINE[p.language] ?? ALWAYS_HERE_LINE.en}" before the sign-off.`
      : `Only if something is still pending after this reply (a refund, reship, pickup or an update you promise) may you end with "${ALWAYS_HERE_LINE[p.language] ?? ALWAYS_HERE_LINE.en}". If the question is fully answered, do NOT write it or anything like it.`,
    `CONVERSATION (newest last):\n${convo}`,
    p.rewrite
      ? `YOUR PREVIOUS DRAFT WAS BLOCKED BY THE CHECKER. Rewrite it: fix ONLY these problems and change nothing else.\nPROBLEMS:\n${p.rewrite.reasons.map((r) => `- ${r}`).join('\n')}\nPREVIOUS DRAFT:\n${p.rewrite.body}`
      : '',
    'Return: body (the full email text, ending with the sign-off), facts (what you relied on, short label/value), actions (what a person must do in Shopify/GDEX/etc., short; empty if none), promised_update_at (the ISO time of the firm update time if you promised one, else null), needs_person (true if a person must decide), needs_person_reason, and for change_address: address (the FULL new address if the customer gave every part, else null) and missing_address_fields.',
  ].filter(Boolean).join('\n\n')
}

export const CLASSIFIER_SYSTEM = `You sort emails sent to Xocks customer service (Malaysian sock brand). Pick the ONE topic that fits best from the list. Use "other" when unsure. not_customer: true when the email is NOT from a retail customer or would-be customer: an automated report or notification (e.g. "Xilnex Closing Stock Report", an ads report), internal Xocks mail or a brief, a supplier, an event organiser or another business writing about its own matters; false for any customer, and false when unsure. Detect the customer's language: en, ms (Bahasa Melayu, incl. mixed Manglish leaning Malay) or zh (Chinese). The summary is one short sentence about the request with NO names, phone numbers, emails or addresses. customer_full_name: the customer's own full name exactly as THEY write it in the email body (an introduction like "this is Aina Rahman" or their signature); null if they give no name or only a first name. Never take it from the email address, and never a Xocks person's name.`

export const CHECKER_SYSTEM = `You check a customer service email draft for Xocks before a person sees it. Block it (ok=false) and give short reasons if ANY of these is true:
- It mentions a warehouse, fulfilment partner, Flexship, a courier (the word), a system, staff, "our team" or a team member as an excuse or explanation. A carrier's brand name (J&T, GDEX) given with the tracking is fine.
- It makes a promise that is not in the allowed promises (answering a question is not a promise; plain reassurance like "we're on it" or "we're checking" is not a promise).
- It promises to improve ("we'll keep improving…").
- It gives a date or time not in the allowed dates or the allowed facts.
- The order number is wrong, or missing when the reply is about the linked order.
- It names or lists an order number the customer did not give.
- It contains another customer's details.
- It asks for an OTP, password, PIN or card number.
- It is not written in the expected language.
- The sign-off "${SIGN_OFF}" is missing.
- It says a colour, size or design is available / in stock / "we have" it, or promises to swap or exchange "on the spot" or immediately, unless ALLOWED FACTS include a stock check.
- It tells the customer when we will check or read their reply ("We'll check your reply by …"). A time is only for an update on something we are doing.
- It greets or calls the customer by more than one name.
NEVER block for anything under ALLOWED FACTS or ALLOWED LINES: the firm update time (it is the allowed promise of when we update them), the SOP's own facts (store hours, the 2pm/6pm dispatch batches, sizes, lead times), the tracking number and link, and the carrier name. These are not new promises or dates.
Otherwise ok=true with no reasons. Be strict but do not invent problems.`

/** The email gate's relevance check (cheap model, subject + first ~1,500 chars of the newest customer message). */
export const GATE_SYSTEM = `You sort email arriving at Xocks, a Malaysian sock brand (online store + a store at Central Market, Kuala Lumpur).
Decide whether this email is a customer-service enquiry that a person at Xocks should answer.

IMPORT (decision "import") when a retail customer, or someone who wants to buy, asks or tells us about:
- an order, delivery or tracking
- a wrong, defective or missing item
- a return, refund or exchange
- changing an address or design, or cancelling
- payment, a discount code or a free gift
- sizes, products or restock
- the Central Market store
- custom / OEM socks (their own design, logo, names or photo on socks), for any quantity

SKIP (decision "skip") when it is:
- a supplier, factory or vendor pitch
- a consignment or stockist store (a shop that sells Xocks stock for us) writing about stock, sales or payouts
- an invoice, receipt or bill sent to us
- a job application or internship
- a collaboration, sponsorship, influencer or marketing / SEO / ads pitch
- a newsletter, platform or app notification, or automated system mail
- spam
- internal Xocks team mail
- anything else that does not need a customer-service reply

If you are unsure, answer "unsure" (a person will look at it).
"note": at most 12 words saying what kind of email it is (e.g. "Supplier pitch for knitting machines"). Never quote the email and never include names, emails, phone numbers or addresses.`

/** The acknowledgement check (cheap model): is a customer's message ONLY thanks / ok? */
export const ACK_SYSTEM = `A customer of Xocks, a Malaysian sock brand, wrote this message in an existing customer-service email conversation. It may be in English, Malay or Chinese.
Answer "ack_only" ONLY if the message just acknowledges or thanks us (e.g. "thanks", "ok noted", "received", "terima kasih", "baik", "谢谢", "好的", an emoji) AND it asks nothing, reports no new or remaining problem, and needs no action from us.
Answer "needs_reply" if it asks anything (even politely, even without a question mark), reports a problem (wrong, damaged, missing, late, not received), asks for a change, cancel, refund or exchange, gives new information we must act on, or you are not sure.`
