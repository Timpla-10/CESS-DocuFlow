/**
 * Standardized Search & Filter Bar design system.
 * Single source of truth for search inputs, dropdown filters, sort controls,
 * and date pickers across all CESS DocuFlow modules.
 */
import { RotateCcw, Search } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { Input, Select } from './form'
import { cn } from './ui'

export const FILTER_LABEL_CLASS = 'mb-1.5 block truncate text-xs font-semibold text-ink-600'

export function SearchFilterBar({
  variant = 'embedded',
  children,
  footer,
  role,
  'aria-label': ariaLabel,
  className,
  rowClassName,
}: {
  /** 'embedded' sits inside an existing Card above a list/table; 'card' renders its own standalone white container. */
  variant?: 'embedded' | 'card'
  children: ReactNode
  footer?: ReactNode
  role?: string
  'aria-label'?: string
  className?: string
  rowClassName?: string
}) {
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn(
        'w-full min-w-0 space-y-3.5 bg-white p-4 sm:px-6 sm:py-5',
        variant === 'card'
          ? 'rounded-2xl shadow-card ring-1 ring-ink-100'
          : 'border-b border-ink-100',
        className,
      )}
    >
      <div
        className={cn(
          'grid w-full min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:flex lg:flex-row lg:flex-wrap lg:items-end lg:gap-3.5',
          rowClassName,
        )}
      >
        {children}
      </div>
      {footer}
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
    <div className={cn('w-full min-w-0 sm:col-span-2 lg:min-w-[220px] lg:flex-[1.6_1_220px]', className)}>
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
      ? 'lg:min-w-[128px] lg:flex-[0.8_1_132px]'
      : size === 'lg'
        ? 'lg:min-w-[175px] lg:flex-[1.15_1_180px]'
        : 'lg:min-w-[150px] lg:flex-[1_1_155px]'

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
    <label className={cn('block w-full min-w-0 lg:min-w-[150px] lg:flex-[0.95_1_152px]', className)}>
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

export function FilterResetButton({
  onClick,
  children = 'Reset filters',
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
        'inline-flex h-10 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg bg-brand-50/70 px-3.5 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 transition-colors hover:bg-brand-100 sm:w-auto',
        className,
      )}
    >
      {showIcon && <RotateCcw className="size-3.5 shrink-0" aria-hidden />}
      <span>{children}</span>
    </button>
  )
}
