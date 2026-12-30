// Shared HTTP helpers for the Central Market admin API (/api/admin/cm/*).
import type { z } from 'zod'
import { cmDbError } from './errors'
import { csvResponse, toCsv, type CsvCell } from './csv'

export function apiError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

export function zodError(err: z.ZodError): Response {
  const issue = err.issues[0]
  const field = issue?.path?.length ? String(issue.path[issue.path.length - 1]) : ''
  const message = issue?.message ?? 'Invalid request'
  return apiError(field ? `${field}: ${message}` : message, 400)
}

/** Maps a Postgres/PostgREST error (CM:CODE raised by the SQL functions) to a readable response. */
export function dbError(err: { message: string }, kiosk?: string): Response {
  const mapped = cmDbError(err.message, kiosk)
  return apiError(mapped.error, mapped.status)
}

export async function readBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<{ data: z.output<S> } | { error: Response }> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return { error: apiError('Invalid JSON body', 400) }
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) return { error: zodError(parsed.error) }
  return { data: parsed.data as z.output<S> }
}

export const wantsCsv = (sp: URLSearchParams): boolean => sp.get('format') === 'csv'

export function csvDownload(name: string, headers: string[], rows: CsvCell[][]): Response {
  return csvResponse(`${name}.csv`, toCsv(headers, rows))
}

/** Plain JSON response that is never cached (admin figures change all day). */
export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
