'use client'

import { useRef, useState } from 'react'
import { formatMytDate } from '@/lib/crm/codes'
import { PRIVACY_NOTICE, PRIVACY_CONSENT_TEXT, DRAW_CONSENT_TEXT, NOTICE_STATUS } from '@/lib/crm/privacy-notice'

type Lang = 'en' | 'ms'
type StoreType = 'official' | 'consignment' | 'pop_up' | 'gym'
interface Store { id: string; name: string; type: StoreType }
interface Created { status: 'created'; voucher: { code: string; expires_at: string; percent: number; min_spend: number; shop_url: string } }
interface Existing { status: 'existing'; masked_code: string; expires_at: string }

const L = {
  en: {
    heading: 'Get your Xocks Card',
    sub: '10% off your next order. One card per person.',
    name: 'First name', wa: 'WhatsApp number', email: 'Email', birth: 'Birthday month', pick: 'Choose a month',
    where: 'Where did you get this card?', chooseErr: 'Choose where you got your card.', gotAt: 'Got it at:', change: 'change',
    partner: 'Partner shops', search: 'Type the shop name', noMatch: 'No shop matches that name.',
    noStores: 'Card points are not set up yet. Please ask the crew.',
    privacy: 'Privacy notice', showNotice: 'Read the privacy notice', hideNotice: 'Hide the privacy notice',
    draw: 'Enter me into the monthly lucky draw',
    drawNote: 'This consent is required to join the monthly lucky draw. Leave it unticked if you do not want to join.',
    submit: 'Get my Xocks Card', sending: 'Creating your card…',
    needPrivacy: 'Please tick the privacy notice to register.',
    cardTitle: 'Xocks Card', code: 'Your code', copy: 'Copy code', copied: 'Copied',
    expires: 'Valid until', shop: 'Shop now', shopHelp: 'Opens xocks.co with your code applied.',
    cmTitle: 'Using it at Central Market?', cmBody: 'Show this screen to the crew at the Xocks kiosk.',
    terms: (pct: number, min: number) => `Valid once. ${pct}% off the whole order, minimum spend RM${min}. Online at xocks.co, or in person only at the Xocks kiosk in Central Market. Not valid at consignment shops or pop-ups.`,
    existingTitle: 'You already have a Xocks Card', existingBody: 'Your code is shown partly for your safety.',
    sendCode: 'Send me my code', soon: 'Coming soon',
  },
  ms: {
    heading: 'Dapatkan Xocks Card anda',
    sub: 'Diskaun 10% untuk pesanan seterusnya. Satu kad setiap orang.',
    name: 'Nama pertama', wa: 'Nombor WhatsApp', email: 'Emel', birth: 'Bulan hari lahir', pick: 'Pilih bulan',
    where: 'Di mana anda dapat kad ini?', chooseErr: 'Pilih di mana anda dapat kad anda.', gotAt: 'Diperoleh di:', change: 'tukar',
    partner: 'Kedai rakan kongsi', search: 'Taip nama kedai', noMatch: 'Tiada kedai sepadan dengan nama itu.',
    noStores: 'Tempat kad belum ditetapkan. Sila tanya kru.',
    privacy: 'Notis privasi', showNotice: 'Baca notis privasi', hideNotice: 'Sembunyikan notis privasi',
    draw: 'Masukkan saya ke dalam cabutan bertuah bulanan',
    drawNote: 'Persetujuan ini diperlukan untuk menyertai cabutan bertuah bulanan. Biarkan tidak ditanda jika anda tidak mahu menyertai.',
    submit: 'Dapatkan Xocks Card saya', sending: 'Sedang mencipta kad anda…',
    needPrivacy: 'Sila tanda notis privasi untuk mendaftar.',
    cardTitle: 'Xocks Card', code: 'Kod anda', copy: 'Salin kod', copied: 'Disalin',
    expires: 'Sah sehingga', shop: 'Beli sekarang', shopHelp: 'Buka xocks.co dengan kod anda digunakan.',
    cmTitle: 'Guna di Central Market?', cmBody: 'Tunjukkan skrin ini kepada kru di kiosk Xocks.',
    terms: (pct: number, min: number) => `Sah sekali guna. Diskaun ${pct}% untuk keseluruhan pesanan, belanja minimum RM${min}. Secara dalam talian di xocks.co, atau secara fizikal hanya di kiosk Xocks di Central Market. Tidak sah di kedai konsinan atau pop-up.`,
    existingTitle: 'Anda sudah mempunyai Xocks Card', existingBody: 'Kod anda ditunjukkan separa untuk keselamatan anda.',
    sendCode: 'Hantar kod saya', soon: 'Akan datang',
  },
} as const

