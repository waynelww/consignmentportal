// Shopee errors and the plain words the team sees. Messages never carry tokens, keys or buyer data.
export type ShopeeErrorKind = 'missing_env' | 'not_connected' | 'disconnected' | 'wrong_env' | 'busy' | 'not_found' | 'api' | 'network'

export class ShopeeError extends Error {
  constructor(public kind: ShopeeErrorKind, message: string, public code?: string) {
    super(message)
    this.name = 'ShopeeError'
  }
}

export type WayOut = 'retry' | 'reconnect' | 'settings'
export interface ShownError { kind: ShopeeErrorKind; text: string; action: WayOut }

/** Any thrown value → the message on screen and the one way out. */
export function shopeeErrorMessage(e: unknown): ShownError {
  if (!(e instanceof ShopeeError)) return { kind: 'api', text: 'Something went wrong reading Shopee. Try again.', action: 'retry' }
  switch (e.kind) {
    case 'missing_env':
      return { kind: e.kind, text: `Shopee is not set up: ${e.message} not set in Vercel.`, action: 'settings' }
    case 'not_connected':
      return { kind: e.kind, text: 'No Shopee shop is connected yet. Connect it in Shopee settings.', action: 'settings' }
    case 'disconnected':
      return { kind: e.kind, text: 'Shopee disconnected — reconnect the shop to see orders again.', action: 'reconnect' }
    case 'wrong_env':
      return { kind: e.kind, text: e.message, action: 'reconnect' }
    case 'busy':
      return { kind: e.kind, text: 'Shopee is busy, try again in a minute.', action: 'retry' }
    case 'not_found':
      return { kind: e.kind, text: e.message || 'Shopee has no such order.', action: 'retry' }
    case 'network':
      return { kind: e.kind, text: 'Could not reach Shopee. Check the connection and try again.', action: 'retry' }
    default:
      return { kind: e.kind, text: `Shopee said: ${e.message}. Try again.`, action: 'retry' }
  }
}

/** HTTP status for an API route that failed with this error. */
export function shopeeHttpStatus(e: unknown): number {
  if (!(e instanceof ShopeeError)) return 502
  if (e.kind === 'not_found') return 404
  if (e.kind === 'missing_env' || e.kind === 'not_connected' || e.kind === 'disconnected' || e.kind === 'wrong_env') return 409
  if (e.kind === 'busy') return 503
  return 502
}

/** Shopee error codes that mean the token is no good (Shopee spells one "acceess"). */
export const isAuthErrorCode = (code: string) => /error_auth|invalid_acc+ess_token|invalid_access|access_token.*expired|error_permission.*token/i.test(code)
export const isRateLimit = (status: number, code: string) => status === 429 || /too_many|rate_limit|error_busy/i.test(code)
