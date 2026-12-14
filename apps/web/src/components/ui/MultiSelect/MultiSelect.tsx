import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const selected = useMemo(() => new Set(value), [value])
  const showSearch = options.length > 8

  const visibleOptions = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return options
    return options.filter(option =>
      option.label.toLowerCase().includes(query)
      || (option.description?.toLowerCase().includes(query) ?? false),
    )
  }, [options, search])

  const selectableVisible = useMemo(
    () => visibleOptions.filter(option => !option.disabled),
    [visibleOptions],
  )
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every(option => selected.has(option.id))

  const toggle = (option: MultiSelectOption) => {
    if (option.disabled) return
    onChange(selected.has(option.id) ? value.filter(item => item !== option.id) : [...value, option.id])
  }

  const selectAllVisible = () => {
    const merged = new Set(value)
    for (const option of selectableVisible) merged.add(option.id)
    onChange([...merged])
  }

  return (
    <div className={styles.selector} role="group" aria-label={label}>
      <div className={styles.header}>
        <span className={styles.label}>{label}</span>
        {options.length > 0 && (
          <div className={styles.headerActions}>
            {selectableVisible.length > 0 && !allVisibleSelected && (
              <button className={styles.clearButton} type="button" onClick={selectAllVisible}>
                {t('common.select_all')}
              </button>
            )}
            {value.length > 0 && (
              <button className={styles.clearButton} type="button" onClick={() => onChange([])}>
                {clearLabel}
              </button>
            )}
          </div>
        )}
      </div>
      {hint && <div className={styles.hint}>{hint}</div>}
      {options.length === 0 ? (
        <div className={styles.empty}>{noOptionsText}</div>
      ) : (
        <>
          {showSearch && (
            <input
              type="search"
              className={styles.searchInput}
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={t('common.search')}
              aria-label={`${t('common.search')} ${label}`}
            />
          )}
          <div className={styles.optionList}>
            {!search.trim() && (
              <label className={styles.optionItem}>
                <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
                <span className={styles.optionLabel}>{emptyText}</span>
              </label>
            )}
            {visibleOptions.length === 0 ? (
              <div className={styles.noMatch}>{t('common.no_data')}</div>
            ) : visibleOptions.map(option => (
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
        </>
      )}
    </div>
  )
}
