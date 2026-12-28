// Checks docs/guides/cm/steps.json against the rules for the Central Market guide:
// every step and card has BM and EN text and voice lines, short text, existing 780x1688 PNGs
// (plain and -tap), a mirror copy in public/, and none of the banned words or PIN-like numbers.
// Run: npx tsx scripts/guides/cm-guide-data-check.ts   (exit 1 on any failure)
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const guideDir = join(root, 'docs', 'guides', 'cm')
const data = JSON.parse(readFileSync(join(guideDir, 'steps.json'), 'utf8')) as {
  topics: { topic: number; folder: string; title_en: string; title_bm: string }[]
  steps: Record<string, unknown>[]
  walkthrough: Record<string, unknown>[]
}

const failures: string[] = []
const fail = (msg: string) => failures.push(msg)

// Words a part-timer must never be told about: profit, costs, Office stock, variance.
const BANNED = /\b(profit|untung|cost|costs|kos|margin|office|hq|variance|expected|jangkaan|fixed cost|team goal|bonus|bonus)\b/i

function pngSize(path: string): { w: number; h: number } | null {
  const b = readFileSync(path)
  const sig = '89504e470d0a1a0a'
  if (b.subarray(0, 8).toString('hex') !== sig) return null
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}

function sentences(s: string): number {
  return s.split(/[.!?]+(\s|$)/).filter((x) => x && x.trim()).length
}

// Topic table.
const topicNos = new Set<number>()
for (const t of data.topics) {
  topicNos.add(t.topic)
  if (!t.title_en || !t.title_bm) fail(`topic ${t.topic}: title missing a language`)
  if (!existsSync(join(guideDir, 'screens', t.folder))) fail(`topic ${t.topic}: folder screens/${t.folder} missing`)
}
// Part-timer guide: topics 1 to 14 (13 = Restock count, 14 = Opening count on the first day). Handover is split: 9 = Hand over (you are leaving), 10 = Take over
// (you are starting). Test mode is for the internal team and must not be in the guide.
for (let n = 1; n <= 14; n++) if (!topicNos.has(n)) fail(`topic ${n} missing from topics`)
if (data.topics.length !== 14) fail(`expected 14 topics, found ${data.topics.length}`)
for (const t of data.topics) {
  if (/test mode|mod ujian|test-mode/i.test(`${t.title_en} ${t.title_bm} ${t.folder}`)) fail(`topic ${t.topic}: test mode must not be in the part-timer guide`)
}
const handoverTitles = data.topics.filter((t) => t.topic === 9 || t.topic === 10).map((t) => t.title_en)
if (handoverTitles.length !== 2 || !/leaving/i.test(handoverTitles[0]) || !/starting/i.test(handoverTitles[1])) fail('topics 9 and 10 must be the leaving and starting handover topics')

// Steps.
const seen = new Set<string>()
const perTopic = new Map<number, number[]>()
for (const s of data.steps) {
  const id = String(s.id)
  if (seen.has(id)) fail(`${id}: duplicate id`)
  seen.add(id)
  const topic = s.topic as number
  const folder = data.topics.find((t) => t.topic === topic)?.folder
  const stepNo = s.step as number
  if (id !== `${String(topic).padStart(2, '0')}-${stepNo}`) fail(`${id}: id does not match topic ${topic} step ${stepNo}`)
  perTopic.set(topic, [...(perTopic.get(topic) ?? []), stepNo])
  for (const k of ['title_en', 'title_bm', 'text_en', 'text_bm', 'voice_en', 'voice_bm', 'image', 'image_tap']) {
    if (typeof s[k] !== 'string' || !(s[k] as string).trim()) fail(`${id}: ${k} is empty`)
  }
  for (const k of ['text_en', 'text_bm']) {
    const v = String(s[k])
    if (v.length > 160) fail(`${id}: ${k} is ${v.length} characters; a step line should be short`)
    if (/\d{4}/.test(v)) fail(`${id}: ${k} contains a 4-digit number (PIN-like): "${v}"`)
  }
  for (const k of ['voice_en', 'voice_bm']) {
    const v = String(s[k])
    if (sentences(v) > 2) fail(`${id}: ${k} has more than two sentences`)
    if (/\d{4}/.test(v)) fail(`${id}: ${k} contains a 4-digit number (PIN-like)`)
  }
  for (const k of ['title_en', 'title_bm', 'text_en', 'text_bm', 'voice_en', 'voice_bm']) {
    const m = BANNED.exec(String(s[k]))
    if (m) fail(`${id}: ${k} mentions a banned word "${m[0]}"`)
  }
  for (const k of ['image', 'image_tap']) {
    const rel = String(s[k])
    const abs = join(guideDir, rel)
    if (!existsSync(abs)) { fail(`${id}: ${k} file missing (${rel})`); continue }
    const size = pngSize(abs)
    if (!size) fail(`${id}: ${k} is not a PNG`)
    else if (size.w !== 780 || size.h !== 1688) fail(`${id}: ${k} is ${size.w}x${size.h}, expected 780x1688`)
    if (folder && !rel.includes(`/${folder}/`)) fail(`${id}: ${k} is not in its topic folder ${folder}`)
    const mirror = join(root, 'public', 'guides', 'cm', rel)
    if (!existsSync(mirror)) fail(`${id}: public mirror missing (${rel}); run npm run prebuild or node scripts/guides/sync-public.mjs`)
  }
}
for (const t of data.topics) {
  const nos = (perTopic.get(t.topic) ?? []).sort((a, b) => a - b)
  if (nos.length === 0) fail(`topic ${t.topic} has no steps`)
  nos.forEach((n, i) => { if (n !== i + 1) fail(`topic ${t.topic}: steps are not numbered 1..${nos.length}`) })
}

// Walkthrough cards.
if (data.walkthrough.length !== 5) fail(`walkthrough has ${data.walkthrough.length} cards, expected 5`)
for (const c of data.walkthrough) {
  const id = String(c.id)
  for (const k of ['title_en', 'title_bm', 'text_en', 'text_bm', 'voice_en', 'voice_bm', 'image', 'image_tap']) {
    if (typeof c[k] !== 'string' || !(c[k] as string).trim()) fail(`card ${id}: ${k} is empty`)
  }
  for (const k of ['image', 'image_tap']) {
    const abs = join(guideDir, String(c[k]))
    if (!existsSync(abs)) fail(`card ${id}: ${k} file missing (${c[k]})`)
    else if (pngSize(abs)?.w !== 780) fail(`card ${id}: ${k} is not 780 wide`)
  }
}

// Every PNG on disk belongs to a step or a card (no stale pictures).
const listed = new Set<string>([
  ...data.steps.flatMap((s) => [String(s.image), String(s.image_tap)]),
  ...data.walkthrough.flatMap((c) => [String(c.image), String(c.image_tap)]),
])
const screensDir = join(guideDir, 'screens')
if (existsSync(screensDir)) {
  for (const folder of readdirSync(screensDir)) {
    for (const f of readdirSync(join(screensDir, folder))) {
      const rel = `screens/${folder}/${f}`
      if (f.endsWith('.png') && !listed.has(rel)) fail(`${rel} is not used by any step or card`)
    }
  }
}

const count = { steps: data.steps.length, cards: data.walkthrough.length, images: listed.size }
if (failures.length) {
  console.error(`FAILED (${failures.length})`)
  for (const f of failures) console.error(' - ' + f)
  process.exit(1)
}
console.log(`PASS: ${count.steps} steps, ${count.cards} walkthrough cards, ${count.images} pictures; all checks passed`)
