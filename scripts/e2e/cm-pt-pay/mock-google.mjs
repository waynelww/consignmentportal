// Mock Google OAuth token endpoint + Google Sheets values API for the CM PT pay tests.
// Holds one fake "CM PT" tab built from INVENTED names, phones and bank numbers
// (never the real sheet). Column E (IC) holds a marker that must never be read.
//
//   import { startMockGoogle } from './mock-google.mjs'
//   const g = await startMockGoogle({ port: 0 })  // → { url, grid, calls, deny(on), reset(), close() }
//
// Also runnable alone: node scripts/e2e/cm-pt-pay/mock-google.mjs 8444
import http from 'node:http'

export const SHEET_ID = 'mock-cm-pt-sheet'
export const IC_MARKER = 'IC-MUST-NOT-BE-READ'
const DAYN = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
const MON = ['JAN', 'FEB', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUG', 'SEPT', 'OCT', 'NOV', 'DEC']
const PEOPLE = [
  ['Test Sheet Aina', '0100000101', 'Mock Bank A', '7000000101'],
  ['Test Sheet Badrul', '0100000102', 'Mock Bank B', '7000000102'],
  ['Test Sheet Chong', '0100000103', '', ''],
]

/** Month blocks NOV 2026, DEC 2026, JAN 2027; two rows per day; a few old shifts filled in. */
export function buildGrid() {
  const g = [['CM PT ROSTER (MOCK)']]
  for (const [y, m] of [[2026, 11], [2026, 12], [2027, 1]]) {
    g.push([MON[m - 1]])
    g.push(['DATE', 'DAY', 'NAME', 'PHONE NO.', 'IC', 'BANK ACC', 'BANK', 'HOURS', 'SALES', 'PAY', 'NOTE'])
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
    for (let d = 1; d <= days; d++) {
      const day = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
      const r1 = [String(d), DAYN[dow]], r2 = ['']
      if (y === 2026 && m === 11 && d <= 21) {
        const p = PEOPLE[d % 3]
        r1[2] = p[0]; r1[3] = p[1]; r1[4] = IC_MARKER; r1[5] = p[3]; r1[6] = p[2]; r1[7] = 6; r1[8] = 100; r1[9] = 60
      }
      if (y === 2026 && m === 12 && d <= 3) {
        const p = PEOPLE[(d + 1) % 3]
        r2[2] = p[0]; r2[3] = p[1]; r2[4] = IC_MARKER; r2[5] = p[3]; r2[6] = p[2]
      }
      g.push(r1, r2)
    }
    g.push([])
  }
  return g
}

const colIdx = (letters) => letters.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
/** "'CM PT'!A1:C" or "'CM PT'!H12:K12" → { r0, r1, c0, c1 } (0-based, inclusive; r1 = Infinity when open). */
function parseRange(range) {
  const m = /^'CM PT'!([A-Z]+)(\d+):([A-Z]+)(\d*)$/.exec(range)
  if (!m) throw new Error(`mock: bad range ${range}`)
  return { r0: Number(m[2]) - 1, r1: m[4] ? Number(m[4]) - 1 : Infinity, c0: colIdx(m[1]), c1: colIdx(m[3]) }
}
function formatted(grid, v) {
  if (typeof v === 'string' && v.startsWith('=SUM(')) {
    return v.slice(5, -1).split(',').reduce((s, ref) => {
      const mm = /^([A-Z]+)(\d+)$/.exec(ref.trim())
      return s + (mm ? Number(grid[Number(mm[2]) - 1]?.[colIdx(mm[1])] ?? 0) || 0 : 0)
    }, 0)
  }
  return v
}

export async function startMockGoogle({ port = 0 } = {}) {
  const state = { grid: buildGrid(), calls: [], denied: false, icRead: false, failWrite: false }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
      try {
        if (u.pathname === '/token') return send(200, { access_token: 'mock-access-token', expires_in: 3600 })
        if (u.pathname === '/__state') return send(200, { grid: state.grid, calls: state.calls, icRead: state.icRead })
        if (u.pathname === '/__reset') { state.grid = buildGrid(); state.calls = []; state.icRead = false; state.denied = false; state.failWrite = false; return send(200, {}) }
        if (u.pathname === '/__deny') { state.denied = u.searchParams.get('on') === '1'; return send(200, {}) }
        if (u.pathname === '/__failwrite') { state.failWrite = u.searchParams.get('on') === '1'; return send(200, {}) }
        if (req.headers.authorization !== 'Bearer mock-access-token') return send(401, { error: { message: 'no token' } })
        if (!u.pathname.startsWith(`/spreadsheets/${SHEET_ID}/`)) return send(404, { error: { message: 'Requested entity was not found.' } })
        if (state.denied) return send(403, { error: { message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } })
        if (u.pathname.endsWith('/values:batchGet')) {
          const render = u.searchParams.get('valueRenderOption')
          const ranges = u.searchParams.getAll('ranges')
          state.calls.push({ kind: 'get', ranges, render })
          const valueRanges = ranges.map((range) => {
            const { r0, r1, c0, c1 } = parseRange(range)
            if (c0 <= 4 && c1 >= 4) state.icRead = true
            const out = []
            for (let r = r0; r < Math.min(state.grid.length, r1 + 1); r++) {
              const row = []
              for (let c = c0; c <= c1; c++) {
                const v = state.grid[r]?.[c]
                row.push(v == null ? '' : render === 'FORMULA' ? v : formatted(state.grid, v))
              }
              while (row.length && row[row.length - 1] === '') row.pop()
              out.push(row)
            }
            while (out.length && !out[out.length - 1].length) out.pop()
            return { range, values: out }
          })
          return send(200, { valueRanges })
        }
        if (u.pathname.endsWith('/values:batchUpdate') && req.method === 'POST') {
          const { data, valueInputOption } = JSON.parse(body)
          state.calls.push({ kind: 'update', ranges: data.map((d) => d.range), valueInputOption })
          let cells = 0
          for (const d of data) {
            const { r0, c0 } = parseRange(d.range)
            d.values.forEach((row, i) => row.forEach((v, j) => {
              state.grid[r0 + i] = state.grid[r0 + i] ?? []
              let val = v
              if (typeof v === 'string' && v.startsWith("'")) val = v.slice(1) // USER_ENTERED: apostrophe = text
              else if (typeof v === 'string' && v !== '' && !v.startsWith('=') && !Number.isNaN(Number(v))) val = Number(v)
              if (state.failWrite && typeof val === 'number') val = val + 1 // simulate a bad write for the read-back check
              state.grid[r0 + i][c0 + j] = val
              cells++
            }))
          }
          return send(200, { totalUpdatedCells: cells })
        }
        return send(404, { error: { message: 'mock: unknown path' } })
      } catch (e) {
        return send(400, { error: { message: String(e.message) } })
      }
    })
  })
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, state,
    async close() { await new Promise((r) => server.close(r)) },
  }
}

if (process.argv[1] && process.argv[1].endsWith('mock-google.mjs')) {
  const g = await startMockGoogle({ port: Number(process.argv[2] ?? 8444) })
  console.log(`mock google on ${g.url}`)
}
