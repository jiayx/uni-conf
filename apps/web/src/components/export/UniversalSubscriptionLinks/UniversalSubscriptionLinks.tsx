import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SubscriptionQrModal } from '../SubscriptionQrModal'
import { Button } from '@/components/ui/Button/Button'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { buildUniversalSubscriptionUrl } from '@/core/export/quick-subscriptions'
import { maskSubscriptionTokenUrl } from '@/core/sources/source-url-privacy'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import styles from './UniversalSubscriptionLinks.module.css'

export function UniversalSubscriptionLinks({ origin, token, enabled = true, revealed = false }: {
  origin: string
  token: string
  enabled?: boolean
  revealed?: boolean
}) {
  const { t } = useTranslation()
  const { isCopied, copy } = useCopyWithFeedback()
  const [qrMode, setQrMode] = useState<'config' | 'nodes' | null>(null)
  const qrUrl = enabled && qrMode ? buildUniversalSubscriptionUrl(origin, token, qrMode) : null

  return (
    <div className={styles.list}>
      {(['config', 'nodes'] as const).map(mode => {
        const url = buildUniversalSubscriptionUrl(origin, token, mode)
        const title = t(`export.universal_${mode}`)
        const copied = isCopied(mode)
        return (
          <div key={mode} className={styles.row}>
            <div className={styles.info}>
              <strong>{title}</strong>
              <p>{t(`export.universal_${mode}_hint`)}</p>
              {url && (
                <code>
                  {revealed ? url : `${maskSubscriptionTokenUrl(url)}${mode === 'nodes' ? '?mode=nodes' : ''}`}
                </code>
              )}
            </div>
            <div className={styles.actions}>
              <IconActionButton
                action={copied ? 'copied' : 'copy'}
                disabled={!enabled}
                aria-label={copied ? t('common.copied') : t('export.copy_universal', { name: title })}
                onClick={() => void copy(url, mode)}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={!enabled}
                aria-label={t('export.qr_title', { name: title })}
                onClick={() => setQrMode(mode)}
              >
                {t('export.scan_to_add')}
              </Button>
            </div>
          </div>
        )
      })}
      <SubscriptionQrModal
        subscription={qrUrl && qrMode ? { title: t(`export.universal_${qrMode}`), url: qrUrl } : null}
        onClose={() => setQrMode(null)}
      />
    </div>
  )
}
