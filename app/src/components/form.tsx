/**
 * Form controls. Every field has a VISIBLE label (never placeholder-only),
 * optional helper text, and an error message shown right beside the field.
 */
import { AlertCircle, ChevronDown, Eye, EyeOff } from 'lucide-react'
import { cloneElement, forwardRef, isValidElement, useId, useState, type ComponentPropsWithRef, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes } from 'react'
import { cn, InfoTooltip, TextTooltip, Tooltip, type TextTooltipProps, type TooltipProps } from './ui'

export { InfoTooltip, TextTooltip, Tooltip, type TextTooltipProps, type TooltipProps }

export function Field({
  label,
  hint,
  error,
  required,
  optional,
  children,
  className,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: string | null
  required?: boolean
  optional?: boolean
  children: ReactElement<{ id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }>
  className?: string
}) {
  const id = useId()
  const hintId = `${id}-hint`
  const errId = `${id}-err`
  const describedBy = [hint ? hintId : null, error ? errId : null].filter(Boolean).join(' ') || undefined
  const childId = isValidElement(children) && children.props.id ? children.props.id : id
  const control = isValidElement(children)
    ? cloneElement(children, { id: childId, 'aria-describedby': describedBy, 'aria-invalid': Boolean(error) })
    : children
  return (
    <div className={className}>
      <label htmlFor={childId} className="mb-2 flex min-h-[22px] items-center justify-between gap-2 text-sm font-semibold text-ink-800">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <span>{label}</span>
          {hint && <InfoTooltip content={hint} />}
        </span>
        {required && (
          <span className={cn('shrink-0 text-xs font-semibold transition-colors', error ? 'text-danger-600 font-bold' : 'text-brand-700')}>
            Required
          </span>
        )}
        {optional && <span className="shrink-0 text-xs font-medium text-ink-500">Optional</span>}
      </label>
      {control}
      {hint && <span id={hintId} className="sr-only">{hint}</span>}
      {error && (
        <p id={errId} className="mt-1.5 flex items-start gap-1.5 text-[13px] font-medium text-danger-700 animate-in fade-in duration-200" role="alert">
          <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </div>
  )
}

const controlBase =
  'block w-full rounded-lg bg-white text-sm text-ink-900 ring-1 ring-inset ring-ink-200 transition-all ' +
  'placeholder:text-ink-400 hover:ring-ink-300 focus:outline-none focus:ring-2 focus:ring-brand-500 ' +
  'aria-invalid:ring-2 aria-invalid:ring-danger-500 aria-invalid:border-danger-500 aria-invalid:bg-danger-50/40 aria-invalid:focus:ring-danger-500 aria-invalid:focus:border-danger-600 disabled:bg-ink-50 disabled:text-ink-500'

function PasswordInputField({ className, disabled, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false)
  const widthClass = className?.match(/\b(w-\S+|min-w-\S+|max-w-\S+)\b/g)?.join(' ')
  return (
    <div className={cn('relative', widthClass || 'w-full')}>
      <input
        {...rest}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        className={cn(controlBase, 'h-10 pl-3.5 pr-11', className)}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="absolute right-2.5 top-1/2 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink-800 focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:pointer-events-none disabled:opacity-45"
      >
        {visible ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
      </button>
    </div>
  )
}

export function Input({ className, type, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  if (type === 'password') {
    return <PasswordInputField className={className} {...rest} />
  }
  return <input type={type} className={cn(controlBase, 'h-10 px-3.5', className)} {...rest} />
}

export function Textarea({ className, rows = 4, ...rest }: ComponentPropsWithRef<'textarea'>) {
  return <textarea rows={rows} className={cn(controlBase, 'px-3.5 py-2.5 leading-relaxed', className)} {...rest} />
}

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select(
    {
      className,
      children,
      id,
      disabled,
      'aria-describedby': ariaDescribedBy,
      'aria-invalid': ariaInvalid,
      onFocus,
      onBlur,
      onChange,
      ...rest
    },
    ref,
  ) {
    const [isFocused, setIsFocused] = useState(false)
    const widthClass = className?.match(/\b(w-\S+|min-w-\S+|max-w-\S+)\b/g)?.join(' ')
    return (
      <div className={cn('group relative', widthClass || 'w-full')}>
        <select
          ref={ref}
          id={id}
          disabled={disabled}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          onFocus={(e) => {
            setIsFocused(true)
            onFocus?.(e)
          }}
          onBlur={(e) => {
            setIsFocused(false)
            onBlur?.(e)
          }}
          onChange={onChange}
          className={cn(
            controlBase,
            'h-10 appearance-none pl-3.5 pr-10 text-sm font-medium cursor-pointer',
            className,
          )}
          {...rest}
        >
          {children}
        </select>
        <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3">
          <ChevronDown
            className={cn(
              'size-4 transform-gpu transition-all duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)]',
              disabled
                ? 'text-ink-300'
                : ariaInvalid
                ? 'text-danger-500'
                : isFocused
                ? 'text-brand-600'
                : 'text-ink-500 group-hover:translate-y-0.5 group-hover:text-brand-600',
            )}
            style={{
              transform: isFocused ? 'rotate(180deg)' : 'rotate(0deg)',
              transformOrigin: 'center',
            }}
            aria-hidden="true"
          />
        </div>
      </div>
    )
  },
)

export function Checkbox({ label, hint, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode }) {
  const id = useId()
  return (
    <label htmlFor={id} className={cn('flex cursor-pointer items-start gap-3', className)}>
      <input id={id} type="checkbox" className="mt-0.5 size-4 shrink-0 cursor-pointer rounded accent-brand-600" {...rest} />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink-900">{label}</span>
        {hint && <span className="mt-0.5 block text-[13px] text-ink-500">{hint}</span>}
      </span>
    </label>
  )
}
