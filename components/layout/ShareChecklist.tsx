'use client'

// Packing checklist on the view-only share page (no login). The setup team
// types their name once (kept on this device), then ticks lines or types
// counts. Every write is stamped with that name on the server. Big tap targets,
// one column on a phone. No owned quantities, no losses, no names of others.

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PACK_STAGE_LABELS, stageKeysOrDefault, type PackStage } from '@/lib/layout/pack'
import { PART_VARIANT_LABELS } from '@/lib/layout/parts'
import type { PublicLayoutView } from '@/lib/layout/view-types'
import { checklistWhen, getJson, postJson } from '@/lib/layout/checklist-format'
import { PackPhotos, type PackPhotoItem } from '@/components/layout/PackPhotos'
import { photoCountLine, type PhotoStage } from '@/lib/layout/pack-photos'

type Checklist = PublicLayoutView['checklist']
type Line = Checklist['lines'][number]

const NAME_KEY = 'xcms_layout_setup_name'

function readSavedName(): string | null {
  try {
    const v = window.localStorage.getItem(NAME_KEY)
    return v && v.trim() ? v.trim() : null
  } catch {
    return null // private mode can throw; the name then lasts for this visit only
  }
}

function storeName(name: string) {
  try {
    window.localStorage.setItem(NAME_KEY, name)
  } catch {
    /* not saved on this device; the name still works until the page is closed */
  }
}

/** 1 to 40 characters, with at least one letter. */
export function isValidSetupName(n: string): boolean {
  const t = n.trim()
  return t.length >= 1 && t.length <= 40 && /\p{L}/u.test(t)
}

