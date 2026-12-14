import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Card } from '@/components/ui/Card/Card'
import { Button } from '@/components/ui/Button/Button'
import { Input } from '@/components/ui/Input/Input'
import { api, onUnauthorized, UnauthorizedError } from '@/lib/api'
import { clearStoredApiKey, setStoredApiKey } from '@/lib/auth'
import styles from './AuthGate.module.css'

type GateStatus = 'checking' | 'unlocked' | 'locked'

export function AuthGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<GateStatus>('checking')
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    return onUnauthorized(() => {
      clearStoredApiKey()
      setError(t('auth.session_expired'))
      setStatus('locked')
    })
  }, [t])

  useEffect(() => {
    let cancelled = false
    api.auth
      .check()
      .then(() => api.system.initialize())
      .then(() => {
        if (!cancelled) setStatus('unlocked')
      })
      .catch((e) => {
        if (cancelled) return
        if (e instanceof UnauthorizedError) {
          clearStoredApiKey()
          setStatus('locked')
        } else {
          // Only gate on an explicit 401; other errors (e.g. worker unreachable)
          // shouldn't lock the user out of an otherwise-loaded app.
          setStatus('unlocked')
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = key.trim()
    if (!trimmed) return
    setSubmitting(true)
    setError(null)
    api.auth
      .check(trimmed)
      .then(() => {
        setStoredApiKey(trimmed)
        return api.system.initialize()
      })
      .then(() => {
        setKey('')
        setStatus('unlocked')
      })
      .catch((err) => {
        if (err instanceof UnauthorizedError) {
          clearStoredApiKey()
          setError(t('auth.invalid_key'))
        } else {
          setError(t('auth.network_error'))
        }
      })
      .finally(() => setSubmitting(false))
  }

  if (status === 'checking') {
    return (
      <div className={styles.page} aria-busy="true" aria-label={t('common.loading')}>
        <div className={styles.loadingState}>
          <img src="/favicon.svg?v=13" alt="" width="36" height="36" />
          <span className={styles.spinner} aria-hidden="true" />
        </div>
      </div>
    )
  }

  if (status === 'locked') {
    return (
      <div className={styles.page}>
        <Card className={styles.card}>
          <div className={styles.brand}>
            <img src="/favicon.svg?v=13" alt="" width="40" height="40" />
            <h1 className={styles.title}>{t('auth.title')}</h1>
          </div>
          <p className={styles.description}>{t('auth.description')}</p>
          <form onSubmit={handleSubmit} className={styles.form}>
            <Input
              type="password"
              autoFocus
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={t('auth.placeholder')}
              error={error ?? undefined}
            />
            <Button type="submit" loading={submitting} disabled={!key.trim()}>
              {t('auth.unlock')}
            </Button>
          </form>
        </Card>
      </div>
    )
  }

  return <>{children}</>
}
