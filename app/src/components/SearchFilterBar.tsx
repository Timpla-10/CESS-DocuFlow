/**
 * Standardized Compact Search & Filter Toolbar with Expandable Advanced Filters.
 * Single source of truth for search inputs, quick dropdown filters, collapsible
 * advanced filters (sorting, date ranges, academic terms, offices), and reset controls
 * across all CESS DocuFlow modules.
 */
import { ChevronDown, RotateCcw, Search, SlidersHorizontal } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Input, Select } from './form'
import { cn } from './ui'

const FILTER_LABEL_CLASS = 'mb-1.5 block truncate text-xs font-semibold text-ink-600'

export function SearchFilterBar({
  variant = 'embedded',
  children,
  advancedFilters,
  advancedActiveCount = 0,
  advancedLabel = 'Advanced',
  defaultAdvancedOpen = false,
  onClearAdvanced,
  hasActiveFilters = false,
  onReset,
  resetLabel = 'Reset',
  footer,
  role,
  'aria-label': ariaLabel,
  className,
  rowClassName,
}: {
  /** 'embedded' sits inside an existing Card above a list/table; 'card' renders its own standalone white container. */
  variant?: 'embedded' | 'card'
  /** Primary compact toolbar controls: prominent search input + quick filters. */
  children: ReactNode
  /** Optional less-frequent filters (sort order, date ranges, term/office filters) rendered inside a collapsible section. */
  advancedFilters?: ReactNode
  /** Number of currently active filters inside the collapsible section (shown as a badge even while collapsed). */
  advancedActiveCount?: number
  /** Label for the expand/collapse trigger button. */
  advancedLabel?: string
  /** Initial expanded state of the advanced filters drawer. */
  defaultAdvancedOpen?: boolean
  /** Optional handler to clear only the advanced filters. */
  onClearAdvanced?: () => void
  /** Whether any filter in the toolbar (quick or advanced) is active. */
  hasActiveFilters?: boolean
  /** Optional handler to reset all filters in the toolbar. */
  onReset?: () => void
  /** Label for the reset button. */
  resetLabel?: string
  /** Optional footer strip (e.g. active filter chips or result summary). */
  footer?: ReactNode
  role?: string
  'aria-label'?: string
  className?: string
  rowClassName?: string
}) {
  const [advancedOpen, setAdvancedOpen] = useState(defaultAdvancedOpen)
  const advancedPanelId = useId()
  const showActions = Boolean(advancedFilters) || Boolean(hasActiveFilters && onReset)

  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn(
        'w-full min-w-0 bg-white p-4 sm:px-6 sm:py-5',
        variant === 'card'
          ? 'rounded-2xl shadow-card ring-1 ring-ink-100'
          : 'border-b border-ink-100',
        className,
      )}
    >
      {/* Primary Compact Row: Prominent Search + Quick Filters + Expand/Reset Controls */}
      <div
        className={cn(
          'grid w-full min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:flex lg:flex-row lg:flex-wrap lg:items-end lg:gap-3.5',
          rowClassName,
        )}
      >
        {children}

        {showActions && (
          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:col-span-2 lg:w-auto lg:flex-nowrap">
            {advancedFilters && (
              <button
                type="button"
                aria-expanded={advancedOpen}
                aria-controls={advancedPanelId}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className={cn(
                  'inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-semibold ring-1 ring-inset transition-all sm:flex-none',
                  advancedOpen || advancedActiveCount > 0
                    ? 'bg-brand-50 text-brand-800 ring-brand-300 hover:bg-brand-100/80'
                    : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50 hover:ring-ink-300',
                )}
              >
                <SlidersHorizontal className="size-4 shrink-0" aria-hidden />
                <span className="whitespace-nowrap">{advancedLabel}</span>
                {advancedActiveCount > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-600 px-1.5 text-[11px] font-bold text-white tabular-nums">
                    {advancedActiveCount}
                  </span>
                )}
                <ChevronDown
                  className={cn(
                    'size-4 shrink-0 text-current transition-transform duration-200',
                    advancedOpen && 'rotate-180',
                  )}
                  aria-hidden
                />
              </button>
            )}

            {hasActiveFilters && onReset && (
              <FilterResetButton onClick={onReset} showIcon>
                {resetLabel}
              </FilterResetButton>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Advanced Filters Panel (smooth height + opacity transition; preserves values when collapsed) */}
      {advancedFilters && (
        <div
          id={advancedPanelId}
          aria-hidden={!advancedOpen}
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
            advancedOpen
              ? 'grid-rows-[1fr] opacity-100'
              : 'pointer-events-none grid-rows-[0fr] opacity-0',
          )}
        >
          <div className={cn('overflow-hidden', !advancedOpen && 'invisible')}>
            <div className="pt-4">
              <div className="rounded-xl bg-ink-50/55 p-3.5 ring-1 ring-inset ring-ink-100 sm:p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold tracking-wide text-ink-700">
                      Advanced Filters
                    </span>
                    {advancedActiveCount > 0 && (
                      <span className="inline-flex items-center rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold text-brand-800">
                        {advancedActiveCount} active
                      </span>
                    )}
                  </div>
                  {advancedActiveCount > 0 && onClearAdvanced && (
                    <button
                      type="button"
                      onClick={onClearAdvanced}
                      className="text-xs font-semibold text-brand-700 hover:text-danger-700 hover:underline"
                    >
                      Clear advanced
                    </button>
                  )}
                </div>
                <div className="grid w-full min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:flex lg:flex-row lg:flex-wrap lg:items-end lg:gap-3.5">
                  {advancedFilters}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Optional Footer (active filter chips or record summary) */}
      {footer && <div className="mt-3.5">{footer}</div>}
    </div>
  )
}