export function ShareChecklist({ token, initial, stageKeys: stageKeysProp, photoCounts: photoCountsProp }: { token: string; initial: Checklist; stageKeys?: PackStage[]; photoCounts?: Record<PhotoStage, number> }) {
  // Older responses have no stage_keys: fall back to all three stages instead of crashing.
  const stageKeys = stageKeysOrDefault(stageKeysProp)
  const [cl, setCl] = useState<Checklist>(initial)
  const [photoCounts, setPhotoCounts] = useState<Record<PhotoStage, number>>(photoCountsProp ?? { out: 0, back: 0 })
  const [photos, setPhotos] = useState<PackPhotoItem[]>([])
  // Share link: the setup team can see and add photos, never delete.
  const loadPhotos = useCallback(async () => {
    const r = await fetch(`/api/layout-view/${encodeURIComponent(token)}/photos`).catch(() => null)
    if (!r || !r.ok) return
    const body = await r.json().catch(() => ({}))
    setPhotos(Array.isArray(body.photos) ? body.photos : [])
    if (body.counts) setPhotoCounts(body.counts)
  }, [token])
  useEffect(() => { loadPhotos() }, [loadPhotos])
  const [name, setName] = useState<string | null>(null)
  const [nameReady, setNameReady] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [draft, setDraft] = useState('')
  const [nameErr, setNameErr] = useState(false)
  const [stage, setStage] = useState<PackStage>(stageKeys[0] ?? 'packed_office')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const saved = readSavedName()
    setName(saved)
    setDraft(saved ?? '')
    setNameReady(true)
  }, [])

  async function reload() {
    const r = await getJson<PublicLayoutView>(`/api/layout-view/${encodeURIComponent(token)}`)
    if (r.ok) { setCl(r.data.checklist); setPhotoCounts(r.data.photo_counts) }
    else setError(r.error)
  }

  function submitName(e: FormEvent) {
    e.preventDefault()
    if (!isValidSetupName(draft)) { setNameErr(true); return }
    const clean = draft.trim()
    storeName(clean)
    setName(clean)
    setNameErr(false)
    setEditingName(false)
  }

  async function setCount(line: Line, qty: number) {
    if (!name) { setEditingName(true); return }
    const key = `${stage}|${line.part_id}`
    setBusy(key)
    setError(null)
    const r = await postJson(`/api/layout-view/${encodeURIComponent(token)}/pack`, { stage, part_id: line.part_id, qty, name })
    if (!r.ok) {
      setBusy(null)
      setError(r.error)
      if (r.status === 409) await reload()
      return
    }
    await reload()
    setBusy(null)
  }

  const stages = stageKeys.map((k) => cl.stages.find((s) => s.stage === k)).filter((s): s is Checklist['stages'][number] => !!s)
  const active = cl.stages.find((s) => s.stage === stage)
  const activeNote = active?.layout.note
  const nameMissing = nameReady && !name

  return (
    <div className="space-y-4">
      {/* Name first */}
      {nameReady && (nameMissing || editingName) && (
        <form onSubmit={submitName} className="space-y-2 rounded-xl border border-gray-200 bg-gray-50 p-4">
          <label htmlFor="setup-name" className="block text-base font-semibold text-gray-900">Your name</label>
          <p className="text-sm text-gray-600">Type your name once. It is saved on this device and stamped on every tick.</p>
          <input
            id="setup-name"
            value={draft}
            onChange={(e) => { setDraft(e.target.value); setNameErr(false) }}
            maxLength={40}
            autoComplete="name"
            placeholder="e.g. Aisyah"
            className="h-12 w-full rounded-lg border border-gray-300 bg-white px-3 text-base"
          />
          {nameErr && <p className="text-sm text-red-600">Type your name (letters, up to 40 characters).</p>}
          <div className="flex gap-2">
            <button type="submit" className="h-12 flex-1 rounded-lg bg-[#0A0A0A] px-4 text-base font-semibold text-[#FFD700]">Save name</button>
            {editingName && (
              <button type="button" onClick={() => { setEditingName(false); setDraft(name ?? ''); setNameErr(false) }}
                className="h-12 rounded-lg bg-white px-4 text-base font-semibold text-gray-700 ring-1 ring-gray-300">Cancel</button>
            )}
          </div>
        </form>
      )}
      {nameReady && name && !editingName && (
        <p className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-700">
          <span>Ticking as <strong>{name}</strong></span>
          <button type="button" onClick={() => setEditingName(true)} className="min-h-[48px] px-2 font-semibold text-gray-900 underline">Change name</button>
        </p>
      )}

      {/* Progress per stage */}
      <div className="grid gap-2 sm:grid-cols-3">
        {stages.map((s) => {
          const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0
          const on = s.stage === stage
          return (
            <button key={s.stage} type="button" onClick={() => setStage(s.stage)} aria-pressed={on}
              className={cn('min-h-[48px] rounded-xl border p-3 text-left', on ? 'border-[#0A0A0A] bg-white ring-1 ring-[#0A0A0A]' : 'border-gray-200 bg-white')}>
              <span className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-gray-900">{PACK_STAGE_LABELS[s.stage]}</span>
                <span className="text-base font-bold tabular-nums text-gray-900">{s.done}/{s.total}</span>
              </span>
              <span className="mt-2 block h-2 overflow-hidden rounded bg-gray-100">
                <span className="block h-2 rounded bg-[#0A0A0A]" style={{ width: `${pct}%` }} />
              </span>
            </button>
          )
        })}
      </div>

      <p className="text-sm font-semibold tabular-nums text-gray-700" data-testid="photo-count-line">{photoCountLine(photoCounts)}</p>
      <PackPhotos photos={photos} uploadUrl={`/api/layout-view/${encodeURIComponent(token)}/photos`} onChanged={() => { loadPhotos(); reload() }} />

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      {cl.warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3">
          {cl.warnings.map((w, i) => <p key={`${i}-${w}`} className="text-sm text-amber-900">{w}</p>)}
        </div>
      )}

      {active && (
        <div className="space-y-3">
          {active.started_at && (
            <p className="text-xs text-gray-500">Started {checklistWhen(active.started_at)}</p>
          )}
          {activeNote === 'changed' && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-semibold">Layout changed since packing started</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {active.layout.changes.added.map((a, i) => <li key={`a${i}`}>Added: {a}</li>)}
                {active.layout.changes.removed.map((r, i) => <li key={`r${i}`}>Removed: {r}</li>)}
                {active.layout.changes.changed.map((c, i) => <li key={`c${i}`}>Changed: {c}</li>)}
              </ul>
            </div>
          )}
          {activeNote === 'saved' && (
            <p className="rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-600">Layout saved since, parts list the same</p>
          )}

          {cl.lines.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-500">No lines on this layout yet.</p>
          ) : (
            <ul className="space-y-2">
              {cl.lines.map((line) => (
                <LineRow
                  key={line.part_id}
                  stage={stage}
                  line={line}
                  noName={!name}
                  busy={busy === `${stage}|${line.part_id}`}
                  disabled={busy !== null}
                  onSet={(qty) => setCount(line, qty)}
                />
              ))}
            </ul>
          )}
          {stage === 'packed_back' && (
            <p className="text-xs text-gray-500">Enter how many came back. Anything short shows as missing.</p>
          )}
        </div>
      )}
    </div>
  )
}

