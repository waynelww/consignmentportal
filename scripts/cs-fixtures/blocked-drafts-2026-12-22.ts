// The 16 AI drafts the checker blocked in production on 22–23 Dec 2026 (12 blocked + 4 superseded),
// ANONYMISED: customer / sender names, order numbers, the file name and the bank block are replaced.
// Order numbers are fake (#900xx). "{{BANK}}" is filled with the company bank block from Settings.
// Used by scripts/test-cs-fixtures.ts.
import type { CsLanguage as Language } from '../../lib/cs/types'
type TopicKey = string

export interface BlockedFixture {
  id: string
  topic: TopicKey
  language: Language
  kind: 'holding' | 'reply'
  /** Automated / non-customer sender (the classifier now sends these to Not CS: no draft at all). */
  automated: boolean
  /** The order linked at the time (fake number), or null. */
  orderName: string | null
  /** Order numbers the customer gave (subject / body), fake. */
  customerOrders: string[]
  /** The firm update time the prompt gave (MYT, as an instant). */
  firm: string
  /** SOP text for the topic that the reply may quote (store hours etc.), plus order-status dates. */
  sop: string
  /** The promises that topic's SOP allowed in prod (prod's code check passed these). */
  allowedPromises?: string[]
  body: string
  /** The reasons prod gave (code + AI check), for the report. */
  prodReasons: string[]
}

const IMPROVE_EN = 'We\'ll keep improving how we handle things like this.'
const ALWAYS_OLD = 'I\'ll always be here until this issue is solved.'
const SOP_STORE = 'Exchange at our Central Market store in Kuala Lumpur, open 10am–10pm daily, including public holidays.'
const FIRM = '2026-12-23T05:00:00Z' // Wed 23 Dec, 1pm MYT
const FIRM_3PM = '2026-12-23T07:00:00Z' // Wed 23 Dec, 3pm MYT
const SIGN = '— Xocks Team'

const report = (n: number, extra: string) => `Hi Reports,\n\n${extra}\n\n${n % 2 ? IMPROVE_EN : 'We\'ll keep improving how we handle emails like this.'}\n\n${ALWAYS_OLD}\n\n${SIGN}`