export function FilterSearchInput({
  label = 'Search',
  value,
  onChange,
  placeholder,
  id,
  className,
}: {
  label?: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  id?: string
  className?: string
}) {
  const generatedId = useId()
  const inputId = id ?? generatedId

  return (
    <div className={cn('w-full min-w-0 sm:col-span-2 lg:min-w-[240px] lg:flex-[2_1_260px]', className)}>
      <label htmlFor={inputId} className={FILTER_LABEL_CLASS}>
        {label}
      </label>
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-400"
          aria-hidden
        />
        <Input
          id={inputId}
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="h-10 w-full min-w-0 pl-10 pr-3.5 text-sm"
        />
      </div>
    </div>
  )
}

export function FilterSelectField({
  label,
  value,
  onChange,
  children,
  disabled,
  size = 'md',
  id,
  'aria-label': ariaLabel,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
  disabled?: boolean
  size?: 'sm' | 'md' | 'lg'
  id?: string
  'aria-label'?: string
  className?: string
}) {
  const sizeClass =
    size === 'sm'
      ? 'lg:min-w-[132px] lg:flex-[0.8_1_138px]'
      : size === 'lg'
        ? 'lg:min-w-[180px] lg:flex-[1.15_1_190px]'
        : 'lg:min-w-[155px] lg:flex-[1_1_165px]'

  return (
    <label className={cn('block w-full min-w-0', sizeClass, className)}>
      <span className={FILTER_LABEL_CLASS}>{label}</span>
      <Select
        id={id}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full min-w-0 text-sm"
      >
        {children}
      </Select>
    </label>
  )
}

export function FilterDateField({
  label,
  value,
  onChange,
  id,
  min,
  max,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  id?: string
  min?: string
  max?: string
  className?: string
}) {
  return (
    <label className={cn('block w-full min-w-0 lg:min-w-[160px] lg:flex-[1_1_165px]', className)}>
      <span className={FILTER_LABEL_CLASS}>{label}</span>
      <Input
        id={id}
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full min-w-0 text-sm"
      />
    </label>
  )
}

export function FilterTextField({
  label,
  value,
  onChange,
  placeholder,
  id,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  id?: string
  className?: string
}) {
  return (
    <label className={cn('block w-full min-w-0 lg:min-w-[180px] lg:flex-[1.15_1_190px]', className)}>
      <span className={FILTER_LABEL_CLASS}>{label}</span>
      <Input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-10 w-full min-w-0 text-sm"
      />
    </label>
  )
}

export function FilterResetButton({
  onClick,
  children = 'Reset',
  showIcon = false,
  className,
}: {
  onClick: () => void
  children?: ReactNode
  showIcon?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex h-10 flex-1 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-brand-50/70 px-3.5 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 transition-colors hover:bg-brand-100 sm:flex-none',
        className,
      )}
    >
      {showIcon && <RotateCcw className="size-3.5 shrink-0" aria-hidden />}
      <span className="whitespace-nowrap">{children}</span>
    </button>
  )
}
