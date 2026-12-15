// Shared Playwright helpers for the phone audit and the action tests.
// Test data only: requests to any host other than localhost are blocked and recorded.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

export const BASE = process.env.AUDIT_BASE ?? 'http://localhost:3000'
export const TEST_ADMIN = { email: 'phone-audit-admin@example.test', password: 'local-test-only-123' }

/** Opens a browser context at a viewport, logged in as the local test admin. */
export async function openContext(browser, viewport, { login = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1, hasTouch: viewport.width < 768 })
  const log = { console: [], failed: [], blocked: [] }
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url())
    if (['localhost', '127.0.0.1'].includes(u.hostname) || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue()
    log.blocked.push(u.hostname)
    return route.abort('blockedbyclient')
  })
  ctx.on('page', (p) => watch(p, log))
  if (login) {
    const p = await ctx.newPage()
    await p.goto(`${BASE}/login`)
    await p.fill('input[type=email]', TEST_ADMIN.email)
    await p.fill('input[type=password]', TEST_ADMIN.password)
    await Promise.all([p.waitForURL(/\/admin\//, { timeout: 30000 }), p.click('button[type=submit]')])
    await p.close()
    log.console.length = 0; log.failed.length = 0
  }
  return { ctx, log }
}

function watch(page, log) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    // A request we blocked on purpose (an outside host) is not an app error.
    if (/ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(t)) return
    // The local test stack runs without the realtime service (see scripts/mobile/README.md).
    if (/127\.0\.0\.1:54321\/realtime\/v1\/websocket/.test(t)) { log.envNotes = (log.envNotes ?? 0) + 1; return }
    log.console.push(`${page.url().replace(BASE, '')} :: ${t.slice(0, 300)}`)
  })
  page.on('pageerror', (e) => log.console.push(`${page.url().replace(BASE, '')} :: pageerror ${String(e.message).slice(0, 300)}`))
  page.on('response', (r) => {
    const u = r.url()
    if (r.status() >= 400 && (u.startsWith(BASE) || u.includes('127.0.0.1:54321'))) log.failed.push(`${r.status()} ${r.request().method()} ${u.replace(BASE, '')}`)
  })
}

/** Measures one rendered page: page overflow, small tap targets, small input fonts. */
export async function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth
    const out = { docOverflow: 0, mainOverflow: 0, offenders: [], smallTargets: [], smallInputs: [] }
    const se = document.scrollingElement
    out.docOverflow = Math.max(0, se.scrollWidth - vw)
    const main = document.querySelector('main')
    if (main) out.mainOverflow = Math.max(0, main.scrollWidth - main.clientWidth)
    const visible = (el) => {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return false
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false
      if (r.right <= 0 || r.left >= vw) return false // off-canvas (closed menu)
      return true
    }
    const clippedByScroller = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p === main || (main && p.contains(main))) return false // the page itself, not an inner box
        const ox = getComputedStyle(p).overflowX
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true
      }
      return false
    }
    const desc = (el) => {
      const t = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('name') || el.type || '').trim().replace(/\s+/g, ' ').slice(0, 40)
      return `${el.tagName.toLowerCase()}${t ? ` "${t}"` : ''}`
    }
    if (out.docOverflow > 1 || out.mainOverflow > 1) {
      for (const el of document.querySelectorAll('main *, body > *')) {
        const r = el.getBoundingClientRect()
        if (r.right > vw + 1 && r.width > 0 && !clippedByScroller(el) && getComputedStyle(el).position !== 'fixed') {
          out.offenders.push(`${desc(el)} [${el.className?.toString?.().slice(0, 60)}] right=${Math.round(r.right)}`)
          if (out.offenders.length >= 4) break
        }
      }
    }
    const targets = document.querySelectorAll('a[href], button, select, input, textarea, [role=button], summary')
    for (const el of targets) {
      if (el.disabled) continue
      if (el.tagName === 'INPUT' && el.type === 'hidden') continue
      let box = el
      if (el.tagName === 'INPUT' && ['checkbox', 'radio', 'file'].includes(el.type)) {
        box = el.closest('label') || el
        if (el.type === 'file' && getComputedStyle(el).display === 'none') continue
        if (el.type === 'file' && el.classList.contains('hidden')) continue
      }
      if (!visible(box)) continue
      // Inline text links inside a sentence are exempt (WCAG 2.5.8 inline exception).
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.parentElement && /^(P|SPAN|LI|SMALL)$/.test(el.parentElement.tagName) && el.parentElement.innerText.trim().length > el.innerText.trim().length + 10) continue
      const r = box.getBoundingClientRect()
      if (r.height < 39.5 || r.width < 39.5) out.smallTargets.push(`${desc(el)} ${Math.round(r.width)}x${Math.round(r.height)}`)
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !['checkbox', 'radio', 'file', 'range', 'color'].includes(el.type)) {
        const fs = parseFloat(getComputedStyle(el).fontSize)
        if (fs < 16) out.smallInputs.push(`${desc(el)} ${fs}px`)
      }
    }
    return out
  })
}

export async function launch() {
  return chromium.launch()
}

export async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(600)
}

/**
 * A re-runnable action checklist. Each step runs an action, then checks: no new console errors, no
 * failed requests (4xx/5xx, unless the step expects them), and on a phone no page overflow and every
 * open dialog inside the screen.
 */
export function makeRunner(results) {
  return async function step(ctxInfo, name, fn, opts = {}) {
    const { page, log, viewport } = ctxInfo
    const c0 = log.console.length, f0 = log.failed.length
    let error = null
    try {
      await fn()
      await page.waitForTimeout(opts.wait ?? 400)
    } catch (e) { error = String(e.message).split('\n')[0].slice(0, 240) }
    const newConsole = log.console.slice(c0)
    const newFailed = log.failed.slice(f0).filter((f) => !(opts.allowFailed && opts.allowFailed.test(f)))
    const allowedConsole = newConsole.filter((c) => !(opts.allowFailed && /status of (4|5)\d\d/.test(c)))
    const problems = []
    if (error) problems.push(`action: ${error}`)
    if (allowedConsole.length) problems.push(`console: ${allowedConsole.join(' | ').slice(0, 300)}`)
    if (newFailed.length) problems.push(`failed: ${newFailed.join(' | ').slice(0, 300)}`)
    if (viewport.width < 1024) {
      const m = await page.evaluate(() => {
        const vw = innerWidth, vh = innerHeight
        const main = document.querySelector('main')
        const over = Math.max(document.scrollingElement.scrollWidth - vw, main ? main.scrollWidth - main.clientWidth : 0)
        const dialogs = [...document.querySelectorAll('[role=dialog]')].map((d) => d.getBoundingClientRect())
          .filter((r) => r.width > 0 && (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > vh + 1))
        return { over, dialogsOut: dialogs.length }
      }).catch(() => ({ over: 0, dialogsOut: 0 }))
      if (m.over > 1) problems.push(`overflow ${m.over}px`)
      if (m.dialogsOut) problems.push(`${m.dialogsOut} dialog(s) larger than the screen`)
    }
    const ok = problems.length === 0
    results.push({ viewport: viewport.name, step: name, ok, problems })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${viewport.name.padEnd(12)} ${name}${ok ? '' : '  -> ' + problems.join(' ; ')}`)
    return ok
  }
}

export function writeReport(results, file) {
  const lines = ['viewport     | result | action', '-------------|--------|-------']
  for (const r of results) lines.push(`${r.viewport.padEnd(12)} | ${r.ok ? 'PASS' : 'FAIL'}   | ${r.step}${r.ok ? '' : ' — ' + r.problems.join('; ')}`)
  return lines.join('\n')
}
