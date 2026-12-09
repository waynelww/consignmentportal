// CSV for Xocks Card admin downloads. Every cell is quoted and inner quotes are doubled.
const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n')
}

export function csvResponse(name: string, body: string): Response {
  return new Response(body, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' },
  })
}
