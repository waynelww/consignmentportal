import { Resend } from 'resend'

// Lazy singleton — avoids crashing at module load time when RESEND_API_KEY is
// not present (e.g. during Next.js build-time static page collection).
let _resend: Resend | null = null
function getResend(): Resend {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY)
  return _resend
}

const FROM = process.env.RESEND_FROM_EMAIL || 'noreply@xocks.co'

// ── Shared HTML helpers ──────────────────────────────────────────────────────

function brandHeader(): string {
  return `
    <div style="background:#000;padding:20px 32px;">
      <span style="font-family:Arial,sans-serif;font-size:28px;font-weight:bold;color:#D4AC3A;letter-spacing:3px;">XOCKS</span>
    </div>
  `
}

function emailWrapper(body: string): string {
  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    </head>
    <body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif;">
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0;">
        <tr>
          <td align="center">
            <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
              <tr><td>${brandHeader()}</td></tr>
              <tr>
                <td style="padding:32px;">
                  ${body}
                </td>
              </tr>
              <tr>
                <td style="background:#f9f9f9;padding:16px 32px;text-align:center;border-top:1px solid #eee;">
                  <p style="margin:0;font-size:12px;color:#999;">
                    Wayne Group Holding Sdn Bhd &bull; hello@xocks.co
                  </p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `
}

function h2(text: string): string {
  return `<h2 style="margin:0 0 16px;font-size:20px;color:#111;">${text}</h2>`
}

function p(text: string): string {
  return `<p style="margin:0 0 12px;font-size:15px;color:#333;line-height:1.6;">${text}</p>`
}

function infoRow(label: string, value: string): string {
  return `
    <tr>
      <td style="padding:6px 0;font-size:14px;color:#666;width:160px;">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#111;font-weight:600;">${value}</td>
    </tr>
  `
}

function infoTable(rows: Array<[string, string]>): string {
  return `
    <table cellpadding="0" cellspacing="0" style="margin:16px 0;width:100%;border-collapse:collapse;">
      ${rows.map(([l, v]) => infoRow(l, v)).join('')}
    </table>
  `
}

function ctaButton(text: string, href: string): string {
  return `
    <a href="${href}" style="display:inline-block;margin-top:16px;padding:12px 28px;background:#000;color:#D4AC3A;font-size:14px;font-weight:bold;text-decoration:none;border-radius:4px;letter-spacing:1px;">
      ${text}
    </a>
  `
}

function formatCurrency(amount: number): string {
  return `RM ${amount.toFixed(2)}`
}

// ── Email senders ────────────────────────────────────────────────────────────

export async function sendWelcomeEmail(params: {
  to: string
  storeName: string
  picName: string
  email: string
  tempPassword: string
}): Promise<void> {
  try {
    const body = `
      ${h2(`Welcome to Xocks, ${params.picName}!`)}
      ${p(`Your consignment store <strong>${params.storeName}</strong> has been registered on the Xocks platform.`)}
      ${p('Here are your login credentials:')}
      ${infoTable([
        ['Email', params.email],
        ['Temporary Password', params.tempPassword],
      ])}
      ${p('Please log in and change your password as soon as possible.')}
      ${ctaButton('Log In to Xocks', 'https://xcms.xocks.co/login')}
      ${p('If you have any questions, contact your Xocks account manager.')}
    `
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `Welcome to Xocks — ${params.storeName}`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendWelcomeEmail] Failed to send email:', err)
  }
}

export async function sendDODispatchedEmail(params: {
  to: string
  storeName: string
  doNumber: string
  courier: string
  trackingNumber: string
  dispatchDate: string
}): Promise<void> {
  try {
    const body = `
      ${h2('Your Delivery Is On The Way!')}
      ${p(`A delivery order has been dispatched to <strong>${params.storeName}</strong>.`)}
      ${infoTable([
        ['DO Number', params.doNumber],
        ['Courier', params.courier],
        ['Tracking No.', params.trackingNumber],
        ['Dispatch Date', params.dispatchDate],
      ])}
      ${p('Please acknowledge receipt in the system once the delivery arrives.')}
      ${ctaButton('View Delivery Order', `https://xcms.xocks.co/store/deliveries`)}
    `
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `DO Dispatched: ${params.doNumber} — ${params.storeName}`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendDODispatchedEmail] Failed to send email:', err)
  }
}

export async function sendCommissionStatementEmail(params: {
  to: string
  storeName: string
  month: string
  year: number
  commissionAmount: number
  /** Balance the store must remit to Xocks (xocks_revenue) */
  transferAmount?: number
  pdfUrl?: string
}): Promise<void> {
  try {
    const rows: [string, string][] = [
      ['Period', `${params.month} ${params.year}`],
      ['Your Commission', formatCurrency(params.commissionAmount)],
    ]
    if (params.transferAmount != null) {
      rows.push(['Amount to Transfer to Xocks', formatCurrency(params.transferAmount)])
    }
    const body = `
      ${h2(`Commission Statement Ready — ${params.month} ${params.year}`)}
      ${p(`Your commission statement for <strong>${params.storeName}</strong> is now available.`)}
      ${infoTable(rows)}
      ${params.pdfUrl
        ? ctaButton('Download Statement PDF', params.pdfUrl)
        : ctaButton('View Statement', 'https://xcms.xocks.co/store/commissions')}
      ${p('Please transfer the balance to Xocks before the 7th and upload your bank receipt in the app. Late payments incur a 10% surcharge.')}
    `
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `Commission Statement Ready — ${params.month} ${params.year}`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendCommissionStatementEmail] Failed to send email:', err)
  }
}

export async function sendCommissionPaidEmail(params: {
  to: string
  storeName: string
  amount: number
  paymentReference: string
}): Promise<void> {
  try {
    const body = `
      ${h2('Commission Payment Received!')}
      ${p(`Great news — your commission payment for <strong>${params.storeName}</strong> has been processed.`)}
      ${infoTable([
        ['Amount Paid', formatCurrency(params.amount)],
        ['Payment Reference', params.paymentReference],
      ])}
      ${p('Thank you for your continued partnership with Xocks!')}
      ${ctaButton('View Commission History', 'https://xcms.xocks.co/store/commissions')}
    `
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `Commission Paid — ${formatCurrency(params.amount)}`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendCommissionPaidEmail] Failed to send email:', err)
  }
}

export interface LowStockSummaryStore {
  store_name: string
  store_code: string
  on_hand: number
  stocked: number
  pct: number
  codes: { sku: string; name: string; on_hand: number; threshold: number; status: 'low_stock' | 'out_of_stock' }[]
}

/** Daily 09:00 MYT summary to the XCMS operator. Stores needing restock come first. */
export async function sendLowStockSummaryEmail(params: {
  to: string
  date: string
  stores: LowStockSummaryStore[]
  storesChecked: number
}): Promise<void> {
  const need = params.stores.length
  const rows = params.stores.map((s) => {
    const codeLines = s.codes.length === 0
      ? '<span style="color:#999;">No individual codes low</span>'
      : s.codes
          .map((c) => `${c.status === 'out_of_stock' ? '<strong style="color:#b91c1c;">OUT</strong>' : 'LOW'} ${c.sku} ${c.name}: ${c.on_hand} (threshold ${Number.isInteger(c.threshold) ? c.threshold : c.threshold.toFixed(1)})`)
          .join('<br/>')
    return `
      <tr>
        <td style="padding:8px 0;border-top:1px solid #eee;font-size:14px;color:#111;vertical-align:top;">
          <strong>${s.store_name}</strong> <span style="color:#666;">(${s.store_code})</span><br/>
          <span style="font-size:13px;color:#333;">${s.on_hand} of ${s.stocked} pairs (${s.pct}%)</span>
        </td>
        <td style="padding:8px 0;border-top:1px solid #eee;font-size:13px;color:#333;line-height:1.6;">${codeLines}</td>
      </tr>`
  }).join('')

  const body = `
    ${h2(`Low Stock Summary — ${params.date}`)}
    ${p(need === 0
      ? `No stores need restock today (${params.storesChecked} active stores checked).`
      : `<strong>${need}</strong> of ${params.storesChecked} active store${params.storesChecked !== 1 ? 's' : ''} need restock. Worst first.`)}
    ${need > 0 ? `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${rows}</table>` : ''}
    ${ctaButton('Open Restock Calculator', 'https://xcms.xocks.co/admin/restock-calculator')}
  `
  try {
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: need === 0
        ? `Low stock summary ${params.date}: no restock needed`
        : `Low stock summary ${params.date}: ${need} store${need !== 1 ? 's' : ''} need restock`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendLowStockSummaryEmail] Failed to send email:', err)
    throw err
  }
}

/** Weekly stock KPI report; subject and body come from lib/stock-kpi/report.ts. */
export async function sendStockKpiEmail(params: {
  to: string
  cc: string | null
  subject: string
  body: string
}): Promise<void> {
  const { error } = await getResend().emails.send({
    from: FROM,
    to: params.to,
    ...(params.cc ? { cc: params.cc } : {}),
    subject: params.subject,
    html: emailWrapper(`${params.body}${ctaButton('Open Restock Calculator', 'https://xcms.xocks.co/admin/restock-calculator')}`),
  })
  if (error) throw new Error(`stock KPI email failed: ${error.message}`)
}

export async function sendRestockRequestEmail(params: {
  to: string
  storeName: string
  totalPairs: number
}): Promise<void> {
  try {
    const body = `
      ${h2('New Restock Request')}
      ${p(`A restock request has been submitted for <strong>${params.storeName}</strong>.`)}
      ${infoTable([
        ['Store', params.storeName],
        ['Total Pairs Requested', String(params.totalPairs)],
      ])}
      ${p('Please review and approve the request in the admin panel.')}
      ${ctaButton('Review Request', 'https://xcms.xocks.co/admin/restock')}
    `
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `Restock Request — ${params.storeName} (${params.totalPairs} pairs)`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendRestockRequestEmail] Failed to send email:', err)
  }
}

export async function sendAtRiskAlertEmail(params: {
  to: string
  storeName: string
  consecutiveMonths: number
  threshold: number
}): Promise<void> {
  try {
    const body = `
      ${h2('At-Risk Store Alert')}
      ${p(`<strong>${params.storeName}</strong> has underperformed for <strong>${params.consecutiveMonths} consecutive month${params.consecutiveMonths !== 1 ? 's' : ''}</strong>.`)}
      ${infoTable([
        ['Consecutive Low Months', String(params.consecutiveMonths)],
        ['At-Risk Threshold', `${params.threshold} months`],
      ])}
      ${p('Please review the store performance and consider scheduling a check-in call.')}
      ${ctaButton('View Store Performance', 'https://xcms.xocks.co/admin/stores')}
    `
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `At-Risk Alert — ${params.storeName} (${params.consecutiveMonths} months low)`,
      html: emailWrapper(body),
    })
  } catch (err) {
    console.error('[sendAtRiskAlertEmail] Failed to send email:', err)
  }
}

// ── Monthly report (1st of the month, and the admin "Send test report") ────

export async function sendMonthlyReportEmail(params: {
  to: string
  monthLabel: string
  baseName: string
  pdf: Uint8Array
  xlsx: Buffer
  summary: Array<[string, string]>
  actionCounts: Array<[string, number]>
  isTest?: boolean
}): Promise<void> {
  const summaryRows = params.summary
    .map(([label, value]) => infoRow(label, value))
    .join('')
  const actionRows = params.actionCounts
    .map(([label, n]) => infoRow(label, `${n} store${n === 1 ? '' : 's'}`))
    .join('')
  const body = `
    ${h2(`XCMS Monthly Report — ${params.monthLabel}`)}
    ${p(params.isTest ? 'Test send of last month’s report. The same two files go out on the 1st of each month.' : 'Your monthly report is attached: the PDF for reading, and the Excel file for the store-level detail.')}
    <table cellpadding="0" cellspacing="0" style="margin:8px 0 16px;width:100%;border-collapse:collapse;">${summaryRows}</table>
    ${p('<strong>Action plan</strong>')}
    <table cellpadding="0" cellspacing="0" style="margin:0 0 8px;width:100%;border-collapse:collapse;">${actionRows}</table>
    ${p('<span style="color:#666;">Attachments: the PDF report (3 pages) and the Excel workbook (Summary, Existing Stores, New Stores, Stores by Sales, Watch List).</span>')}
  `
  try {
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `${params.isTest ? '[TEST] ' : ''}XCMS Monthly Report — ${params.monthLabel}`,
      html: emailWrapper(body),
      attachments: [
        { filename: `${params.baseName}.pdf`, content: Buffer.from(params.pdf), contentType: 'application/pdf' },
        { filename: `${params.baseName}.xlsx`, content: params.xlsx, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      ],
    })
  } catch (err) {
    console.error('[sendMonthlyReportEmail] Failed to send email:', err)
    throw err
  }
}

// ── Daily sales report (22:00 MYT cron and the store page's test send) ──────

export async function sendDailySalesReportEmail(params: {
  to: string
  reportDateLabel: string
  stores: Array<{ storeName: string; storeCode: string; totalUnits: number; totalRevenue: number }>
  attachments: Array<{ filename: string; content: Uint8Array }>
  isTest?: boolean
}): Promise<void> {
  const storeRows = params.stores
    .map((s) => `
      <tr>
        <td style="padding:8px 0;border-top:1px solid #eee;font-size:14px;color:#111;"><strong>${s.storeName}</strong> <span style="color:#666;">(${s.storeCode})</span></td>
        <td style="padding:8px 0;border-top:1px solid #eee;font-size:14px;color:#111;text-align:right;">${s.totalUnits} pairs</td>
        <td style="padding:8px 0;border-top:1px solid #eee;font-size:14px;color:#111;text-align:right;font-weight:600;">${formatCurrency(s.totalRevenue)}</td>
      </tr>`)
    .join('')
  const many = params.stores.length > 1
  const body = `
    ${h2(`Daily Sales Report — ${params.reportDateLabel}`)}
    ${p(params.isTest
      ? 'Test send of today’s report so far. The daily report goes out at 10pm each day.'
      : `Sales keyed in up to 10pm on ${params.reportDateLabel}.`)}
    <table cellpadding="0" cellspacing="0" style="margin:8px 0 16px;width:100%;border-collapse:collapse;">
      <tr>
        <td style="padding:6px 0;font-size:12px;color:#666;">Store</td>
        <td style="padding:6px 0;font-size:12px;color:#666;text-align:right;">Pairs</td>
        <td style="padding:6px 0;font-size:12px;color:#666;text-align:right;">Sales</td>
      </tr>
      ${storeRows}
    </table>
    ${p(`<span style="color:#666;">Attachment${many ? 's' : ''}: ${many ? `${params.stores.length} PDFs, one per store` : 'the daily sales report PDF'}.</span>`)}
  `
  try {
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `${params.isTest ? '[TEST] ' : ''}Daily Sales Report — ${params.reportDateLabel}${many ? ` (${params.stores.length} stores)` : ` — ${params.stores[0].storeName}`}`,
      html: emailWrapper(body),
      attachments: params.attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content),
        contentType: 'application/pdf',
      })),
    })
  } catch (err) {
    console.error('[sendDailySalesReportEmail] Failed to send email:', err)
    throw err
  }
}

// ── Monthly HR report (1st of the month, and the HR admin "Send test report") ──

export async function sendHrReportEmail(params: {
  to: string
  monthLabel: string
  fileName: string
  xlsx: Buffer
  rows: Array<{ name: string; claimsApproved: number; toReimburse: number; penalties: number; lateCount: number; leaveDays: number; mcDays: number }>
  totals: { claimsApproved: number; toReimburse: number; penalties: number }
  pendingRequests: number
  isTest?: boolean
}): Promise<void> {
  const cell = 'padding:6px 4px;border-top:1px solid #eee;font-size:13px;color:#111;'
  const num = `${cell}text-align:right;`
  const staffRows = params.rows
    .map((r) => `
      <tr>
        <td style="${cell}"><strong>${r.name}</strong></td>
        <td style="${num}">${r.claimsApproved.toFixed(2)}</td>
        <td style="${num}">${r.toReimburse.toFixed(2)}</td>
        <td style="${num}">${r.penalties.toFixed(2)}${r.lateCount ? ` <span style="color:#666;">(${r.lateCount}×)</span>` : ''}</td>
        <td style="${num}">${r.leaveDays}</td>
        <td style="${num}">${r.mcDays}</td>
      </tr>`)
    .join('')
  const head = 'padding:6px 4px;font-size:11px;color:#666;'
  const body = `
    ${h2(`HR Report — ${params.monthLabel}`)}
    ${p(params.isTest ? 'Test send. The same report goes out on the 1st of each month.' : 'Last month’s claims, penalties, leave and MC. Full detail is in the attached Excel file.')}
    ${infoTable([
      ['Claims approved', formatCurrency(params.totals.claimsApproved)],
      ['Still to reimburse', formatCurrency(params.totals.toReimburse)],
      ['Penalties to deduct', formatCurrency(params.totals.penalties)],
      ['Requests waiting for you', String(params.pendingRequests)],
    ])}
    <table cellpadding="0" cellspacing="0" style="margin:8px 0 16px;width:100%;border-collapse:collapse;">
      <tr>
        <td style="${head}">Staff</td>
        <td style="${head}text-align:right;">Claims RM</td>
        <td style="${head}text-align:right;">To reimburse</td>
        <td style="${head}text-align:right;">Penalty RM</td>
        <td style="${head}text-align:right;">Leave days</td>
        <td style="${head}text-align:right;">MC days</td>
      </tr>
      ${staffRows}
    </table>
    ${ctaButton('Open HR Admin', 'https://consignmentportal.vercel.app/admin/hr/manage')}
  `
  try {
    await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: `${params.isTest ? '[TEST] ' : ''}Xocks HR Report — ${params.monthLabel}`,
      html: emailWrapper(body),
      attachments: [
        { filename: params.fileName, content: params.xlsx, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      ],
    })
  } catch (err) {
    console.error('[sendHrReportEmail] Failed to send email:', err)
    throw err
  }
}

// ── Order tracker team emails (daily digest, weekly report) ──────────────────

/**
 * Sends one team email (order tracker digest / weekly report). The body is HTML built by
 * lib/orders/reports.ts and is wrapped in the XOCKS layout here. Returns { ok, error } instead of
 * throwing, so the caller can record the outcome. Never sends to customers.
 */
export async function sendTeamEmail(params: {
  to: string[]
  subject: string
  bodyHtml: string
}): Promise<{ ok: boolean; error?: string }> {
  if (!params.to.length) return { ok: false, error: 'no recipients (set order_tracker_emails on /admin/orders)' }
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY not set' }
  try {
    const res = await getResend().emails.send({
      from: FROM,
      to: params.to,
      subject: params.subject,
      html: emailWrapper(params.bodyHtml),
    })
    if (res.error) return { ok: false, error: res.error.message }
    return { ok: true }
  } catch (err) {
    console.error('[sendTeamEmail] Failed to send email:', err instanceof Error ? err.message : err)
    return { ok: false, error: err instanceof Error ? err.message : 'send failed' }
  }
}