const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ms: ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'],
}

export function CardRegister({ stores, src }: { stores: Store[]; src: string | null }) {
  const [lang, setLang] = useState<Lang>('en')
  const t = L[lang]
  const [form, setForm] = useState({ first_name: '', whatsapp: '', email: '', birthday_month: '', store_id: '' })
  const [privacyOk, setPrivacyOk] = useState(false)
  const [drawOk, setDrawOk] = useState(false)
  const [showNotice, setShowNotice] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Created | Existing | null>(null)
  const [copied, setCopied] = useState(false)
  const [storeErr, setStoreErr] = useState(false)
  const [shopQuery, setShopQuery] = useState('')
  const pickerRef = useRef<HTMLDivElement>(null)
  const groupRef = useRef<HTMLDivElement>(null)

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  // Location picker. Official, pop-ups and gyms are one-tap buttons (server order: sort, then name).
  // Partner shops (consignment) are filtered by the search box and listed alphabetically.
  const taps = (['official', 'pop_up', 'gym'] as StoreType[]).flatMap((type) => stores.filter((s) => s.type === type))
  const q = shopKey(shopQuery)
  const partners = stores
    .filter((s) => s.type === 'consignment' && (!q || shopKey(s.name).includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name))
  const selected = stores.find((s) => s.id === form.store_id) ?? null
  const visible = [...taps, ...partners]
  // Roving tabindex: the selected option, or the first visible one, is reachable with Tab.
  const focusId = visible.some((s) => s.id === form.store_id) ? form.store_id : visible[0]?.id

  function pick(id: string) {
    setForm((f) => ({ ...f, store_id: id }))
    setStoreErr(false)
  }

  function clearStore() {
    setForm((f) => ({ ...f, store_id: '' }))
    setTimeout(() => groupRef.current?.querySelector<HTMLElement>('[role="radio"]')?.focus(), 0)
  }

  function focusPicker() {
    pickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    groupRef.current?.querySelector<HTMLElement>('[role="radio"]')?.focus({ preventScroll: true })
  }

  // Arrow keys move and select within the radio group (WAI-ARIA radio pattern).
  function onRadioKey(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(e.key)) return
    e.preventDefault()
    const nodes = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])
    const i = nodes.indexOf(e.currentTarget)
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
    const next = nodes[(i + step + nodes.length) % nodes.length]
    if (next) { next.focus(); next.click() }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!form.store_id) { setStoreErr(true); focusPicker(); return }
    if (!privacyOk) { setError(t.needPrivacy); return }
    setBusy(true)
    try {
      const res = await fetch('/api/crm/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          first_name: form.first_name,
          whatsapp: form.whatsapp,
          email: form.email,
          birthday_month: Number(form.birthday_month),
          store_id: form.store_id,
          src,
          lucky_draw_opt_in: drawOk,
          privacy_accepted: true,
          lang,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        const msg = json?.error
        setError(typeof msg === 'string' ? msg : 'Something went wrong. Please try again.')
        return
      }
      setResult(json as Created | Existing)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch {
      setError('No connection. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function copyCode(code: string) {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { /* ignore */ }
  }

  const notice = PRIVACY_NOTICE[lang]

  return (
    <main className="min-h-[100dvh] bg-[#0b0b0b] text-white">
      <div className="mx-auto max-w-md px-5 py-8">
        <div className="flex items-center justify-between">
          <span className="text-[#FFD700] font-black text-2xl tracking-tighter">XOCKS</span>
          <div className="flex rounded-full border border-white/20 text-xs overflow-hidden">
            {(['en', 'ms'] as Lang[]).map((l) => (
              <button key={l} type="button" onClick={() => setLang(l)}
                className={`px-3 py-1 ${lang === l ? 'bg-[#FFD700] text-black font-semibold' : 'text-white/70'}`}>
                {l === 'en' ? 'English' : 'Malay'}
              </button>
            ))}
          </div>
        </div>

        {!result && (
          <>
            <h1 className="mt-8 text-3xl font-black tracking-tight">{t.heading}</h1>
            <p className="mt-2 text-white/70 text-sm">{t.sub}</p>

            <form onSubmit={submit} className="mt-6 space-y-4">
              <Field label={t.name}>
                <input required value={form.first_name} onChange={set('first_name')} maxLength={40} className={input} autoComplete="given-name" />
              </Field>
              <Field label={t.wa}>
                <input required inputMode="tel" value={form.whatsapp} onChange={set('whatsapp')} placeholder="012-345 6789" className={input} autoComplete="tel" />
              </Field>
              <Field label={t.email}>
                <input required type="email" value={form.email} onChange={set('email')} className={input} autoComplete="email" />
              </Field>
              <Field label={t.birth}>
                <select required value={form.birthday_month} onChange={set('birthday_month')} className={input}>
                  <option value="">{t.pick}</option>
                  {MONTHS[lang].map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
              </Field>
              <div ref={pickerRef} className="scroll-mt-6">
                <p id="card-where-label" className="mb-1.5 block text-sm text-white/80">{t.where}</p>
                {!stores.length ? (
                  <p className="text-sm text-amber-300">{t.noStores}</p>
                ) : (
                  <>
                    {selected && (
                      <div role="status" className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-[#FFD700]/60 bg-[#FFD700]/10 px-4 py-3 text-sm">
                        <span>{t.gotAt} <strong>{selected.name}</strong></span>
                        <button type="button" onClick={clearStore} className="min-h-[44px] px-2 font-semibold text-[#FFD700] underline">{t.change}</button>
                      </div>
                    )}
                    <div ref={groupRef} role="radiogroup" aria-labelledby="card-where-label" className="space-y-2">
                      {taps.map((s) => (
                        <PickOption key={s.id} store={s} big checked={form.store_id === s.id} focusable={focusId === s.id}
                          onPick={pick} onKey={onRadioKey} />
                      ))}
                      <div className="pt-4">
                        <p className="text-xs uppercase tracking-wide text-white/50">{t.partner}</p>
                        <label htmlFor="card-shop-search" className="mt-2 block text-sm text-white/80">{t.search}</label>
                        <input id="card-shop-search" type="search" value={shopQuery} onChange={(e) => setShopQuery(e.target.value)}
                          className={`${input} mt-1.5 text-base`} autoComplete="off" autoCorrect="off" autoCapitalize="words"
                          spellCheck={false} enterKeyHint="search" />
                        {/* Fixed height so the page does not jump as the list changes or the keyboard opens. */}
                        <div className="mt-2 h-64 space-y-2 overflow-y-auto pr-1">
                          {partners.length ? partners.map((s) => (
                            <PickOption key={s.id} store={s} checked={form.store_id === s.id} focusable={focusId === s.id}
                              onPick={pick} onKey={onRadioKey} />
                          )) : (
                            <p className="px-1 py-3 text-sm text-white/60">{t.noMatch}</p>
                          )}
                        </div>
                      </div>
                    </div>
                    {storeErr && <p role="alert" className="mt-2 rounded-lg border border-red-400/40 bg-red-500/15 px-3 py-2 text-sm text-red-200">{t.chooseErr}</p>}
                  </>
                )}
              </div>

              <div className="rounded-2xl border border-white/15 bg-white/5 p-4 space-y-3">
                <p className="text-xs uppercase tracking-wide text-white/50">{t.privacy}</p>
                <button type="button" onClick={() => setShowNotice((s) => !s)} className="text-sm underline text-[#FFD700]">
                  {showNotice ? t.hideNotice : t.showNotice}
                </button>
                {showNotice && (
                  <div className="max-h-64 overflow-y-auto text-xs leading-relaxed text-white/80 space-y-2 border-t border-white/10 pt-3">
                    <p className="font-semibold text-white">{notice.title}</p>
                    {notice.body.map((p) => <p key={p}>{p}</p>)}
                  </div>
                )}
                <label className="flex gap-3 items-start text-sm">
                  <input type="checkbox" checked={privacyOk} onChange={(e) => setPrivacyOk(e.target.checked)} className="mt-1 h-4 w-4 accent-[#FFD700]" />
                  <span>{PRIVACY_CONSENT_TEXT[lang]}</span>
                </label>
                <label className="flex gap-3 items-start text-sm">
                  <input type="checkbox" checked={drawOk} onChange={(e) => setDrawOk(e.target.checked)} className="mt-1 h-4 w-4 accent-[#FFD700]" />
                  <span>
                    {DRAW_CONSENT_TEXT[lang]}
                    <span className="block text-xs text-white/60 mt-1">{t.drawNote}</span>
                  </span>
                </label>
              </div>

              {error && <p role="alert" className="rounded-lg bg-red-500/15 border border-red-400/40 px-3 py-2 text-sm text-red-200">{error}</p>}

              <button type="submit" disabled={busy || !stores.length}
                className="w-full rounded-full bg-[#FFD700] py-3.5 font-bold text-black disabled:opacity-50">
                {busy ? t.sending : t.submit}
              </button>
              {NOTICE_STATUS === 'DRAFT' && <p className="text-center text-[11px] text-white/40">DRAFT privacy notice</p>}
            </form>
          </>
        )}

        {result?.status === 'created' && (
          <CardView t={t} code={result.voucher.code} expires={result.voucher.expires_at} percent={result.voucher.percent}
            minSpend={result.voucher.min_spend} shopUrl={result.voucher.shop_url} copied={copied} onCopy={() => copyCode(result.voucher.code)} />
        )}

        {result?.status === 'existing' && (
          <div className="mt-8 space-y-4">
            <h1 className="text-2xl font-black">{t.existingTitle}</h1>
            <p className="text-white/70 text-sm">{t.existingBody}</p>
            <div className="rounded-2xl bg-gradient-to-br from-[#FFD700] to-[#b8860b] p-5 text-black">
              <p className="text-xs uppercase tracking-wide opacity-70">{t.cardTitle}</p>
              <p className="mt-3 font-mono text-xl tracking-widest">{result.masked_code}</p>
              <p className="mt-3 text-xs">{t.expires} {formatMytDate(new Date(result.expires_at))}</p>
            </div>
            <button type="button" disabled className="w-full rounded-full border border-white/20 py-3 text-white/50">
              {t.sendCode} · {t.soon}
            </button>
          </div>
        )}
      </div>
    </main>
  )
}

function CardView({ t, code, expires, percent, minSpend, shopUrl, copied, onCopy }: {
  t: (typeof L)[Lang]; code: string; expires: string; percent: number; minSpend: number; shopUrl: string; copied: boolean; onCopy: () => void
}) {
  return (
    <div className="mt-8 space-y-5">
      <div className="rounded-3xl bg-gradient-to-br from-[#FFD700] via-[#f5c400] to-[#b8860b] p-6 text-black shadow-xl">
        <div className="flex items-center justify-between">
          <span className="font-black text-xl tracking-tight">XOCKS</span>
          <span className="text-xs font-semibold uppercase tracking-wide">{t.cardTitle}</span>
        </div>
        <p className="mt-8 text-xs uppercase tracking-wide opacity-70">{t.code}</p>
        <p className="mt-1 font-mono text-2xl font-bold tracking-widest break-all">{code}</p>
        <div className="mt-6 flex items-end justify-between text-sm">
          <span>{t.expires} <strong>{formatMytDate(new Date(expires))}</strong></span>
          <span className="font-bold">{percent}% OFF</span>
        </div>
      </div>

      <button type="button" onClick={onCopy} className="w-full rounded-full border border-white/25 py-3 font-semibold">
        {copied ? t.copied : t.copy}
      </button>
      <a href={shopUrl} target="_blank" rel="noopener noreferrer"
        className="block w-full rounded-full bg-[#FFD700] py-3.5 text-center font-bold text-black">
        {t.shop}
      </a>
      <p className="text-center text-xs text-white/50">{t.shopHelp}</p>

      <div className="rounded-2xl border border-white/15 bg-white/5 p-4 text-sm">
        <p className="font-semibold">{t.cmTitle}</p>
        <p className="mt-1 text-white/75">{t.cmBody}</p>
      </div>
      <p className="text-xs leading-relaxed text-white/50">{t.terms(percent, minSpend)}</p>
    </div>
  )
}

const input = 'w-full rounded-xl border border-white/15 bg-white/5 px-3.5 py-3 text-white outline-none focus:border-[#FFD700]'

// Search key: lower case, accents removed, everything except letters and digits dropped
// (spaces, "•", hyphens). "Burrow • Skate" and "burrowskate" both match "Burrow Skateshop".
function shopKey(s: string) {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '')
}

function PickOption({ store, big, checked, focusable, onPick, onKey }: {
  store: Store; big?: boolean; checked: boolean; focusable: boolean
  onPick: (id: string) => void; onKey: (e: React.KeyboardEvent<HTMLButtonElement>) => void
}) {
  return (
    <button type="button" role="radio" aria-checked={checked} tabIndex={focusable ? 0 : -1}
      onClick={() => onPick(store.id)} onKeyDown={onKey}
      className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border text-left ${
        big ? 'px-4 py-4 text-base font-semibold' : 'px-4 py-3 text-sm'
      } ${checked ? 'border-[#FFD700] bg-[#FFD700]/15 text-[#FFD700]' : 'border-white/15 bg-white/5 text-white active:bg-white/10'}`}>
      <span>{store.name}</span>
      {checked && <span aria-hidden="true">✓</span>}
    </button>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm text-white/80">{label}</span>
      {children}
    </label>
  )
}