function LineRow({ stage, line, noName, busy, disabled, onSet }: {
  stage: PackStage; line: Line; noName: boolean; busy: boolean; disabled: boolean; onSet: (qty: number) => void
}) {
  const c = line.counts[stage]
  const qty = c?.qty ?? 0
  const done = qty >= line.needed
  const locked = disabled || noName
  const status =
    stage === 'packed_back' && line.kind === 'consumable'
      ? (c ? `${Math.max(0, line.needed - c.qty)} used up (not a loss)` : 'Count what is left back')
    : stage === 'packed_back'
      ? (line.missing === null ? 'Not counted back yet' : line.missing > 0 ? `Missing ${line.missing}` : 'All back')
      : (qty === 0 ? 'Not packed' : done ? 'Packed' : `Partial: ${qty} of ${line.needed}`)

  return (
    <li className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-gray-100">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-base font-semibold text-gray-900">{line.name}</p>
          <p className="mt-0.5 text-xs text-gray-500">
            <span className="rounded bg-gray-100 px-1.5 py-0.5 font-semibold text-gray-700">{PART_VARIANT_LABELS[line.size_variant]}</span>{' '}
            {line.edited ? `Bring ${line.needed} of ${line.recipe} (edited)` : `Needed ${line.needed}`}
          </p>
          <p className={cn('mt-1 text-sm', stage === 'packed_back' && line.missing ? 'font-bold text-red-700' : 'text-gray-700')}>{status}</p>
          {c && <p className="text-[11px] text-gray-500">{checklistWhen(c.at)}</p>}
        </div>
        <button
          type="button"
          disabled={locked}
          aria-pressed={done}
          onClick={() => onSet(done ? 0 : line.needed)}
          className={cn(
            'flex h-12 min-w-[7rem] shrink-0 items-center justify-center gap-2 rounded-xl px-4 text-base font-semibold disabled:opacity-40',
            done ? 'bg-green-600 text-white' : 'bg-[#0A0A0A] text-[#FFD700]',
          )}
        >
          {busy ? <Loader2 size={18} className="animate-spin" /> : done ? <Check size={18} /> : null}
          {done ? (stage === 'packed_back' ? 'Back' : 'Ticked') : (stage === 'packed_back' ? 'All back' : 'Tick')}
        </button>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
        <span className="text-sm text-gray-600">{stage === 'packed_back' ? 'Came back' : 'Count'}</span>
        <CountField label={`${line.name} ${stage === 'packed_back' ? 'came back' : 'count'}`} value={qty} max={line.needed} disabled={locked} onSave={onSet} />
      </div>
      {noName && <p className="mt-2 text-xs text-gray-500">Type your name above to tick.</p>}
    </li>
  )
}

function CountField({ label, value, max, disabled, onSave }: { label: string; value: number; max: number; disabled: boolean; onSave: (qty: number) => void }) {
  const [text, setText] = useState(String(value))
  const [bad, setBad] = useState(false)
  useEffect(() => { setText(String(value)); setBad(false) }, [value])

  function commit() {
    const t = text.trim()
    const n = t === '' ? NaN : Number(t)
    if (!Number.isInteger(n) || n < 0 || n > max) {
      setBad(true)
      setText(String(value))
      return
    }
    setBad(false)
    if (n !== value) onSave(n)
  }

  return (
    <span className="flex flex-col items-end">
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        aria-label={label}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        className="h-12 w-24 rounded-lg border border-gray-300 bg-white px-3 text-right text-base disabled:opacity-40"
      />
      {bad && <span className="mt-1 text-xs text-red-600">Enter 0 to {max}</span>}
    </span>
  )
}
