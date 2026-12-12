import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import styles from './FormFields.module.css'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string
  hint?: ReactNode
  options?: readonly SelectOption[]
  wrapperClassName?: string
  labelClassName?: string
}

export function SelectField({
  id,
  label,
  hint,
  options,
  children,
  className = '',
  wrapperClassName,
  labelClassName = '',
  ...props
}: SelectFieldProps) {
  const autoId = useId()
  const fieldId = id ?? autoId
  const selectEl = (
    <select id={fieldId} className={`${styles.select} ${className}`} {...props}>
      {options
        ? options.map(opt => (
            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
              {opt.label}
            </option>
          ))
        : children}
    </select>
  )
  if (!label && !hint && !wrapperClassName) return selectEl
  return (
    <div className={wrapperClassName}>
      {label && <label htmlFor={fieldId} className={`${styles.label} ${labelClassName}`}>{label}</label>}
      {selectEl}
      {hint && <p className={styles.helperText}>{hint}</p>}
    </div>
  )
}

interface TextareaFieldProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string
  hint?: ReactNode
  mono?: boolean
  wrapperClassName?: string
}

export function TextareaField({
  id,
  label,
  hint,
  mono = false,
  className = '',
  wrapperClassName,
  ...props
}: TextareaFieldProps) {
  const autoId = useId()
  const fieldId = id ?? autoId
  return (
    <div className={wrapperClassName}>
      {label && <label htmlFor={fieldId} className={styles.label}>{label}</label>}
      <textarea
        id={fieldId}
        className={`${styles.textarea} ${mono ? styles.textareaMono : ''} ${className}`}
        {...props}
      />
      {hint && <p className={styles.helperText}>{hint}</p>}
    </div>
  )
}

interface CheckboxFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode
  className?: string
}

export function CheckboxField({ label, className = '', ...props }: CheckboxFieldProps) {
  return (
    <label className={`${styles.checkboxRow} ${className}`}>
      <input type="checkbox" {...props} />
      <span>{label}</span>
    </label>
  )
}

export function FormError({ error, className = '' }: { error?: string | null; className?: string }) {
  if (!error) return null
  return <div className={`${styles.formError} ${className}`} role="alert">{error}</div>
}

export function AdvancedDetails({
  summary,
  children,
  open,
  className = '',
}: {
  summary: ReactNode
  children: ReactNode
  open?: boolean
  className?: string
}) {
  return (
    <details className={`${styles.advanced} ${className}`} open={open}>
      <summary>{summary}</summary>
      <div className={styles.advancedBody}>{children}</div>
    </details>
  )
}

export { styles as formFieldStyles }
