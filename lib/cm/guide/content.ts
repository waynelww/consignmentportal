// Central Market till guide: the text and pictures come from docs/guides/cm/steps.json, the
// same file the PDF and the video use. Pure helpers only (safe in the browser and in tests).
import data from '@/docs/guides/cm/steps.json'

export type Lang = 'bm' | 'en'
export const DEFAULT_LANG: Lang = 'bm'
export const LANGS: Lang[] = ['bm', 'en']

export interface GuideTopic { topic: number; folder: string; title_en: string; title_bm: string }
export interface GuideStep {
  id: string
  topic: number
  step: number
  title_en: string
  title_bm: string
  text_en: string
  text_bm: string
  voice_en: string
  voice_bm: string
  image: string
  image_tap: string
}
export interface GuideCard {
  id: string
  title_en: string
  title_bm: string
  text_en: string
  text_bm: string
  voice_en: string
  voice_bm: string
  image: string
  image_tap: string
}

const GUIDE = data as unknown as {
  topics: GuideTopic[]
  steps: GuideStep[]
  walkthrough: GuideCard[]
}

export const GUIDE_TOPICS: GuideTopic[] = GUIDE.topics
export const GUIDE_STEPS: GuideStep[] = GUIDE.steps
export const WALKTHROUGH: GuideCard[] = GUIDE.walkthrough

/** Public URL of a picture path from steps.json (the folder docs/guides/cm/ is copied to /guides/cm/). */
export function guideImageUrl(path: string): string {
  return `/guides/cm/${path}`
}

export function topicTitle(topic: number, lang: Lang): string {
  const t = GUIDE_TOPICS.find((x) => x.topic === topic)
  if (!t) return ''
  return lang === 'en' ? t.title_en : t.title_bm
}

export function stepsForTopic(topic: number): GuideStep[] {
  return GUIDE_STEPS.filter((s) => s.topic === topic).sort((a, b) => a.step - b.step)
}

/** The guide topic that matches a till screen. Null = no single topic (the topic list opens). */
export type CmGuideScreen =
  | 'login' | 'pin' | 'home' | 'start' | 'sell' | 'void' | 'refill' | 'writeoff'
  | 'exchange' | 'sync' | 'handover' | 'handover-in' | 'end' | 'result' | 'not-on-shift' | 'restock'
const SCREEN_TOPIC: Record<CmGuideScreen, number | null> = {
  login: 1,
  pin: 1,
  home: null,
  start: 2,
  sell: 3,
  void: 4,
  refill: 5,
  writeoff: 6,
  exchange: 7,
  sync: 8,
  handover: 9,
  'handover-in': 10,
  end: 12,
  result: 12,
  'not-on-shift': 11,
  // No guide topic yet: Help opens the topic list.
  restock: null,
}
export function topicForScreen(screen: CmGuideScreen): number | null {
  return SCREEN_TOPIC[screen]
}
