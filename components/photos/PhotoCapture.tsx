'use client'

// A photo (required unless `optional`), taken with the phone camera. The image is compressed on the phone
// (lib/photos/compress.ts) before it is sent or queued; `value` is that JPEG data URL.
import { useRef, useState } from 'react'
import { Camera, RefreshCw } from 'lucide-react'
import { compressPhoto } from '@/lib/photos/compress'

export function PhotoCapture({ label, value, onChange, optional = false }: {
  label: string
  /** No red asterisk: the photo may be left out. */
  optional?: boolean
  value: string | null
  onChange: (dataUrl: string | null) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onFile(file: File | undefined) {
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      onChange(await compressPhoto(file))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That photo could not be read. Take it again.')
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <div>
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">{label}{!optional && <> <span className="text-red-600">*</span></>}</p>
      <input ref={input} type="file" accept="image/*" capture="environment" className="hidden"
        onChange={(e) => { void onFile(e.target.files?.[0]) }} />
      {value ? (
        <div className="relative rounded-xl overflow-hidden border border-gray-200 bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="Photo taken" className="w-full max-h-72 object-contain bg-gray-50" />
          <button type="button" onClick={() => input.current?.click()} disabled={busy}
            className="absolute bottom-2 right-2 h-10 px-3 rounded-lg bg-white/95 border border-gray-200 text-sm font-semibold flex items-center gap-1.5 shadow">
            <RefreshCw className="w-4 h-4" /> {busy ? 'Working…' : 'Retake'}
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => input.current?.click()} disabled={busy}
          className="w-full h-28 rounded-xl border-2 border-dashed border-gray-300 bg-white flex flex-col items-center justify-center gap-1 text-gray-700 active:bg-gray-50">
          <Camera className="w-7 h-7" />
          <span className="text-sm font-semibold">{busy ? 'Working…' : 'Take photo'}</span>
        </button>
      )}
      {error && <p className="mt-1.5 text-sm text-red-600">{error}</p>}
    </div>
  )
}
