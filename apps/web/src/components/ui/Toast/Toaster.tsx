import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { SvgIcon, type IconName } from '@/components/ui/Icons/Icons'
import { remediationAction } from '@/core/export/compatibility-remediation'
import { useToastStore, type ToastItem, type ToastVariant } from '@/store/toast.store'
import styles from './Toast.module.css'

const VARIANT_ICON: Record<ToastVariant, IconName> = {
  success: 'checkCircle',
  warning: 'alertTriangle',
  error: 'alertCircle',
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  const { t } = useTranslation()
  const pausedRef = useRef(false)

  useEffect(() => {
    if (item.durationMs <= 0) return
    const timer = window.setInterval(() => {
      if (!pausedRef.current) onDismiss(item.id)
    }, item.durationMs)
    return () => window.clearInterval(timer)
  }, [item.id, item.durationMs, onDismiss])

  return (
    <div
      className={`${styles.toast} ${styles[item.variant]}`}
      role={item.variant === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => { pausedRef.current = true }}
      onMouseLeave={() => { pausedRef.current = false }}
    >
      <span className={styles.icon}>
        <SvgIcon name={VARIANT_ICON[item.variant]} size={16} />
      </span>
      <div className={styles.body}>
        <span className={styles.message}>{item.message}</span>
        {item.dependencies && item.dependencies.length > 0 && (
          <div className={styles.links}>
            {item.dependencies.map((dep, index) => {
              const action = remediationAction(dep.remediation)
              const label = dep.name ?? dep.id ?? t('common.unknown')
              return action ? (
                <Link key={`${dep.type}:${dep.id ?? index}`} to={action.to} onClick={() => onDismiss(item.id)}>
                  {label} · {t(action.labelKey)}
                </Link>
              ) : (
                <span key={`${dep.type}:${dep.id ?? index}`}>{label}</span>
              )
            })}
          </div>
        )}
        {item.diagnostic && (
          <div className={styles.diagnostic}>
            <code>{item.diagnostic}</code>
          </div>
        )}
      </div>
      <button
        type="button"
        className={styles.close}
        aria-label={t('common.close')}
        onClick={() => onDismiss(item.id)}
      >
        <SvgIcon name="close" size={14} />
      </button>
    </div>
  )
}

export function Toaster() {
  const items = useToastStore((state) => state.items)
  const dismiss = useToastStore((state) => state.dismiss)
  if (items.length === 0) return null

  return (
    <div className={styles.viewport} aria-live="polite">
      {items.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>
  )
}
