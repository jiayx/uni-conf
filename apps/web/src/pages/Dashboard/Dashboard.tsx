import { SubscriptionQrModal } from '@/components/export/SubscriptionQrModal'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Card } from '@/components/ui/Card/Card'
import { Button } from '@/components/ui/Button/Button'
import { Badge } from '@/components/ui/Badge/Badge'
import { SvgIcon, type IconName } from '@/components/ui/Icons/Icons'
import { buildUniversalSubscriptionUrl } from '@/core/export/quick-subscriptions'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import { deriveDashboardAttention, type DashboardAttentionItem } from '@/core/dashboard/attention-center'
import {
  DASHBOARD_DATA_CHANGED_EVENT,
  openSetupGuide,
  SETUP_GUIDE_DISMISSED_KEY,
} from '@/core/onboarding/setup-guide'
import { api } from '@/lib/api'
import type { DashboardStats, ExportFormat } from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Dashboard.module.css'

export function Dashboard() {
  const { t } = useTranslation()
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showQr, setShowQr] = useState(false)
  const { isCopied, copyFailed, copy } = useCopyWithFeedback()

  const loadStats = async () => {
    const nextStats = await api.dashboard.stats()
    setStats(nextStats)
    if (
      nextStats.sourceCount === 0
      && nextStats.nodeCount === 0
      && window.sessionStorage.getItem(SETUP_GUIDE_DISMISSED_KEY) !== '1'
    ) {
      openSetupGuide()
    }
    setError(null)
  }

  useEffect(() => {
    queueMicrotask(() => {
      void loadStats()
        .catch(e => setError((e as Error).message))
        .finally(() => setLoading(false))
    })
  }, [])

  useEffect(() => {
    const reloadDashboard = () => {
      void loadStats().catch(cause => setError((cause as Error).message))
    }
    window.addEventListener(DASHBOARD_DATA_CHANGED_EVENT, reloadDashboard)
    return () => window.removeEventListener(DASHBOARD_DATA_CHANGED_EVENT, reloadDashboard)
  }, [])

  const statCards: Array<{ label: string; value: number | string; icon: IconName; wide?: boolean }> = [
    { label: t('dashboard.sources'), value: stats?.sourceCount ?? 0, icon: 'package' },
    { label: t('dashboard.nodes'), value: stats?.nodeCount ?? 0, icon: 'globe' },
    { label: t('dashboard.enabled_nodes'), value: stats?.enabledNodeCount ?? 0, icon: 'checkCircle' },
    { label: t('dashboard.collections'), value: stats?.collectionCount ?? 0, icon: 'layers' },
    { label: t('dashboard.groups'), value: stats?.groupCount ?? 0, icon: 'groups' },
    { label: t('dashboard.rules'), value: stats?.ruleCount ?? 0, icon: 'rules' },
    { label: t('dashboard.export_configs'), value: stats?.exportConfigCount ?? 0, icon: 'rocket' },
    {
      label: t('dashboard.last_refreshed'),
      value: stats?.lastRefreshedAt ? new Date(stats.lastRefreshedAt).toLocaleString() : t('dashboard.never'),
      icon: 'clock',
      wide: true,
    },
  ]

  const hasUsableNodes = (stats?.enabledNodeCount ?? 0) > 0
  const needsFirstSetup = !loading && stats?.sourceCount === 0 && stats.nodeCount === 0
  const subscriptionUrl = stats?.defaultExportToken && stats.defaultExportEnabled !== false
    ? buildUniversalSubscriptionUrl(window.location.origin, stats.defaultExportToken)
    : null
  const attentionItems = stats ? deriveDashboardAttention(stats) : []

  return (
    <div className={pageStyles.pageLg}>
      <PageHeader
        title={t('dashboard.title')}
        description={t('dashboard.description')}
        actions={needsFirstSetup
          ? <Button onClick={openSetupGuide}>{t('dashboard.setup_submit')}</Button>
          : undefined}
      />

      {error && <div className={pageStyles.errorBanner}>{error}</div>}
      {copyFailed && <div className={styles.inlineError} role="alert">{t('common.clipboard_copy_failed')}</div>}

      {hasUsableNodes && (
        <Card className={styles.quickExport}>
          <div>
            <h2 className={styles.sectionTitle}>{t('dashboard.quick_export')}</h2>
            <p className={styles.sectionDescription}>
              {t(stats?.defaultExportEnabled === false ? 'dashboard.quick_export_paused' : 'dashboard.quick_export_desc')}
            </p>
          </div>
          <div className={styles.quickActions}>
            {stats?.defaultExportEnabled !== false && (
              <>
                <Button disabled={!subscriptionUrl} onClick={() => subscriptionUrl && void copy(subscriptionUrl)}>
                  {t(isCopied() ? 'common.copied' : 'dashboard.copy_subscription')}
                </Button>
                <Button variant="secondary" disabled={!subscriptionUrl} onClick={() => setShowQr(true)}>
                  {t('dashboard.subscription_qr')}
                </Button>
              </>
            )}
            <Link className={styles.manageLink} to="/export">{t('dashboard.more_export_options')}</Link>
          </div>
        </Card>
      )}

      <SubscriptionQrModal
        subscription={showQr && subscriptionUrl ? {
          title: t('export.qr_title', { name: stats?.defaultExportName || 'UniConf' }),
          url: subscriptionUrl,
        } : null}
        onClose={() => setShowQr(false)}
      />

      {attentionItems.length > 0 && (
        <AttentionCenter items={attentionItems} format={stats?.defaultExportFormat ?? 'mihomo'} />
      )}

      {loading ? (
        <Card className={styles.statsLoading} role="status" aria-live="polite">
          <span className={styles.loadingIndicator} aria-hidden="true" />
          {t('common.loading')}
        </Card>
      ) : stats ? (
        <div className={styles.statsGrid}>
          {statCards.map(stat => (
            <Card key={stat.label} className={`${styles.statCard} ${stat.wide ? styles.wide : ''}`}>
              <div className={styles.statIcon}><SvgIcon name={stat.icon} /></div>
              <div className={styles.statValue}>{stat.value}</div>
              <div className={styles.statLabel}>{stat.label}</div>
            </Card>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function AttentionCenter({ items, format }: { items: DashboardAttentionItem[]; format: ExportFormat }) {
  const { t } = useTranslation()
  const totalCount = items.reduce((sum, item) => sum + item.count, 0)
  const hasBlockingItem = items.some(item => item.severity === 'error')

  return (
    <Card className={styles.attentionCenter}>
      <div className={styles.attentionHeader}>
        <div>
          <h2 className={styles.sectionTitle}>{t('dashboard.attention_title')}</h2>
          <p className={styles.attentionDescription}>
            {t('dashboard.attention_summary', { count: totalCount, categoryCount: items.length })}
          </p>
        </div>
        <Badge variant={hasBlockingItem ? 'error' : 'warning'}>
          {t(hasBlockingItem ? 'dashboard.attention_has_blockers' : 'dashboard.attention_review')}
        </Badge>
      </div>
      <ul className={styles.attentionList}>
        {items.map(item => (
          <li className={`${styles.attentionItem} ${styles[`attentionItem_${item.severity}`]}`} key={item.id}>
            <span className={styles.attentionDot} aria-hidden="true" />
            <div className={styles.attentionContent}>
              <strong>{t(`dashboard.attention_${item.id}_title`, { count: item.count })}</strong>
              <span>{t(`dashboard.attention_${item.id}_description`, {
                count: item.count,
                format: t(`export.formats.${format}`),
              })}</span>
            </div>
            <Link to={item.to}>{t('dashboard.attention_open')}</Link>
          </li>
        ))}
      </ul>
    </Card>
  )
}
