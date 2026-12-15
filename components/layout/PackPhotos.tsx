'use client'

// Packing photos, two stages: pack-out and pack-back. Used on the admin Checklist
// tab (can delete, logged) and on the setup team's share link (can add only).
// Photos are compressed in the browser before upload; the server checks the file.
import { useRef, useState } from 'react'
import { Camera, Loader2, Trash2, X } from 'lucide-react'
import { compressPhoto } from '@/lib/client/compress-photo'
import { PHOTO_MAX_PER_STAGE, PHOTO_STAGE_LABEL, type PhotoStage } from '@/lib/layout/pack-photos'
import { cn } from '@/lib/utils'

export interface PackPhotoItem { id: string; stage: PhotoStage; created_at: string; url: string | null }

export interface PackPhotosProps {
  photos: PackPhotoItem[]
  /** Upload endpoint: admin route or the share-link route. Receives stage + file. */
  uploadUrl: string
  /** Admin only: delete one photo (logged on the server). Omit on the share link. */
  deleteUrl?: (id: string) => string
  onChanged: () => void
  disabled?: boolean
}

export function PackPhotos({ photos, uploadUrl, deleteUrl, onChanged, disabled }: PackPhotosProps) {
  const [busy, setBusy] = useState<PhotoStage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const inputs = useRef<Record<PhotoStage, HTMLInputElement | null>>({ out: null, back: null })

  async function addFiles(stage: PhotoStage, files: FileList | null) {
    if (!files || files.length === 0) return
    setError(null)
    const have = photos.filter((p) => p.stage === stage).length
    const list = Array.from(files)
    if (have + list.length > PHOTO_MAX_PER_STAGE) {
      setError(`${PHOTO_STAGE_LABEL[stage]} holds ${PHOTO_MAX_PER_STAGE} photos. ${PHOTO_MAX_PER_STAGE - have} more allowed.`)
      return
    }
    setBusy(stage)
    let failed: string | null = null
    for (const f of list) {
      try {
        const blob = await compressPhoto(f)
        const form = new FormData()
        form.append('stage', stage)
        form.append('file', new File([blob], 'photo.jpg', { type: 'image/jpeg' }))
        const res = await fetch(uploadUrl, { method: 'POST', body: form })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) { failed = body.error || `Upload failed (${res.status})`; break }
      } catch (e) {
        failed = (e as Error).message || 'Upload failed'
        break
      }
    }
    setBusy(null)
    if (inputs.current[stage]) inputs.current[stage]!.value = ''
    if (failed) setError(failed)
    onChanged()
  }

  async function remove(id: string) {
    if (!deleteUrl) return
    if (!confirm('Delete this photo? The deletion is logged.')) return
    const res = await fetch(deleteUrl(id), { method: 'DELETE' })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { setError(body.error || 'Delete failed'); return }
    setOpen(null)
    onChanged()
  }

  const viewing = open ? photos.find((p) => p.id === open) : undefined

  return (
    <section className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-gray-900">Packing photos</h3>
        <p className="text-[11px] text-gray-500">Take a photo of the packed boxes at pack-out and at pack-back. Up to {PHOTO_MAX_PER_STAGE} per stage. Photos are compressed on your phone first.</p>
      </div>

      {(['out', 'back'] as PhotoStage[]).map((stage) => {
        const list = photos.filter((p) => p.stage === stage)
        const full = list.length >= PHOTO_MAX_PER_STAGE
        return (
          <div key={stage} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-gray-900">{PHOTO_STAGE_LABEL[stage]} <span className="font-normal text-gray-500">({list.length}/{PHOTO_MAX_PER_STAGE})</span></p>
              <label className={cn(
                'inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold',
                full || disabled || busy ? 'pointer-events-none opacity-50' : 'hover:bg-gray-50')}>
                {busy === stage ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}
                Add photos
                <input ref={(el) => { inputs.current[stage] = el }} type="file" accept="image/*" multiple className="sr-only"
                  disabled={full || !!disabled || !!busy}
                  onChange={(e) => addFiles(stage, e.target.files)} />
              </label>
            </div>
            {list.length === 0 ? (
              <p className="text-xs text-gray-400">No photos yet.</p>
            ) : (
              <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {list.map((p) => (
                  <li key={p.id} className="relative">
                    <button type="button" onClick={() => setOpen(p.id)} aria-label="View photo"
                      className="block aspect-square w-full overflow-hidden rounded-lg border border-gray-200 bg-gray-50">
                      {p.url
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={p.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                        : <span className="flex h-full items-center justify-center text-xs text-gray-400">No preview</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      })}

      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">{error}</p>}

      {viewing && (
        <div role="dialog" aria-label="Photo" className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 p-4" onClick={() => setOpen(null)}>
          <div className="flex w-full max-w-3xl justify-between pb-2 text-white text-sm" onClick={(e) => e.stopPropagation()}>
            <span>{PHOTO_STAGE_LABEL[viewing.stage]} · {new Date(viewing.created_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })}</span>
            <span className="flex items-center gap-3">
              {deleteUrl && (
                <button type="button" onClick={() => remove(viewing.id)} className="inline-flex items-center gap-1 text-red-200 hover:text-white">
                  <Trash2 size={16} /> Delete
                </button>
              )}
              <button type="button" onClick={() => setOpen(null)} aria-label="Close"><X size={18} /></button>
            </span>
          </div>
          {viewing.url
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={viewing.url} alt="" className="max-h-[80vh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
            : <p className="text-white text-sm">This photo cannot be shown.</p>}
        </div>
      )}
    </section>
  )
}
