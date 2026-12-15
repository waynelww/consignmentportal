// Test harness for the new event and packing components. Bundled by build.mjs and
// loaded by run-components.mjs. Every API call goes to a mock in the test; nothing real.
import React, { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { CopySendButtons } from '@/components/events/copy-send-buttons'
import { PackPhotos, type PackPhotoItem } from '@/components/layout/PackPhotos'
import { EndOfDaySummary } from '@/components/events/end-of-day-summary'
import { compressPhoto } from '@/lib/client/compress-photo'

const params = new URLSearchParams(location.search)
const mode = params.get('mode') ?? 'copy'

function Photos({ admin }: { admin: boolean }) {
  const [photos, setPhotos] = useState<PackPhotoItem[]>([])
  const load = useCallback(async () => {
    const r = await fetch('/api/events/e1/pack/photos')
    const b = await r.json()
    setPhotos(b.photos)
  }, [])
  useEffect(() => { load() }, [load])
  return (
    <PackPhotos
      photos={photos}
      uploadUrl="/api/events/e1/pack/photos"
      deleteUrl={admin ? (id) => `/api/events/e1/pack/photos/${id}` : undefined}
      onChanged={load}
    />
  )
}

function App() {
  if (mode === 'copy') {
    const text = params.get('text') ?? 'Hello crew 🎯 *Bold* & more?'
    return <CopySendButtons text={text} label="Crew brief" disabled={params.get('disabled') === '1'} />
  }
  if (mode === 'photos-admin') return <Photos admin />
  if (mode === 'photos-share') return <Photos admin={false} />
  if (mode === 'summary') {
    return (
      <EndOfDaySummary
        eventId="e1"
        startDate="2026-12-18"
        endDate="2026-12-20"
        isActive={params.get('active') !== '0'}
        isTest={params.get('test') === '1'}
      />
    )
  }
  return <div>unknown mode</div>
}

const w = window as unknown as { __compress: typeof compressPhoto }
w.__compress = compressPhoto

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <Toaster />
  </>,
)
