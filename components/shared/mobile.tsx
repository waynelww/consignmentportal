'use client'

// Phone layout helpers for admin pages. Layout only: nothing here fetches, saves or changes data.
// Rules (docs/OPERATOR_HANDBOOK.md, "Phone layout rules"):
//   - Below 1024 px every helper switches to its phone form; at 1024 px and up it renders exactly
//     the classes the page passes in, so the desktop layout does not change.
//   - Wide tables scroll inside their own box (ResponsiveTable), never the page.
//   - Dialogs fit the screen and scroll inside (Modal); the main button stays reachable
//     (StickyActionBar).

import { useState, type ReactNode } from 'react'
import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'

// ── Modal ─────────────────────────────────────────────────────────────────────────────────────

interface ModalProps {
  /** The panel's own classes (width, padding, radius), as the page had them. */
  className?: string
  /** Extra classes for the dark backdrop (e.g. a z-index). */
  overlayClassName?: string
  /** Accessible name for the dialog. */
  label?: string
  /** false when the panel is already a flex column with its own scrolling body and fixed footer. */
  scrollInside?: boolean
  /** Kept from pages whose backdrop already closed the dialog on tap. */
  onBackdrop?: () => void
  children: ReactNode
}

/**
 * A dialog shell: dark backdrop + white panel. On a phone the panel is a bottom sheet no taller
 * than the screen and scrolls inside; at 1024 px and up it is the centred panel it always was.
 * It adds no close-on-backdrop or keyboard behaviour: the page's own buttons still decide that.
 */
