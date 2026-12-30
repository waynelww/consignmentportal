'use client'

// In-till guide for the kiosk till phone (the kiosk's name is swapped into the Central Market text): the "?" button in every top bar, the help sheet
// (steps for the screen, all topics), the BM | EN switch and the first-time walkthrough.
// Read-only: it shows the steps and never changes what the till does. Closed, it draws nothing,
// so it never covers the till's buttons.
import { useKiosk } from '@/components/cm/pos/kiosk'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react'
import { ChevronLeft, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  DEFAULT_LANG, GUIDE_TOPICS, LANGS, WALKTHROUGH, guideImageUrl, stepsForTopic, topicTitle, type Lang,
} from '@/lib/cm/guide/content'
import { markWalkthroughSeen, readLang, walkthroughSeen, writeLang } from '@/lib/cm/guide/prefs'

/** Every guide label, in both languages. The till's own buttons stay in English (as on the screens). */
const UI = {
  help: { bm: 'Bantuan', en: 'Help' },
  helpLabel: { bm: 'Bantuan (?)', en: 'Help (?)' },
  pickTopic: { bm: 'Pilih topik', en: 'Pick a topic' },
  allTopics: { bm: 'Semua topik', en: 'All topics' },
  back: { bm: 'Kembali', en: 'Back' },
  close: { bm: 'Tutup', en: 'Close' },
  howItWorks: { bm: 'Cara guna till', en: 'How the till works' },
  topic: { bm: 'Topik', en: 'Topic' },
  skip: { bm: 'Langkau', en: 'Skip' },
  next: { bm: 'Seterusnya', en: 'Next' },
  done: { bm: 'Siap', en: 'Done' },
  of: { bm: 'daripada', en: 'of' },
  language: { bm: 'Bahasa', en: 'Language' },
  steps: { bm: 'langkah', en: 'steps' },
  noSteps: { bm: 'Belum ada langkah untuk topik ni.', en: 'No steps for this topic yet.' },
} as const

type UiKey = keyof typeof UI
const t = (key: UiKey, lang: Lang) => UI[key][lang]

type Overlay =
  | { kind: 'none' }
  | { kind: 'topics' }
  | { kind: 'topic'; topic: number }
  | { kind: 'walk'; index: number }

export interface GuideApi {
  lang: Lang
  setLang: (lang: Lang) => void
  /** The steps for the current screen, or the topic list when the screen has none. */
  openHelp: () => void
  openWalkthrough: () => void
  /** On the first sign-in on this phone only. */
  showWalkthroughIfNew: () => void
}

const GuideContext = createContext<GuideApi | null>(null)

export function useGuide(): GuideApi {
  const g = useContext(GuideContext)
  if (!g) throw new Error('useGuide must be used inside GuideProvider')
  return g
}

export function GuideProvider({ children, screenTopic, testBanner, autoKey = 0 }: {
  children: ReactNode
  /** The topic for the screen on show (null = the topic list). */
  screenTopic: number | null
  /** Test mode puts an orange bar across the top: the sheets start below it. */
  testBanner: boolean
  /** Changes on each sign-in; the walkthrough opens once per phone when it changes. */
  autoKey?: number
}) {
  const [lang, setLangState] = useState<Lang>(DEFAULT_LANG)
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' })

  useEffect(() => { setLangState(readLang()) }, [])
  useEffect(() => {
    if (autoKey > 0 && !walkthroughSeen()) setOverlay({ kind: 'walk', index: 0 })
  }, [autoKey])

  const setLang = useCallback((next: Lang) => {
    setLangState(next)
    writeLang(next)
  }, [])

  const openHelp = useCallback(() => {
    setOverlay(screenTopic ? { kind: 'topic', topic: screenTopic } : { kind: 'topics' })
  }, [screenTopic])

  const openWalkthrough = useCallback(() => setOverlay({ kind: 'walk', index: 0 }), [])

  const showWalkthroughIfNew = useCallback(() => {
    if (!walkthroughSeen()) setOverlay({ kind: 'walk', index: 0 })
  }, [])

  const close = useCallback(() => setOverlay({ kind: 'none' }), [])

  const api: GuideApi = { lang, setLang, openHelp, openWalkthrough, showWalkthroughIfNew }
  const top = testBanner ? 'top-12' : 'top-0'

  return (
    <GuideContext.Provider value={api}>
      {children}
      {overlay.kind === 'topics' && (
        <HelpSheet top={top} lang={lang} setLang={setLang} title={t('help', lang)} onClose={close}>
          <TopicList lang={lang} onPick={(topic) => setOverlay({ kind: 'topic', topic })}
            onWalkthrough={openWalkthrough} />
        </HelpSheet>
      )}
      {overlay.kind === 'topic' && (
        <HelpSheet top={top} lang={lang} setLang={setLang} title={topicTitle(overlay.topic, lang)}
          label={`${t('topic', lang)} ${overlay.topic}`} onClose={close}>
          <TopicSteps lang={lang} topic={overlay.topic} />
          <div className="mt-4 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setOverlay({ kind: 'topics' })}
              className="min-h-12 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-800 active:bg-gray-50">
              {t('allTopics', lang)}
            </button>
            <button type="button" onClick={openWalkthrough}
              className="min-h-12 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-800 active:bg-gray-50">
              {t('howItWorks', lang)}
            </button>
          </div>
        </HelpSheet>
      )}
      {overlay.kind === 'walk' && (
        <Walkthrough top={top} lang={lang} setLang={setLang} index={overlay.index}
          onIndex={(index) => setOverlay({ kind: 'walk', index })}
          onFinish={() => { markWalkthroughSeen(); close() }} />
      )}
    </GuideContext.Provider>
  )
}

