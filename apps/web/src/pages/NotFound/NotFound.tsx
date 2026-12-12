import { Link, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { StatusPage, statusPageStyles } from '@/components/ui/StatusPage/StatusPage'

export function NotFound() {
  const { t } = useTranslation()
  const location = useLocation()

  return (
    <StatusPage
      icon={
        <svg className={statusPageStyles.icon} viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="11" cy="12" r="4" />
          <circle cx="37" cy="36" r="4" />
          <path d="M15 12h8a5 5 0 0 1 5 5v3a5 5 0 0 0 5 5h4" />
          <path d="M22 30l6 6m0-6-6 6" />
        </svg>
      }
      status="404"
      title={t('notFound.title')}
      description={t('notFound.description')}
      path={location.pathname}
      actions={
        <Link className={statusPageStyles.primaryLink} to="/">
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="m3 9 7-6 7 6v8H6V9" />
            <path d="M8 17v-5h4v5" />
          </svg>
          <span>{t('notFound.back_home')}</span>
        </Link>
      }
    />
  )
}
