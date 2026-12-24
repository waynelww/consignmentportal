// TikTok errors and the plain words the team sees. Messages never carry tokens, the app secret or buyer data.
export type TikTokErrorKind = 'missing_env' | 'not_connected' | 'disconnected' | 'scope' | 'busy' | 'not_found' | 'api' | 'network'

export class TikTokError extends Error {
  constructor(public kind: TikTokErrorKind, message: string, public code?: string) {
    super(message)
    this.name = 'TikTokError'
  }
}

export type WayOut = 'retry' | 'reconnect' | 'settings'
export interface ShownError { kind: TikTokErrorKind; text: string; action: WayOut }

/** Any thrown value → the message on screen and the one way out. */
export function tiktokErrorMessage(e: unknown): ShownError {
  if (!(e instanceof TikTokError)) return { kind: 'api', text: 'Something went wrong reading TikTok. Try again.', action: 'retry' }
  switch (e.kind) {
    case 'missing_env':
      return { kind: e.kind, text: `TikTok Shop is not set up: ${e.message} not set in Vercel.`, action: 'settings' }
    case 'not_connected':
      return { kind: e.kind, text: 'No TikTok shop is connected yet. Connect it in TikTok settings.', action: 'settings' }
    case 'disconnected':
      return { kind: e.kind, text: 'TikTok disconnected — reconnect the shop to see orders again.', action: 'reconnect' }
    case 'scope':
      return { kind: e.kind, text: 'TikTok has not approved this permission for our app yet (scope awaiting review). Try again after TikTok approves it.', action: 'retry' }
    case 'busy':
      return { kind: e.kind, text: 'TikTok is busy, try again in a minute.', action: 'retry' }
    case 'not_found':
      return { kind: e.kind, text: e.message || 'TikTok has no such order.', action: 'retry' }
    case 'network':
      return { kind: e.kind, text: 'Could not reach TikTok. Check the connection and try again.', action: 'retry' }
    default:
      return { kind: e.kind, text: `TikTok said: ${e.message}. Try again.`, action: 'retry' }
  }
}

/** HTTP status for an API route that failed with this error. */
export function tiktokHttpStatus(e: unknown): number {
  if (!(e instanceof TikTokError)) return 502
  if (e.kind === 'not_found') return 404
  if (e.kind === 'missing_env' || e.kind === 'not_connected' || e.kind === 'disconnected') return 409
  if (e.kind === 'scope') return 403
  if (e.kind === 'busy') return 503
  return 502
}

/** TikTok business codes / messages that mean the access token is no good (refresh once, then disconnect). */
export function isAuthError(status: number, code: number, message: string): boolean {
  if (status === 401) return true
  if (code === 105001 || code === 105002 || (code === 101000 && /access.?token/i.test(message))) return true
  return code === 36009004 && /access_token|x-tts-access-token/i.test(message)
}
export const isScopeError = (code: number) => code === 105005
export const isRateLimit = (status: number, code: number) => status === 429 || code === 36009002
