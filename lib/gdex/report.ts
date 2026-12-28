// The GDEX test report as plain text ("Copy as text" on /admin/gdex/test-report).
export interface TestCall { at: string; operation: string; ok: boolean; http_status: number | null; error_text: string | null; consignment_no: string | null; ms: number | null }

export function reportText(rows: TestCall[], host: string): string {
  const lines = rows.map((r) => [
    new Date(r.at).toISOString().replace('T', ' ').slice(0, 19) + 'Z', r.operation, r.ok ? 'OK' : 'FAIL',
    r.http_status ?? '-', r.consignment_no ?? '-', r.ok ? '' : (r.error_text ?? ''),
  ].join(' | '))
  return [`GDEX test report (${host}), ${rows.length} call${rows.length === 1 ? '' : 's'}`, 'time (UTC) | operation | result | http | CN | GDEX error', ...lines].join('\n')
}
