// PostgREST returns at most 1000 rows per request and silently truncates the rest.
// Every CM admin read that can grow past that goes through fetchAll. The query
// builder MUST end in a stable .order(...) so pages do not overlap.
const PAGE = 1000

type PageResult = { data: unknown[] | null; error: { message: string } | null }

export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<PageResult>): Promise<T[]> {
  const out: T[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await page(offset, offset + PAGE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
}
