// One canonical spelling for an order number, applied to BOTH sides of the
// valid-order match (team uploads and customer submissions). Team exports
// arrive with CSV artefacts — wrapping quotes, tab characters, stray
// spaces — and customers type dashes/spaces; every platform's real id is
// plain alphanumeric, so matching is done on uppercase A–Z/0–9 only.
export function normalizeOrderNumber(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
}