export function Modal({ className, overlayClassName, label, scrollInside = true, onBackdrop, children }: ModalProps) {
  return (
    <div
      className={cn(
        'fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4',
        'max-sm:items-end max-sm:p-0',
        overlayClassName,
      )}
      onClick={onBackdrop}
    >
      <div
        onClick={onBackdrop ? (e) => e.stopPropagation() : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={cn(
          'bg-white rounded-xl shadow-2xl w-full',
          className,
          'max-lg:max-h-[calc(100dvh-2rem)]',
          scrollInside && 'max-lg:overflow-y-auto max-lg:overscroll-contain',
          'max-sm:max-w-none max-sm:max-h-[calc(100dvh-0.75rem)] max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:pb-[max(env(safe-area-inset-bottom),1.5rem)]',
        )}
      >
        {children}
      </div>
    </div>
  )
}

// ── StickyActionBar ───────────────────────────────────────────────────────────────────────────

interface StickyActionBarProps {
  /** The row's own classes (e.g. "flex gap-3 mt-5"), kept as they are on desktop. */
  className?: string
  children: ReactNode
}

/**
 * The row holding a form's main Save / Submit button. On a phone or tablet it sticks to the
 * bottom of whatever scrolls (the page or a dialog), on a white strip, so it is always reachable.
 * At 1024 px and up it is a plain row.
 */
export function StickyActionBar({ className, children }: StickyActionBarProps) {
  return (
    <div
      className={cn(
        className,
        'max-lg:sticky max-lg:bottom-0 max-lg:z-10 max-lg:bg-white max-lg:py-3 max-lg:border-t max-lg:border-gray-100',
        'max-lg:shadow-[0_-6px_12px_-8px_rgba(0,0,0,0.12)]',
      )}
    >
      {children}
    </div>
  )
}

// ── ResponsiveTable ───────────────────────────────────────────────────────────────────────────

interface ResponsiveTableProps {
  /** The <table>. */
  children: ReactNode
  /** Phone version: a list of MobileCard. When given, phones show it instead of the table. */
  cards?: ReactNode
  /** Keep the first column in view while the table scrolls sideways (wide reports). */
  stickyFirstColumn?: boolean
  /** The box's own classes. */
  className?: string
  /** Width below which the cards show instead of the table (default md = 768 px). */
  cardsBelow?: 'md' | 'lg'
}

/**
 * A table that never widens the page. With `cards`, phones get the card list and larger screens
 * the table. Without, the table scrolls sideways inside its own box; `stickyFirstColumn` pins the
 * first column (header and cells, given a white background) while it does.
 */
export function ResponsiveTable({ children, cards, stickyFirstColumn, className, cardsBelow = 'md' }: ResponsiveTableProps) {
  const box = (
    <div
      className={cn(
        'overflow-x-auto overscroll-x-contain max-w-full',
        stickyFirstColumn &&
          'max-lg:[&_th:first-child]:sticky max-lg:[&_th:first-child]:left-0 max-lg:[&_th:first-child]:z-[1] max-lg:[&_th:first-child]:bg-inherit max-lg:[&_td:first-child]:sticky max-lg:[&_td:first-child]:left-0 max-lg:[&_td:first-child]:z-[1] max-lg:[&_td:first-child]:bg-white max-lg:[&_thead_th:first-child]:bg-gray-50',
        className,
      )}
    >
      {children}
    </div>
  )
  if (!cards) return box
  return (
    <>
      <div className={cardsBelow === 'lg' ? 'hidden lg:block' : 'hidden md:block'}>{box}</div>
      <div className={cardsBelow === 'lg' ? 'lg:hidden' : 'md:hidden'}>{cards}</div>
    </>
  )
}

// ── MobileCard ────────────────────────────────────────────────────────────────────────────────

export interface CardField {
  label: string
  value: ReactNode
}

interface MobileCardProps {
  title: ReactNode
  /** One line under the title (date, code, place). */
  subtitle?: ReactNode
  /** Badges or a status pill, right of the title. */
  badge?: ReactNode
  /** Key fields, always shown, two per row. */
  fields?: CardField[]
  /** Everything else, behind "More". */
  more?: CardField[]
  /** Buttons along the bottom. */
  actions?: ReactNode
  className?: string
  onClick?: () => void
}

/** One table row as a compact phone card: key fields first, the rest under "More". */
export function MobileCard({ title, subtitle, badge, fields, more, actions, className, onClick }: MobileCardProps) {
  const [open, setOpen] = useState(false)
  return (
    <div className={cn('bg-white border border-gray-100 rounded-xl p-3 shadow-sm', className)}>
      <div
        className={cn('flex items-start justify-between gap-2', onClick && 'cursor-pointer')}
        onClick={onClick}
      >
        <div className="min-w-0">
          <div className="text-sm font-semibold text-gray-900 break-words">{title}</div>
          {subtitle && <div className="text-xs text-gray-500 mt-0.5 break-words">{subtitle}</div>}
        </div>
        {badge && <div className="shrink-0 flex flex-wrap gap-1 justify-end">{badge}</div>}
      </div>
      {fields && fields.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 mt-2">
          {fields.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-[10px] uppercase tracking-wide text-gray-400">{f.label}</dt>
              <dd className="text-sm text-gray-800 break-words">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {more && more.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-800"
          >
            {open ? 'Less' : 'More'} <ChevronDown size={14} className={cn('transition-transform', open && 'rotate-180')} />
          </button>
          {open && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 border-t border-gray-50">
              {more.map((f) => (
                <div key={f.label} className="min-w-0">
                  <dt className="text-[10px] uppercase tracking-wide text-gray-400">{f.label}</dt>
                  <dd className="text-sm text-gray-800 break-words">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
      {actions && <div className="flex flex-wrap gap-2 mt-2">{actions}</div>}
    </div>
  )
}

/** A vertical list of MobileCard with the usual gap. */
export function MobileCardList({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('space-y-2', className)}>{children}</div>
}

// ── FiltersToggle ─────────────────────────────────────────────────────────────────────────────

interface FiltersToggleProps {
  /** The filter controls. */
  children: ReactNode
  /** Classes for the controls' row, as the page had them (shown as-is from 1024 px). */
  className?: string
  /** How many filters are not at their default, shown on the button. */
  active?: number
  label?: string
}

/**
 * Filters behind a "Filters" button on phones and tablets; always open at 1024 px and up.
 * The controls are the page's own and keep their state while hidden.
 */
export function FiltersToggle({ children, className, active = 0, label = 'Filters' }: FiltersToggleProps) {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-2 lg:space-y-0 lg:contents">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="lg:hidden inline-flex items-center gap-2 px-3 py-2 border border-gray-200 rounded-lg text-sm font-medium bg-white hover:bg-gray-50"
      >
        <SlidersHorizontal size={16} /> {label}
        {active > 0 && <span className="px-1.5 py-0.5 rounded-full bg-[#0A0A0A] text-[#FFD700] text-[10px] font-bold">{active}</span>}
        <ChevronDown size={14} className={cn('transition-transform', open && 'rotate-180')} />
      </button>
      <div className={cn(className, !open && 'max-lg:hidden')}>{children}</div>
    </div>
  )
}
