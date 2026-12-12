import styles from './MultiSelect.module.css'

export interface MultiSelectOption {
  id: string
  label: string
  description?: string
  disabled?: boolean
}

interface MultiSelectProps {
  label: string
  emptyText: string
  clearLabel: string
  noOptionsText: string
  hint?: string
  options: MultiSelectOption[]
  value: string[]
  onChange: (value: string[]) => void
}

export function MultiSelect({
  label,
  emptyText,
  clearLabel,
  noOptionsText,
  hint,
  options,
  value,
  onChange,
}: MultiSelectProps) {
  const selected = new Set(value)
  const toggle = (option: MultiSelectOption) => {
    if (option.disabled) return
    onChange(selected.has(option.id) ? value.filter(item => item !== option.id) : [...value, option.id])
  }

  return (
    <div className={styles.selector} role="group" aria-label={label}>
      <div className={styles.header}>
        <span className={styles.label}>{label}</span>
        {value.length > 0 && (
          <button className={styles.clearButton} type="button" onClick={() => onChange([])}>
            {clearLabel}
          </button>
        )}
      </div>
      {hint && <div className={styles.hint}>{hint}</div>}
      {options.length === 0 ? (
        <div className={styles.empty}>{noOptionsText}</div>
      ) : (
        <div className={styles.optionList}>
          <label className={styles.optionItem}>
            <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
            <span className={styles.optionLabel}>{emptyText}</span>
          </label>
          {options.map(option => (
            <label
              key={option.id}
              className={`${styles.optionItem} ${option.disabled ? styles.optionDisabled : ''}`}
            >
              <input
                type="checkbox"
                checked={selected.has(option.id)}
                disabled={option.disabled}
                onChange={() => toggle(option)}
              />
              <span className={styles.optionContent}>
                <span className={styles.optionLabel}>{option.label}</span>
                {option.description && <span className={styles.optionDescription}>{option.description}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