/** The "?" in every top bar. Opens the steps for the screen. */
export function HelpButton() {
  const g = useGuide()
  return (
    <button type="button" onClick={g.openHelp} aria-label={t('helpLabel', g.lang)}
      className="w-10 h-10 shrink-0 rounded-full border border-gray-300 bg-white text-base font-bold text-gray-800 flex items-center justify-center active:bg-gray-100">
      ?
    </button>
  )
}

function LangSwitch({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <div role="group" aria-label={t('language', lang)} className="inline-flex items-center rounded-full border border-gray-300 bg-white p-0.5">
      {LANGS.map((l) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => onChange(l)}
          className={cn('h-10 min-w-[56px] px-3 rounded-full text-sm font-bold',
            lang === l ? 'bg-gray-900 text-white' : 'text-gray-600 active:bg-gray-100')}>
          {l === 'bm' ? 'BM' : 'EN'}
        </button>
      ))}
    </div>
  )
}

function HelpSheet({ top, lang, setLang, title, label, onClose, children }: {
  top: string
  lang: Lang
  setLang: (l: Lang) => void
  title: string
  label?: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div className={cn('fixed inset-x-0 bottom-0 z-[55] flex flex-col justify-end', top)} role="dialog" aria-modal="true" aria-label={label ?? title}>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-gray-50 rounded-t-2xl max-h-full flex flex-col overflow-hidden pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-2 px-3 h-16 border-b border-gray-200 bg-white shrink-0">
          <LangSwitch lang={lang} onChange={setLang} />
          <h2 className="text-base font-semibold text-gray-900 line-clamp-2 leading-snug min-w-0 flex-1 text-center">{title}</h2>
          <button type="button" onClick={onClose} aria-label={t('close', lang)}
            className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-gray-600 active:bg-gray-100">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="overflow-y-auto p-3">{children}</div>
      </div>
    </div>
  )
}

function TopicList({ lang, onPick, onWalkthrough }: { lang: Lang; onPick: (topic: number) => void; onWalkthrough: () => void }) {
  return (
    <div className="space-y-2">
      <button type="button" onClick={onWalkthrough}
        className="w-full min-h-12 rounded-xl bg-[#008060] text-white font-semibold text-sm active:bg-[#006e52]">
        {t('howItWorks', lang)}
      </button>
      <p className="px-1 pt-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{t('pickTopic', lang)}</p>
      {GUIDE_TOPICS.map((tp) => (
        <button key={tp.topic} type="button" onClick={() => onPick(tp.topic)}
          className="w-full min-h-12 flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 text-left active:bg-gray-50">
          <span className="w-8 h-8 shrink-0 rounded-full bg-gray-900 text-white text-sm font-bold flex items-center justify-center">{tp.topic}</span>
          <span className="flex-1 min-w-0 text-sm font-semibold text-gray-900 leading-snug">{topicTitle(tp.topic, lang)}</span>
          <span className="shrink-0 text-xs text-gray-500">{stepsForTopic(tp.topic).length} {t('steps', lang)}</span>
        </button>
      ))}
    </div>
  )
}

