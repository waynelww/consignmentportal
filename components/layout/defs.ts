// Fixture lookup for the layout canvas (id → fixture). Pure.
export function buildDefs<T extends { id: string }>(fixtures: T[]): Map<string, T> {
  return new Map(fixtures.map((f) => [f.id, f]))
}
