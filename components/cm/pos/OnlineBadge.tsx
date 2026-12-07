'use client'

import { cn } from '@/lib/utils'

export function OnlineBadge({ online }: { online: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs font-semibold',
      online ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-200 text-gray-700')}>
      <span className={cn('w-2 h-2 rounded-full', online ? 'bg-emerald-500' : 'bg-gray-500')} />
      {online ? 'Online' : 'Offline'}
    </span>
  )
}