function TopicSteps({ lang, topic }: { lang: Lang; topic: number }) {
  const steps = stepsForTopic(topic)
  const kiosk = useKiosk()
  if (steps.length === 0) return <p className="py-10 text-center text-sm text-gray-500">{t('noSteps', lang)}</p>
  return (
    <ol className="rounded-xl bg-white border border-gray-200 divide-y divide-gray-100 overflow-hidden">
      {steps.map((s) => {
        const text = kiosk.t(lang === 'en' ? s.text_en : s.text_bm)
        const title = kiosk.t(lang === 'en' ? s.title_en : s.title_bm)
        return (
          <li key={s.id} className="flex items-center gap-3 px-3 py-3">
            <span className="w-8 h-8 shrink-0 rounded-full bg-[#008060] text-white text-sm font-bold flex items-center justify-center" aria-hidden="true">{s.step}</span>
            <p className="flex-1 min-w-0 text-[15px] leading-snug text-gray-900">{text}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={guideImageUrl(s.image)} alt={title} loading="lazy"
              className="w-[68px] h-auto shrink-0 rounded-md border border-gray-200 bg-gray-50" />
          </li>
        )
      })}
    </ol>
  )
}

function Walkthrough({ top, lang, setLang, index, onIndex, onFinish }: {
  top: string
  lang: Lang
  setLang: (l: Lang) => void
  index: number
  onIndex: (i: number) => void
  onFinish: () => void
}) {
  const kiosk = useKiosk()
  const card = WALKTHROUGH[index]
  const last = index === WALKTHROUGH.length - 1
  const startX = useRef<number | null>(null)

  function onTouchStart(e: TouchEvent) { startX.current = e.touches[0]?.clientX ?? null }
  function onTouchEnd(e: TouchEvent) {
    const from = startX.current
    startX.current = null
    const to = e.changedTouches[0]?.clientX
    if (from === null || to === undefined) return
    const dx = to - from
    if (dx < -50 && !last) onIndex(index + 1)
    if (dx > 50 && index > 0) onIndex(index - 1)
  }

  if (!card) return null
  const title = kiosk.t(lang === 'en' ? card.title_en : card.title_bm)
  const text = kiosk.t(lang === 'en' ? card.text_en : card.text_bm)

  return (
    <div className={cn('fixed inset-x-0 bottom-0 z-[55] flex flex-col bg-white', top)} role="dialog" aria-modal="true" aria-label={t('howItWorks', lang)}
      onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="flex items-center justify-between gap-2 px-3 h-16 border-b border-gray-200 shrink-0">
        <LangSwitch lang={lang} onChange={setLang} />
        <span className="text-sm font-medium text-gray-500 tabular-nums">{index + 1} {t('of', lang)} {WALKTHROUGH.length}</span>
        <button type="button" onClick={onFinish} className="h-10 px-3 rounded-lg text-sm font-semibold text-gray-700 active:bg-gray-100">
          {t('skip', lang)}
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-4 pb-2 flex flex-col items-center text-center">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#008060]">{t('howItWorks', lang)}</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={guideImageUrl(card.image)} alt={title} className="mt-3 h-[40dvh] max-h-[340px] w-auto rounded-2xl border border-gray-200 shadow-sm bg-gray-50" />
        <h2 className="mt-4 text-xl font-bold text-gray-900">{title}</h2>
        <p className="mt-2 max-w-sm text-base text-gray-700 leading-snug">{text}</p>
      </div>

      <div className="flex items-center gap-3 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-gray-200 shrink-0">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {WALKTHROUGH.map((c, i) => (
            <span key={c.id} className={cn('h-2 rounded-full transition-all', i === index ? 'w-6 bg-[#008060]' : 'w-2 bg-gray-300')} />
          ))}
        </div>
        <button type="button" onClick={() => (last ? onFinish() : onIndex(index + 1))}
          className="ml-auto h-14 min-w-[140px] px-6 rounded-xl bg-[#008060] text-white font-semibold text-base active:bg-[#006e52]">
          {last ? t('done', lang) : t('next', lang)}
        </button>
      </div>
    </div>
  )
}
