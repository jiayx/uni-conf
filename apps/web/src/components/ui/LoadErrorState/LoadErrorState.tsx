import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button/Button'
import { SvgIcon } from '@/components/ui/Icons/Icons'
import { formatErrorMessage } from '@/store/toast.store'
import styles from './LoadErrorState.module.css'

export function LoadErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation()
  return (
    <div className={styles.container} role="alert">
      <span className={styles.icon}>
        <SvgIcon name="alertCircle" size={20} />
      </span>
      <p className={styles.message}>{formatErrorMessage(error)}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry} icon={<SvgIcon name="refresh" size={14} />}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  )
}
