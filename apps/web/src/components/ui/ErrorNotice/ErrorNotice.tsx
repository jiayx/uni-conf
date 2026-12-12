import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ApiError } from '@/lib/api'
import { remediationAction } from '@/core/export/compatibility-remediation'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import styles from './ErrorNotice.module.css'

interface ErrorNoticeProps {
  error: unknown
  className?: string
  title?: string
}

export function ErrorNotice({ error, className = '', title }: ErrorNoticeProps) {
  const { t } = useTranslation()
  const { isCopied, copyFailed, copy } = useCopyWithFeedback()
  const message = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : t('common.error')
  const diagnostic = error instanceof ApiError && error.requestId
    ? [error.code, error.requestId].filter(Boolean).join(' · ')
    : null
  const dependencies = error instanceof ApiError && error.details?.dependencies?.length
    ? error.details.dependencies
    : []
  const copied = isCopied()

  return (
    <div className={`${styles.notice} ${className}`} role="alert">
      {title && <strong className={styles.title}>{title}</strong>}
      <span className={styles.message}>{message}</span>
      {dependencies.length > 0 && (
        <div className={styles.dependencies}>
          {dependencies.length > 1 && (
            <strong>{t('common.blocking_dependencies', { count: dependencies.length })}</strong>
          )}
          {dependencies.map((item, index) => {
            const action = remediationAction(item.remediation)
            return (
              <div className={styles.dependency} key={`${item.type}:${item.id ?? index}`}>
                <span>
                  {t('common.blocking_dependency', {
                    name: item.name ?? item.id ?? t('common.unknown'),
                  })}
                </span>
                {action && <Link to={action.to}>{t(action.labelKey)}</Link>}
              </div>
            )
          })}
        </div>
      )}
      {diagnostic && (
        <div className={styles.diagnostic}>
          <span>{t('common.diagnostic_reference')}</span>
          <code>{diagnostic}</code>
          <IconActionButton
            action={copied ? 'copied' : 'copy'}
            aria-label={copied ? t('common.copied') : t('common.copy_diagnostic')}
            type="button"
            onClick={() => void copy(diagnostic)}
          />
          {copyFailed && <span className={styles.copyFailed}>{t('common.clipboard_copy_failed')}</span>}
        </div>
      )}
    </div>
  )
}
