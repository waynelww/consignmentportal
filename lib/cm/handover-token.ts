// Server only. The QR token of a handover: random, single use, and stored only as a hash.
// Imported by the /api/cm/handover routes; never bundled into the till.
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { randomShortCode } from './handover-rules'

/** 24 random bytes, base64url (32 characters). The QR link is /cm/handover/<token>. */
export function newHandoverToken(): string {
  return randomBytes(24).toString('base64url')
}

/** The stored form of a token. The token itself is never written to the database. */
export function hashHandoverToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** A 6-character code from a crypto RNG. Collisions with open codes are retried by the caller. */
export function newShortCode(): string {
  return randomShortCode((n) => randomInt(n))
}

/** A crypto-random integer in [0, n), for the spot-check picks. */
export function cryptoRand(n: number): number {
  return randomInt(n)
}

/** Only the shape of a token from the URL is checked before a database lookup. */
export function isHandoverTokenShape(token: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(token)
}
