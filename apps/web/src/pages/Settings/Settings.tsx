import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Card } from '@/components/ui/Card/Card'
import { Button } from '@/components/ui/Button/Button'
import { Input } from '@/components/ui/Input/Input'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { SvgIcon, type IconName } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { buildAutoNodeGroupTypeSettingsPatch } from '@/core/collections/auto-node-settings'
import { api } from '@/lib/api'
import { clearStoredApiKey } from '@/lib/auth'
import { useSettingsStore } from '@/store/settings.store'
import {
  DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES,
  MAX_BACKUP_FILE_BYTES,
  MAX_BACKUP_JSON_BYTES,
  normalizeDnsRealIpDomainList,
} from '@uni-conf/shared'
import type {
  AppSettings,
  AppSettingsPatch,
  AutoNodeGroupType,
  ExportNodeNamingMode,
  Language,
  RuleSetConversionPolicy,
  ThemePreference,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Settings.module.css'

const EXPORT_NODE_NAMING_PRESETS: Array<{ id: ExportNodeNamingMode; nameKey: string; descriptionKey: string }> = [
  { id: 'smart', nameKey: 'settings.naming_smart', descriptionKey: 'settings.naming_smart_desc' },
  { id: 'original', nameKey: 'settings.naming_original', descriptionKey: 'settings.naming_original_desc' },
  { id: 'region_sequence', nameKey: 'settings.naming_region_sequence', descriptionKey: 'settings.naming_region_sequence_desc' },
  { id: 'source_region_sequence', nameKey: 'settings.naming_source_region_sequence', descriptionKey: 'settings.naming_source_region_sequence_desc' },
]
const AUTO_NODE_GROUP_TYPE_PRESETS: Array<{ id: AutoNodeGroupType; nameKey: string; descriptionKey: string }> = [
  { id: 'url-test', nameKey: 'settings.auto_node_type_url_test', descriptionKey: 'settings.auto_node_type_url_test_desc' },
  { id: 'select', nameKey: 'settings.auto_node_type_select', descriptionKey: 'settings.auto_node_type_select_desc' },
  { id: 'fallback', nameKey: 'settings.auto_node_type_fallback', descriptionKey: 'settings.auto_node_type_fallback_desc' },
]
const THEME_OPTIONS: Array<{ id: ThemePreference; icon: IconName; labelKey: string }> = [
  { id: 'system', icon: 'monitor', labelKey: 'settings.theme_system' },
  { id: 'light', icon: 'sun', labelKey: 'settings.theme_light' },
  { id: 'dark', icon: 'moon', labelKey: 'settings.theme_dark' },
]

interface OptionItem<T extends string> {
  id: T
  label: ReactNode
  title?: string
}

function OptionButtonGroup<T extends string>({
  options,
  isActive,
  disabled,
  onSelect,
}: {
  options: readonly OptionItem<T>[]
  isActive: (id: T) => boolean
  disabled: boolean
  onSelect: (id: T) => void
}) {
  return (
    <div className={styles.optionGroup}>
      {options.map(opt => {
        const active = isActive(opt.id)
        return (
          <button
            key={opt.id}
            type="button"
            className={`${styles.optionBtn} ${active ? styles.active : ''}`}
            aria-pressed={active}
            disabled={disabled}
            title={opt.title}
            onClick={() => onSelect(opt.id)}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export function Settings() {
  const { t, i18n } = useTranslation()
  const confirmAction = useConfirmDialog()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const settingsReadyRef = useRef(false)
  const settingsMutationRef = useRef(false)
  const pendingSettingsMutationRef = useRef<{ patch: AppSettingsPatch; onFailure?: () => void } | null>(null)
  const dataActionRef = useRef<'export' | 'import' | 'clear' | null>(null)
  const [settingsLoading, setSettingsLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dataAction, setDataAction] = useState<'export' | 'import' | 'clear' | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<unknown | null>(null)
  const [autoRefreshIntervalDraft, setAutoRefreshIntervalDraft] = useState(DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES)
  const [dnsRealIpDomainsDraft, setDnsRealIpDomainsDraft] = useState('')
  const [dnsRealIpDomainsError, setDnsRealIpDomainsError] = useState<string | null>(null)
  const {
    language,
    theme,
    exportNodeNamingMode,
    dnsRealIpDomains,
    showCompatibilityWarnings,
    ruleSetConversionPolicy,
    enableAutoRefresh,
    autoRefreshInterval,
    autoNodeGroupsEnabled,
    autoNodeGroupTypes,
    autoNodeGroupIncludeFlag,
    applySettings,
  } = useSettingsStore()

  const hydrateDrafts = useCallback((settings: AppSettings) => {
    applySettings(settings)
    setAutoRefreshIntervalDraft(settings.autoRefreshInterval)
    setDnsRealIpDomainsDraft(settings.dnsRealIpDomains.join(', '))
  }, [applySettings])

  const persistSettings = async (patch: AppSettingsPatch, onFailure?: () => void) => {
    if (!settingsReadyRef.current || dataActionRef.current != null) return
    if (settingsMutationRef.current) {
      const pending = pendingSettingsMutationRef.current
      pendingSettingsMutationRef.current = {
        patch: { ...pending?.patch, ...patch },
        onFailure: onFailure ?? pending?.onFailure,
      }
      return
    }
    settingsMutationRef.current = true
    setSaving(true)
    setActionError(null)
    setSuccessMessage(null)
    try {
      const updated = await api.settings.update(patch)
      hydrateDrafts(updated)
      if (patch.language) await i18n.changeLanguage(updated.language)
    } catch (error) {
      onFailure?.()
      setActionError(error)
    } finally {
      settingsMutationRef.current = false
      setSaving(false)
      const pending = pendingSettingsMutationRef.current
      pendingSettingsMutationRef.current = null
      if (pending) {
        queueMicrotask(() => { void persistSettings(pending.patch, pending.onFailure) })
      }
    }
  }

  useEffect(() => {
    queueMicrotask(() => {
      void api.settings.get()
        .then(settings => {
          hydrateDrafts(settings)
          void i18n.changeLanguage(settings.language)
        })
        .catch(error => setActionError(error))
        .finally(() => {
          settingsReadyRef.current = true
          setSettingsLoading(false)
        })
    })
  }, [hydrateDrafts, i18n])

  const synchronizeSettings = useCallback(async () => {
    try {
      const updated = await api.settings.get()
      hydrateDrafts(updated)
      await i18n.changeLanguage(updated.language)
    } catch (error) {
      setActionError(error)
    }
  }, [hydrateDrafts, i18n])

  const runDataAction = async (
    action: 'export' | 'import' | 'clear',
    task: () => Promise<void>,
    options?: { beforeStart?: () => Promise<boolean>; cleanup?: () => void },
  ) => {
    if (!settingsReadyRef.current || dataActionRef.current != null || settingsMutationRef.current) return
    dataActionRef.current = action
    if (options?.beforeStart && !(await options.beforeStart())) {
      dataActionRef.current = null
      return
    }
    setDataAction(action)
    setActionError(null)
    setSuccessMessage(null)
    try {
      await task()
    } catch (error) {
      setActionError(error)
    } finally {
      dataActionRef.current = null
      setDataAction(null)
      options?.cleanup?.()
    }
  }

  const handleExport = () => runDataAction(
    'export',
    async () => {
      const blob = await api.settings.exportData()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `uni-conf-backup-${new Date().toISOString().slice(0, 10)}.json${blob.type === 'application/gzip' ? '.gz' : ''}`
      link.click()
      URL.revokeObjectURL(url)
      setSuccessMessage(t('settings.export_success'))
    },
    { beforeStart: () => confirmAction({ description: t('settings.export_sensitive_confirm') }) },
  )

  const handleImport = (file: File | undefined) => {
    if (!file) return
    void runDataAction(
      'import',
      async () => {
        const compressed = file.name.toLowerCase().endsWith('.gz') || file.type === 'application/gzip'
        const limit = compressed ? MAX_BACKUP_FILE_BYTES : MAX_BACKUP_JSON_BYTES
        if (file.size > limit) {
          setActionError(t('settings.import_too_large', { size: limit / 1024 / 1024 }))
          return
        }
        let data: unknown
        if (compressed) {
          data = file.slice(0, file.size, 'application/gzip')
        } else if (file.size > MAX_BACKUP_FILE_BYTES) {
          const gzip = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob()
          if (gzip.size > MAX_BACKUP_FILE_BYTES) {
            setActionError(t('settings.import_too_large', { size: MAX_BACKUP_FILE_BYTES / 1024 / 1024 }))
            return
          }
          data = gzip.slice(0, gzip.size, 'application/gzip')
        } else {
          data = JSON.parse(await file.text()) as unknown
        }
        const validation = await api.settings.validateImportData(data)
        if (!(await confirmAction({
          description: t('settings.import_confirm', { count: validation.totalRows, version: validation.version }),
          danger: true,
        }))) return
        await api.settings.importData(data)
        setSuccessMessage(t('settings.import_success'))
        await synchronizeSettings()
      },
      { cleanup: () => { if (fileInputRef.current) fileInputRef.current.value = '' } },
    )
  }

  const handleClear = () => runDataAction(
    'clear',
    async () => {
      await api.settings.clearData()
      setSuccessMessage(t('settings.clear_success'))
      await synchronizeSettings()
    },
    {
      beforeStart: () => confirmAction({
        description: t('settings.clear_confirm'),
        confirmLabel: t('common.delete'),
        danger: true,
      }),
    },
  )

  const handleForgetAccessKey = async () => {
    if (!(await confirmAction({ description: t('settings.access_key_clear_confirm'), danger: true }))) return
    clearStoredApiKey()
    window.location.reload()
  }

  const settingsControlsLocked = settingsLoading || dataAction != null
  const actionLocked = settingsLoading || saving || dataAction != null

  return (
    <div className={`${pageStyles.page} ${styles.page}`}>
      <PageHeader title={t('settings.title')} />
      {actionError != null && <ErrorNotice error={actionError} />}
      {settingsLoading && <div className={styles.status} role="status">{t('common.loading')}</div>}
      {saving && <div className={styles.status} role="status">{t('settings.saving')}</div>}

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.language')}</h2>
        <OptionButtonGroup<Language>
          options={[{ id: 'zh', label: '中文' }, { id: 'en', label: 'English' }]}
          isActive={id => language === id}
          disabled={settingsControlsLocked}
          onSelect={lang => void persistSettings({ language: lang })}
        />
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.theme')}</h2>
        <OptionButtonGroup<ThemePreference>
          options={THEME_OPTIONS.map(opt => ({
            id: opt.id,
            label: (
              <>
                <span className={styles.themeIcon}><SvgIcon name={opt.icon} /></span>
                {t(opt.labelKey)}
              </>
            ),
          }))}
          isActive={id => theme === id}
          disabled={settingsControlsLocked}
          onSelect={nextTheme => void persistSettings({ theme: nextTheme })}
        />
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.export_node_naming')}</h2>
        <OptionButtonGroup<ExportNodeNamingMode>
          options={EXPORT_NODE_NAMING_PRESETS.map(p => ({ id: p.id, label: t(p.nameKey), title: t(p.descriptionKey) }))}
          isActive={id => exportNodeNamingMode === id}
          disabled={settingsControlsLocked}
          onSelect={mode => void persistSettings({ exportNodeNamingMode: mode })}
        />
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.dns')}</h2>
        <div className={styles.hint}>{t('settings.dns_hint')}</div>
        <Input
          label={t('settings.dns_real_ip_domains')}
          value={dnsRealIpDomainsDraft}
          placeholder="*.example.local, api.example.com"
          error={dnsRealIpDomainsError ?? undefined}
          helperText={t('settings.dns_real_ip_domains_hint')}
          onChange={event => {
            setDnsRealIpDomainsDraft(event.target.value)
            setDnsRealIpDomainsError(null)
          }}
          onBlur={() => {
            const domains = normalizeDnsRealIpDomainList(
              dnsRealIpDomainsDraft.split(',').map(d => d.trim()).filter(Boolean),
            )
            if (!domains) {
              setDnsRealIpDomainsError(t('settings.dns_real_ip_domains_invalid'))
              return
            }
            const canonicalDraft = domains.join(', ')
            setDnsRealIpDomainsDraft(canonicalDraft)
            if (canonicalDraft === dnsRealIpDomains.join(', ')) return
            void persistSettings(
              { dnsRealIpDomains: domains },
              () => {
                setDnsRealIpDomainsDraft(dnsRealIpDomains.join(', '))
                setDnsRealIpDomainsError(null)
              },
            )
          }}
          disabled={settingsControlsLocked}
        />
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.auto_node_groups')}</h2>
        <label className={styles.toggleRow}>
          <input
            type="checkbox"
            checked={autoNodeGroupsEnabled}
            onChange={e => void persistSettings({ autoNodeGroupsEnabled: e.target.checked })}
            disabled={settingsControlsLocked}
          />
          <span>{t('settings.auto_node_groups_enabled')}</span>
        </label>
        <OptionButtonGroup<AutoNodeGroupType>
          options={AUTO_NODE_GROUP_TYPE_PRESETS.map(p => ({ id: p.id, label: t(p.nameKey), title: t(p.descriptionKey) }))}
          isActive={id => autoNodeGroupTypes.includes(id)}
          disabled={settingsControlsLocked || !autoNodeGroupsEnabled}
          onSelect={type => void persistSettings(buildAutoNodeGroupTypeSettingsPatch(autoNodeGroupTypes, type))}
        />
        <label className={styles.toggleRow}>
          <input
            type="checkbox"
            checked={autoNodeGroupIncludeFlag}
            onChange={e => void persistSettings({ autoNodeGroupIncludeFlag: e.target.checked })}
            disabled={settingsControlsLocked || !autoNodeGroupsEnabled}
          />
          <span>{t('settings.auto_node_include_flag')}</span>
        </label>
        <div className={styles.hint}>{t('settings.auto_node_groups_hint')}</div>
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.features')}</h2>
        <div id="rule-set-conversion" className={styles.settingBlock}>
          <div className={styles.settingLabel}>{t('settings.rule_set_conversion_policy')}</div>
          <OptionButtonGroup<RuleSetConversionPolicy>
            options={(['compatible', 'strict'] as const).map(p => ({ id: p, label: t(`settings.rule_set_conversion_${p}`) }))}
            isActive={id => ruleSetConversionPolicy === id}
            disabled={settingsControlsLocked}
            onSelect={policy => void persistSettings({ ruleSetConversionPolicy: policy })}
          />
          <div className={styles.hint}>{t(`settings.rule_set_conversion_${ruleSetConversionPolicy}_hint`)}</div>
        </div>
        <label className={styles.toggleRow}>
          <input
            type="checkbox"
            checked={showCompatibilityWarnings}
            onChange={e => void persistSettings({ showCompatibilityWarnings: e.target.checked })}
            disabled={settingsControlsLocked}
          />
          <span>{t('settings.show_compat_warnings')}</span>
        </label>
        <div className={styles.hint}>{t('settings.show_compat_warnings_hint')}</div>
        <label className={styles.toggleRow}>
          <input
            type="checkbox"
            checked={enableAutoRefresh}
            onChange={e => void persistSettings({ enableAutoRefresh: e.target.checked })}
            disabled={settingsControlsLocked}
          />
          <span>{t('settings.auto_refresh')}</span>
        </label>
        <div className={styles.hint}>{t('settings.auto_refresh_hint')}</div>
        <Input
          label={t('settings.auto_refresh_interval')}
          type="number"
          min="5"
          value={autoRefreshIntervalDraft}
          onChange={e => setAutoRefreshIntervalDraft(Math.max(5, Number(e.target.value) || DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES))}
          onBlur={e => {
            const value = Math.max(5, Number(e.target.value) || DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES)
            void persistSettings({ autoRefreshInterval: value }, () => setAutoRefreshIntervalDraft(autoRefreshInterval))
          }}
          disabled={settingsControlsLocked || !enableAutoRefresh}
        />
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.data')}</h2>
        <div className={styles.hint}>{t('settings.data_sensitive_hint')}</div>
        <div className={styles.actionGroup}>
          <Button
            variant="secondary"
            loading={dataAction === 'export'}
            disabled={settingsLoading || saving || (dataAction != null && dataAction !== 'export')}
            onClick={() => void handleExport()}
          >
            {t('settings.export_data')}
          </Button>
          <Button
            variant="secondary"
            loading={dataAction === 'import'}
            disabled={actionLocked}
            onClick={() => fileInputRef.current?.click()}
          >
            {t('settings.import_data')}
          </Button>
          <Button
            variant="danger"
            loading={dataAction === 'clear'}
            disabled={settingsLoading || saving || (dataAction != null && dataAction !== 'clear')}
            onClick={() => void handleClear()}
          >
            {t('settings.clear_data')}
          </Button>
        </div>
        <input
          ref={fileInputRef}
          className={styles.fileInput}
          type="file"
          accept="application/json,application/gzip,.json,.gz"
          disabled={actionLocked}
          onChange={e => handleImport(e.target.files?.[0])}
        />
        {successMessage && <div className={styles.success} role="status">{successMessage}</div>}
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.access')}</h2>
        <div className={styles.hint}>{t('settings.access_key_hint')}</div>
        <div className={styles.actionGroup}>
          <Button variant="secondary" disabled={actionLocked} onClick={() => void handleForgetAccessKey()}>
            {t('settings.access_key_clear')}
          </Button>
        </div>
      </Card>

      <Card className={styles.section}>
        <h2 className={styles.sectionTitle}>{t('settings.about')}</h2>
        <div className={styles.aboutGrid}>
          <div className={styles.aboutItem}>
            <span className={styles.aboutLabel}>{t('settings.version')}</span>
            <span className={styles.aboutValue}>0.1.0</span>
          </div>
          <div className={styles.aboutItem}>
            <span className={styles.aboutLabel}>Slogan</span>
            <span className={styles.aboutValue}>Manage once, export everywhere.</span>
          </div>
        </div>
      </Card>
    </div>
  )
}
