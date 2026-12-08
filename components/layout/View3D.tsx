'use client'

// 3D view entry point. The three.js code lives in View3DScene and is loaded
// only here, on the client (ssr: false), so pages that never open the 3D view
// do not download it. Type-only imports from View3DScene are erased, so this
// file never pulls three into a bundle.

import dynamic from 'next/dynamic'
import { Loader2 } from 'lucide-react'
import type { ColourRef } from '@/lib/layout/scene3d'
import type { LayoutContent } from '@/lib/layout/types'
import type { PegFixture } from '@/lib/layout/pegboard-view'
import type { HookPairs } from '@/lib/layout/hooks'

export interface View3DProps {
  /** The saved layout content (the same shape the editor saves). */
  content: LayoutContent
  /** Fixtures, with style and recipe for pegboard racks. Recipe lines may carry part_name (public view). */
  fixtures: PegFixture[]
  colours: ColourRef[]
  eventName: string
  /** 'phone-off': sock photos on, except on phones. 'off': always off to start. */
  photos: 'phone-off' | 'off'
  /** A short note shown above the picture, e.g. unsaved changes. */
  note?: string | null
  /** Parts by id and name (admin view). Optional: recipe part names are used when this is missing. */
  parts?: { id: string; name: string }[] | null
  /** Pairs per hook (settings). Optional: the code defaults are used when this is missing. */
  hookPairs?: HookPairs | null
}

export const View3D = dynamic<View3DProps>(
  () => import('./View3DScene').then((m) => m.View3DScene),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center gap-2 py-10 text-sm text-gray-500">
        <Loader2 size={16} className="animate-spin" /> Loading 3D view…
      </div>
    ),
  },
)
