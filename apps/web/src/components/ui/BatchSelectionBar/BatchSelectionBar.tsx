import { Button } from '../Button/Button'
import { ErrorNotice } from '../ErrorNotice/ErrorNotice'
import tableStyles from '../DataTable/DataTable.module.css'

interface BatchSelectionBarProps {
  selectedCount: number
  selectedLabel: string
  enableLabel: string
  disableLabel: string
  clearLabel: string
  limitNotice?: string | null
  busy: boolean
  error: unknown
  onEnable: () => void | Promise<void>
  onDisable: () => void | Promise<void>
  onClear: () => void
}

export function BatchSelectionBar({
  selectedCount,
  selectedLabel,
  enableLabel,
  disableLabel,
  clearLabel,
  limitNotice,
  busy,
  error,
  onEnable,
  onDisable,
  onClear,
}: BatchSelectionBarProps) {
  return (
    <>
      {error != null && <ErrorNotice error={error} className={tableStyles.bulkError} />}
      {selectedCount > 0 && (
        <div className={tableStyles.bulkToolbar} role="status" aria-live="polite">
          <strong>{selectedLabel}</strong>
          <div className={tableStyles.bulkActions}>
            <Button size="sm" loading={busy} onClick={() => void onEnable()}>
              {enableLabel}
            </Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void onDisable()}>
              {disableLabel}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onClear}>
              {clearLabel}
            </Button>
          </div>
          {limitNotice && <span className={tableStyles.bulkLimitNotice}>{limitNotice}</span>}
        </div>
      )}
    </>
  )
}