export const BLOCKED_FIXTURES: BlockedFixture[] = [
  { id: 'stock-report-1', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: report(1, 'Thanks for your email. We\'ve received it and we\'re on it. You\'ll hear from us by Wed 23 Dec, 1pm. 😊\n\nWe got what looks like an automated Closing Stock Report with an Excel attachment, and a person needs to look at it. If this is about a specific order, please send us the order number now so we don\'t have to ask you twice.'),
    prodReasons: ['AI check: promises not allowed ("keep improving", "always be here")'] },
  { id: 'ads-report', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: `Hi Gus,\n\nYou'll hear from us by Wed 23 Dec, 1pm. 😊\n\nThanks for sending in the ads report. We've got it and we're on it.\n\nSo we can point this to the right place, could you tell us which order this is about? Your recent orders are #90101, #90102, #90103, #90104, #90105, #90106, #90107 and #90108. If it isn't about an order, just let us know and we'll sort it from there.\n\n${IMPROVE_EN}\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['AI check: promises not allowed', 'AI check: lists order numbers the customer did not give'] },
  { id: 'shoot-brief', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: `Hi Gus,\n\nYou'll hear from us by Wed 23 Dec, 1pm. We've got your message and we're on it. 🙌\n\nThis looks like an internal creative brief rather than an order question, so we want to be sure we handle it properly. If it's about one of your orders, please tell us which one in your reply: #90101, #90102, #90103, #90104, #90105, #90106, #90107 or #90108.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['AI check: "always be here" not allowed', 'AI check: lists order numbers'] },
  { id: 'return-1', topic: 'return_refund', language: 'en', kind: 'reply', automated: false, orderName: '#90201', customerOrders: ['#90201'], firm: FIRM, sop: 'Delivered Wed 2 Dec.', allowedPromises: ['refund'],
    body: `Hi Alex,\n\nAll good, your return pickup is set for Mon 21/12 and the airway bill is already in your inbox (airway-bill.pdf). Just print it and pass it to your parents to hand over at pickup 🙂\n\nSorry that the return took a few rounds to arrange. Your socks were delivered on Wed 2 Dec, so this is past the 7-day window. Your refund is still fine, but the return courier cost is on your side. If you wore a pair, you're welcome to keep it. We'll keep improving how we handle returns.\n\nWe'll update you by Wed 23 Dec, 1pm.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['Mentions "courier"', 'Promises a pickup', 'Doesn\'t name the order', 'AI check: promises', 'AI check: date Mon 21/12'] },
  { id: 'stock-report-2', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: report(2, 'Thanks for your email. We\'ve received it, and you\'ll hear from us by Wed 23 Dec, 1pm. 😊\n\nThis looks like an automated Closing Stock Report rather than a customer enquiry, so we\'re having it checked to make sure it reaches the right place. If this is actually about an order, please send us your order number so we can look into it in one go.'),
    prodReasons: ['AI check: promises not allowed'] },
  { id: 'missing-item', topic: 'missing_item', language: 'en', kind: 'holding', automated: false, allowedPromises: ['pickup', 'free pair'], orderName: '#90301', customerOrders: ['#90301'], firm: FIRM, sop: '',
    body: `Hi Bea,\n\nThanks for your patience. Here's what happens now: we're checking your photos and the count, and you'll hear from us by Wed 23 Dec, 1pm with a clear answer on the pairs still owed to you. 🙏\n\nSorry that your parcel came with only 10 of the 12 pairs. We know that's frustrating, and we're on it.\n\nWe'll keep improving so this doesn't happen again.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['Doesn\'t name the order', 'AI check: promises', 'AI check: blocked the firm update time'] },
  { id: 'event-organiser', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: `Hi Finn,\n\nThanks for your email. We'll look at it and you'll hear from us by Wed 23 Dec, 1pm. 😊\n\nThis message looks like it may not be about a Xocks order, so could you let us know what you need from us? If it is about an order, please send us the order number so we can sort it out in one go.\n\nWe're sorry for any confusion, and we'll keep improving how we handle your messages.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['AI check: promises not allowed'] },
  { id: 'stock-report-3', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: report(3, 'Thanks for your email. A person on our side will look at this, and you\'ll hear from us by Wed 23 Dec, 1pm. 🙂\n\nWe received an automated Closing Stock Report with an attached spreadsheet, and we\'re on it. If this is about a specific order, please send us the order number now so we don\'t need to ask you again.'),
    prodReasons: ['AI check: promises not allowed', 'AI check: "we\'re on it" as a commitment'] },
  { id: 'delivered-not-received', topic: 'delivered_not_received', language: 'en', kind: 'holding', automated: false, orderName: '#90401', customerOrders: ['#90401'], firm: FIRM, sop: '',
    body: `Hi Cy,\n\nHere's what happens now: we're checking your order #90401 and you'll hear from us by Wed 23 Dec, 1pm. 📦\n\nSorry about this, we know it's frustrating when the order shows delivered but nothing has arrived, especially when you need it urgently.\n\nWe're on it and we are checking it. We'll keep improving so this doesn't happen again.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['AI check: promises not allowed'] },
  { id: 'change-design', topic: 'change_design', language: 'en', kind: 'reply', automated: false, orderName: '#90501', customerOrders: ['#90501'], firm: FIRM, sop: `${SOP_STORE} Delivered Sat 19 Dec.`, allowedPromises: ['pickup', 'reship'],
    body: `Hi Dina,\n\nGood news first: your order #90501 is already updated to black socks, so there's nothing more you need to do. 😊\n\nOne thing to flag: our system shows your parcel was delivered on Sat 19 Dec. If you received white socks and would like black instead, here's how we can sort it:\n\n1. Exchange at our Central Market store in Kuala Lumpur, open 10am–10pm daily, including public holidays. This is the easiest way.\n2. Since it's within 3 days of delivery, we can arrange a GDEX pickup and then reship the black pair. You pay RM5.30 by bank transfer and send us the proof before we reship:\n{{BANK}}\n\nIf you've already received black socks, just ignore this and enjoy them! 🧦\n\nJust reply with which option you prefer (and your payment proof if you choose the pickup), and we'll get back to you by Wed 23 Dec, 1pm.\n\nWe'll keep improving so changes like this are clearer next time.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['Mentions "system"', 'AI check: promises', 'AI check: store hours not allowed'] },
  { id: 'stock-report-4', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: report(1, 'Thanks for your email. We\'ve received it and we\'re on it. You\'ll hear from us by Wed 23 Dec, 1pm. 😊\n\nWe got the Closing Stock Report attachment, but the message looks like an automated report. If this is about a specific order, please send us the order number so we can check it properly in one go.'),
    prodReasons: ['AI check: promises not allowed'] },
  { id: 'find-order-number', topic: 'other', language: 'en', kind: 'holding', automated: false, orderName: '#90601', customerOrders: [], firm: FIRM, sop: '',
    body: `Hi Eli,\n\nWe're on it, and you'll hear from us by Wed 23 Dec, 1pm. 😊\n\nThanks for reaching out about finding your order number. We understand it's frustrating not to have it handy. We're checking this for you now and will get back to you with what we find.\n\nWe'll keep improving so this is easier next time.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['AI check: promises', 'AI check: order number not named'] },
  { id: 'stock-report-5', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: report(1, 'Thanks for your email. Here\'s what happens now: we\'re on it, and you\'ll hear from us by Wed 23 Dec, 1pm. 😊\n\nWe received your automated Closing Stock Report email and attachment, and we want to make sure the right person looks at it properly.\n\nIf this is about an order, please send us the order number so we don\'t have to ask you twice.'),
    prodReasons: ['AI check: promises not allowed'] },
  { id: 'stock-report-6', topic: 'other', language: 'en', kind: 'holding', automated: true, orderName: null, customerOrders: [], firm: FIRM, sop: '',
    body: report(2, 'A person at Xocks will look at this and you\'ll hear from us by Wed 23 Dec, 1pm. 😊\n\nWe received your Closing Stock Report email (the attached Excel file). It looks like an automated report, so we want to make sure it gets to the right hands.\n\nIf this is about a customer order, please send us the order number so we can sort it in one go.'),
    prodReasons: ['AI check: promises not allowed'] },
  { id: 'return-2', topic: 'return_refund', language: 'en', kind: 'reply', automated: false, allowedPromises: ['refund'], orderName: '#90201', customerOrders: ['#90201'], firm: FIRM, sop: '',
    body: `Hi Alex,\n\nThanks for letting us know that GDEX has collected your return today. 🙌 Here's what happens now: once the parcel reaches us and we check it, we'll process your refund, and we'll update you by Wed 23 Dec, 1pm on where things stand.\n\nSorry it took a few rounds to get the pickup sorted out. We'll make our return arrangements smoother going forward.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['Promises a pickup', 'Doesn\'t name the order', 'AI check: GDEX named', 'AI check: promises'] },
  { id: 'return-3', topic: 'return_refund', language: 'en', kind: 'reply', automated: false, allowedPromises: ['refund'], orderName: '#90201', customerOrders: ['#90201'], firm: FIRM_3PM, sop: '',
    body: `Hi Alex,\n\nThanks for the thumbs up! Your return parcel is already with GDEX, so there's nothing more you need to do. 😊 We'll check once it reaches us and update you on your refund by Wed 23 Dec, 3pm.\n\nSorry again that the socks weren't comfortable for you. Since your return was arranged and the parcel is on its way, we'll make sure the refund gets sorted properly, and we'll keep improving so you get a better fit next time.\n\n${ALWAYS_OLD}\n\n${SIGN}`,
    prodReasons: ['Doesn\'t name the order', 'AI check: GDEX named', 'AI check: promises'] },
]
