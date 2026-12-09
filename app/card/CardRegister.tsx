'use client'

import { useState } from 'react'
import { formatMytDate } from '@/lib/crm/codes'
import { PRIVACY_NOTICE, PRIVACY_CONSENT_TEXT, DRAW_CONSENT_TEXT, NOTICE_STATUS } from '@/lib/crm/privacy-notice'

type Lang = 'en' | 'ms'
interface Store { id: string; name: string }
interface Created { status: 'created'; voucher: { code: string; expires_at: string; percent: number; min_spend: number; shop_url: string } }
interface Existing { status: 'existing'; masked_code: string; expires_at: string }

const L = {
  en: {
    heading: 'Get your Xocks Card',
    sub: '10% off your next order. One card per person.',
    name: 'First name', wa: 'WhatsApp number', email: 'Email', birth: 'Birthday month', pick: 'Choose a month',
    where: 'Where did you get this card?', choose: 'Choose one', noStores: 'Card points are not set up yet. Please ask the crew.',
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
    where: 'Di mana anda dapat kad ini?', choose: 'Pilih satu', noStores: 'Tempat kad belum ditetapkan. Sila tanya kru.',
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

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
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
                {l === 'en' ? 'English' : 'Bahasa'}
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
              <Field label={t.where}>
                {stores.length ? (
                  <select required value={form.store_id} onChange={set('store_id')} className={input}>
                    <option value="">{t.choose}</option>
                    {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                ) : (
                  <p className="text-sm text-amber-300">{t.noStores}</p>
                )}
              </Field>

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

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm text-white/80">{label}</span>
      {children}
    </label>
  )
}
