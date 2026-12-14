import { SubscriptionQrModal } from '@/components/export/SubscriptionQrModal'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Card } from '@/components/ui/Card/Card'
import { Button } from '@/components/ui/Button/Button'
import { Badge } from '@/components/ui/Badge/Badge'
import { TextareaField } from '@/components/ui/FormFields/FormFields'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { StatsGridSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { PlusIcon, SvgIcon, type IconName } from '@/components/ui/Icons/Icons'
import { buildUniversalSubscriptionUrl } from '@/core/export/quick-subscriptions'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import { deriveDashboardAttention, type DashboardAttentionItem } from '@/core/dashboard/attention-center'
import { summarizeDashboardSourceCreateResults } from '@/core/sources/dashboard-source-create'
import { parseSubscriptionUrls } from '@/core/sources/subscription-urls'
import { api } from '@/lib/api'
import { toast } from '@/store/toast.store'
import type { DashboardStats, ExportFormat } from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Dashboard.module.css'

export function Dashboard() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const statsRef = useRef<DashboardStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [showQr, setShowQr] = useState(false)
  const [sourceUrl, setSourceUrl] = useState('')
  const [setupError, setSetupError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [refreshingSources, setRefreshingSources] = useState(false)
  const { isCopied, copy } = useCopyWithFeedback()

  const loadStats = useCallback(async () => {
    const isInitial = statsRef.current === null
    if (isInitial) {
      setLoading(true)
      setError(null)
    }
    try {
      const nextStats = await api.dashboard.stats()
      statsRef.current = nextStats
      setStats(nextStats)
      setError(null)
    } catch (e) {
      if (statsRef.current) toast.error(e)
      else setError(e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    queueMicrotask(() => {
      void loadStats()
    })
  }, [loadStats])

  const canSubmitSetup = parseSubscriptionUrls(sourceUrl).length > 0

  const handleSetupSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const urls = parseSubscriptionUrls(sourceUrl)
    if (urls.length === 0) return

    setCreating(true)
    setSetupError(null)
    try {
      const results = await Promise.allSettled(urls.map(url => api.sources.create({ url })))
      const summary = summarizeDashboardSourceCreateResults(urls, results)
      setSourceUrl(summary.nextInput)

      if (summary.error?.kind === 'save-failed') {
        setSetupError(t('sources.save_failed_count', {
          count: summary.error.count ?? 0,
          message: summary.error.message,
        }))
        return
      }
      if (summary.error?.kind === 'refresh-failed') {
        setSetupError(t('dashboard.source_refresh_failed', { error: summary.error.message }))
        return
      }

      await loadStats()
    } catch (cause) {
      setSetupError((cause as Error).message)
    } finally {
      setCreating(false)
    }
  }

  const handleRefreshAllSources = async () => {
    if (refreshingSources) return
    setRefreshingSources(true)
    try {
      const sources = await api.sources.list()
      const refreshable = sources.filter(source => source.enabled && source.type !== 'manual')
      if (refreshable.length === 0) {
        toast.warning(t('dashboard.no_refreshable_sources'))
        return
      }
      const results = await Promise.allSettled(refreshable.map(source => api.sources.refresh(source.id)))
      const succeeded = results.filter(result => result.status === 'fulfilled' && result.value.success).length
      const failed = results.length - succeeded
      if (failed === 0) toast.success(t('sources.refresh_all_success', { count: succeeded }))
      else if (succeeded === 0) toast.error(t('sources.refresh_all_failed', { count: failed }))
      else toast.warning(t('sources.refresh_all_partial', { succeeded, failed }))
      await loadStats()
    } catch (cause) {
      toast.error(cause)
    } finally {
      setRefreshingSources(false)
    }
  }

  const statCards: Array<{ label: string; value: number | string; icon: IconName; to: string; wide?: boolean }> = [
    { label: t('dashboard.sources'), value: stats?.sourceCount ?? 0, icon: 'package', to: '/sources' },
    { label: t('dashboard.nodes'), value: stats?.nodeCount ?? 0, icon: 'globe', to: '/nodes' },
    { label: t('dashboard.enabled_nodes'), value: stats?.enabledNodeCount ?? 0, icon: 'checkCircle', to: '/nodes' },
    { label: t('dashboard.collections'), value: stats?.collectionCount ?? 0, icon: 'layers', to: '/collections' },
    { label: t('dashboard.groups'), value: stats?.groupCount ?? 0, icon: 'groups', to: '/groups' },
    { label: t('dashboard.rules'), value: stats?.ruleCount ?? 0, icon: 'rules', to: '/rules' },
    { label: t('dashboard.export_configs'), value: stats?.exportConfigCount ?? 0, icon: 'rocket', to: '/export' },
    {
      label: t('dashboard.last_refreshed'),
      value: stats?.lastRefreshedAt ? new Date(stats.lastRefreshedAt).toLocaleString() : t('dashboard.never'),
      icon: 'clock',
      to: '/sources',
      wide: true,
    },
  ]

  const hasUsableNodes = (stats?.enabledNodeCount ?? 0) > 0
  const needsFirstSetup = !loading && stats?.sourceCount === 0 && stats.nodeCount === 0
  const subscriptionUrl = stats?.defaultExportToken && stats.defaultExportEnabled !== false
    ? buildUniversalSubscriptionUrl(window.location.origin, stats.defaultExportToken)
    : null
  const attentionItems = stats ? deriveDashboardAttention(stats) : []

  const headerActions = !loading && stats && !needsFirstSetup ? (
    <>
      {(stats.sourceCount ?? 0) > 0 && (
        <Button
          variant="secondary"
          loading={refreshingSources}
          icon={<SvgIcon name="refresh" size={15} />}
          onClick={() => void handleRefreshAllSources()}
        >
          {t('dashboard.refresh_all_sources')}
        </Button>
      )}
      <Button icon={<PlusIcon />} onClick={() => void navigate('/rules?create=1')}>
        {t('dashboard.quick_add_rule')}
      </Button>
    </>
  ) : undefined

  return (
    <div className={pageStyles.pageLg}>
      <PageHeader title={t('dashboard.title')} actions={headerActions} />

      {needsFirstSetup && (
        <Card className={styles.onboardingCard}>
          <div className={styles.onboardingHeader}>
            <h2 className={styles.sectionTitle}>{t('dashboard.setup_dialog_title')}</h2>
            <p className={styles.sectionDescription}>{t('dashboard.setup_description')}</p>
          </div>

          <form className={styles.onboardingForm} onSubmit={event => void handleSetupSubmit(event)}>
            <TextareaField
              label={t('sources.url')}
              value={sourceUrl}
              onChange={event => setSourceUrl(event.target.value)}
              placeholder={t('sources.url_placeholder')}
              required
              disabled={creating}
              aria-invalid={Boolean(setupError)}
              aria-describedby={setupError ? 'dashboard-setup-error' : undefined}
            />
            {setupError && (
              <div id="dashboard-setup-error" className={styles.inlineError} role="alert">
                {setupError}
              </div>
            )}
            <div className={styles.onboardingActions}>
              <Button type="submit" loading={creating} disabled={!canSubmitSetup || creating}>
                {t('dashboard.setup_submit')}
              </Button>
              <div className={styles.onboardingLinks}>
                <span>{t('dashboard.setup_other_methods')}</span>
                <Link to="/nodes?create=1">{t('nodes.add_manual')}</Link>
                <Link to="/sources">{t('dashboard.setup_manage_sources')}</Link>
              </div>
            </div>
          </form>
        </Card>
      )}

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
                <Button
                  disabled={!subscriptionUrl}
                  icon={<SvgIcon name={isCopied() ? 'check' : 'copy'} size={15} />}
                  onClick={() => subscriptionUrl && void copy(subscriptionUrl)}
                >
                  {t('dashboard.copy_subscription')}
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
        <StatsGridSkeleton count={6} />
      ) : !stats && error != null ? (
        <LoadErrorState error={error} onRetry={() => void loadStats()} />
      ) : stats ? (
        <div className={styles.statsGrid}>
          {statCards.map(stat => (
            <Link key={stat.label} to={stat.to} className={`${styles.statLink} ${stat.wide ? styles.wide : ''}`}>
              <Card className={styles.statCard} hover>
                <div className={styles.statIcon}><SvgIcon name={stat.icon} /></div>
                <div className={styles.statValue}>{stat.value}</div>
                <div className={styles.statLabel}>{stat.label}</div>
              </Card>
            </Link>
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
