// What the guide remembers on this phone: the language and whether the first-time
// walkthrough has been seen. localStorage can be blocked (private mode), so every call is
// wrapped: a blocked store means the default language and the walkthrough showing again.
import { DEFAULT_LANG, type Lang } from './content'

const LANG_KEY = 'cm-guide-lang'
const SEEN_KEY = 'cm-guide-walkthrough-seen'

export function readLang(): Lang {
  try {
    const v = window.localStorage.getItem(LANG_KEY)
    return v === 'en' || v === 'bm' ? v : DEFAULT_LANG
  } catch {
    return DEFAULT_LANG
  }
}

export function writeLang(lang: Lang): void {
  try {
    window.localStorage.setItem(LANG_KEY, lang)
  } catch {
    // Not remembered on this phone; the choice still applies until the page is closed.
  }
}

export function walkthroughSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return false
  }
}

export function markWalkthroughSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, '1')
  } catch {
    // Shows again next sign-in if storage is blocked.
  }
}
