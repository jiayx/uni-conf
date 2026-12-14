import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Card } from '@/components/ui/Card/Card'
import { Button } from '@/components/ui/Button/Button'
import { Input } from '@/components/ui/Input/Input'
import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { ListSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { formFieldStyles } from '@/components/ui/FormFields/FormFields'
import { SvgIcon, type IconName } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { useUnsavedChangesGuard } from '@/core/forms/use-unsaved-changes'
import { api } from '@/lib/api'
import { clearStoredApiKey, getStoredApiKey } from '@/lib/auth'
import { resetAllStores, useSettingsStore } from '@/store'
import { toast } from '@/store/toast.store'
import {
  DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES,
  MAX_BACKUP_FILE_BYTES,
  MAX_BACKUP_JSON_BYTES,
  normalizeDnsRealIpDomainList,
} from '@uni-conf/shared'
import type {
  AppSettings,
  AppSettingsPatch,
  ExportNodeNamingMode,
  Language,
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
const THEME_OPTIONS: Array<{ id: ThemePreference; icon: IconName; labelKey: string }> = [
  { id: 'system', icon: 'monitor', labelKey: 'settings.theme_system' },
  { id: 'light', icon: 'sun', labelKey: 'settings.theme_light' },
  { id: 'dark', icon: 'moon', labelKey: 'settings.theme_dark' },
]

interface OptionItem<T extends string> {
  id: T
  label: ReactNode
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
  const pendingSettingsMutationRef = useRef<{ patch: AppSettingsPatch; onSuccess?: (updated: AppSettings) => void; onFailure?: () => void } | null>(null)
  const dataActionRef = useRef<'export' | 'import' | 'clear' | null>(null)
  const [settingsLoading, setSettingsLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const [dataAction, setDataAction] = useState<'export' | 'import' | 'clear' | null>(null)
  const [autoRefreshIntervalDraft, setAutoRefreshIntervalDraft] = useState(String(DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES))
  const [autoRefreshIntervalError, setAutoRefreshIntervalError] = useState<string | null>(null)
  const [dnsRealIpDomainsDraft, setDnsRealIpDomainsDraft] = useState('')
  const [dnsRealIpDomainsError, setDnsRealIpDomainsError] = useState<string | null>(null)
  const hasStoredAccessKey = Boolean(getStoredApiKey())

  const {
    language,
    theme,
    exportNodeNamingMode,
    dnsRealIpDomains,
    enableAutoRefresh,
    autoRefreshInterval,
    applySettings,
  } = useSettingsStore()

  const canonicalDnsDraft = dnsRealIpDomains.join(', ')
  const dnsDirty = !settingsLoading && dnsRealIpDomainsDraft.trim() !== canonicalDnsDraft.trim()
  const intervalDirty = !settingsLoading && autoRefreshIntervalDraft.trim() !== String(autoRefreshInterval)
  useUnsavedChangesGuard(dnsDirty || intervalDirty)

  const hydrateAll = useCallback((settings: AppSettings) => {
    applySettings(settings)
    setAutoRefreshIntervalDraft(String(settings.autoRefreshInterval))
    setAutoRefreshIntervalError(null)
    setDnsRealIpDomainsDraft(settings.dnsRealIpDomains.join(', '))
    setDnsRealIpDomainsError(null)
  }, [applySettings])

  const persistSettings = async (
    patch: AppSettingsPatch,
    callbacks?: { onSuccess?: (updated: AppSettings) => void; onFailure?: () => void },
  ) => {
    if (!settingsReadyRef.current || dataActionRef.current != null) return
    if (settingsMutationRef.current) {
      const pending = pendingSettingsMutationRef.current
      pendingSettingsMutationRef.current = {
        patch: { ...pending?.patch, ...patch },
        onSuccess: updated => {
          pending?.onSuccess?.(updated)
          callbacks?.onSuccess?.(updated)
        },
        onFailure: () => {
          pending?.onFailure?.()
          callbacks?.onFailure?.()
        },
      }
      return
    }
    settingsMutationRef.current = true
    setSaving(true)
    try {
      const updated = await api.settings.update(patch)
      applySettings(updated)
      callbacks?.onSuccess?.(updated)
      if (patch.language) await i18n.changeLanguage(updated.language)
    } catch (error) {
      callbacks?.onFailure?.()
      toast.error(error)
    } finally {
      settingsMutationRef.current = false
      setSaving(false)
      const pending = pendingSettingsMutationRef.current
      pendingSettingsMutationRef.current = null
      if (pending) {
        queueMicrotask(() => {
          void persistSettings(pending.patch, { onSuccess: pending.onSuccess, onFailure: pending.onFailure })
        })
      }
    }
  }

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true)
    setLoadError(null)
    try {
      const settings = await api.settings.get()
      hydrateAll(settings)
      await i18n.changeLanguage(settings.language)
      settingsReadyRef.current = true
    } catch (error) {
      setLoadError(error)
    } finally {
      setSettingsLoading(false)
    }
  }, [hydrateAll, i18n])

  useEffect(() => {
    queueMicrotask(() => {
      void loadSettings()
    })
  }, [loadSettings])

  const synchronizeSettings = useCallback(async () => {
    try {
      const updated = await api.settings.get()
      hydrateAll(updated)
      await i18n.changeLanguage(updated.language)
    } catch (error) {
      toast.error(error)
    }
  }, [hydrateAll, i18n])

  const handleSaveDnsDomains = (event: FormEvent) => {
    event.preventDefault()
    const domains = normalizeDnsRealIpDomainList(
      dnsRealIpDomainsDraft.split(',').map(d => d.trim()).filter(Boolean),
    )
    if (!domains) {
      setDnsRealIpDomainsError(t('settings.dns_real_ip_domains_invalid'))
      return
    }
    setDnsRealIpDomainsError(null)
    const canonical = domains.join(', ')
    setDnsRealIpDomainsDraft(canonical)
    if (canonical === canonicalDnsDraft) return
    void persistSettings(
      { dnsRealIpDomains: domains },
      {
        onSuccess: updated => {
          setDnsRealIpDomainsDraft(updated.dnsRealIpDomains.join(', '))
          toast.success(t('settings.saved'))
        },
        onFailure: () => setDnsRealIpDomainsDraft(canonicalDnsDraft),
      },
    )
  }

  const handleSaveRefreshInterval = (event: FormEvent) => {
    event.preventDefault()
    const parsed = Number(autoRefreshIntervalDraft.trim())
    if (!Number.isFinite(parsed) || autoRefreshIntervalDraft.trim() === '') {
      setAutoRefreshIntervalError(t('settings.auto_refresh_interval_invalid'))
      return
    }
    const clamped = Math.max(5, Math.floor(parsed))
    setAutoRefreshIntervalError(null)
    setAutoRefreshIntervalDraft(String(clamped))
    if (clamped === autoRefreshInterval) return
    void persistSettings(
      { autoRefreshInterval: clamped },
      {
        onSuccess: updated => {
          setAutoRefreshIntervalDraft(String(updated.autoRefreshInterval))
          toast.success(t('settings.saved'))
        },
        onFailure: () => setAutoRefreshIntervalDraft(String(autoRefreshInterval)),
      },
    )
  }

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
    try {
      await task()
    } catch (error) {
      toast.error(error)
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
      toast.success(t('settings.export_success'))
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
          toast.error(t('settings.import_too_large', { size: limit / 1024 / 1024 }))
          return
        }
        let data: unknown
        if (compressed) {
          data = file.slice(0, file.size, 'application/gzip')
        } else if (file.size > MAX_BACKUP_FILE_BYTES) {
          const gzip = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob()
          if (gzip.size > MAX_BACKUP_FILE_BYTES) {
            toast.error(t('settings.import_too_large', { size: MAX_BACKUP_FILE_BYTES / 1024 / 1024 }))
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
        resetAllStores()
        toast.success(t('settings.import_success'))
        await synchronizeSettings()
      },
      { cleanup: () => { if (fileInputRef.current) fileInputRef.current.value = '' } },
    )
  }

  const handleClear = () => runDataAction(
    'clear',
    async () => {
      await api.settings.clearData()
      resetAllStores()
      toast.success(t('settings.clear_success'))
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
  const activeNamingPreset = EXPORT_NODE_NAMING_PRESETS.find(preset => preset.id === exportNodeNamingMode)
    ?? EXPORT_NODE_NAMING_PRESETS[0]!

  return (
    <div className={`${pageStyles.page} ${styles.page}`}>
      <PageHeader title={t('settings.title')} />

      {settingsLoading ? (
        <ListSkeleton count={4} />
      ) : loadError != null ? (
        <LoadErrorState error={loadError} onRetry={() => void loadSettings()} />
      ) : (
        <>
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
              options={EXPORT_NODE_NAMING_PRESETS.map(p => ({ id: p.id, label: t(p.nameKey) }))}
              isActive={id => exportNodeNamingMode === id}
              disabled={settingsControlsLocked}
              onSelect={mode => void persistSettings({ exportNodeNamingMode: mode })}
            />
            <div className={styles.hint}>{t(activeNamingPreset.descriptionKey)}</div>
          </Card>

          <Card id="dns" className={styles.section}>
            <h2 className={styles.sectionTitle}>{t('settings.dns')}</h2>
            <form className={styles.inlineFormGroup} onSubmit={handleSaveDnsDomains}>
              <label htmlFor="settings-dns-real-ip" className={formFieldStyles.label}>
                {t('settings.dns_real_ip_domains')}
              </label>
              <div className={styles.inlineFormRow}>
                <div className={styles.inlineFormField}>
                  <Input
                    id="settings-dns-real-ip"
                    value={dnsRealIpDomainsDraft}
                    placeholder="*.example.local, api.example.com"
                    aria-invalid={Boolean(dnsRealIpDomainsError)}
                    onChange={event => {
                      setDnsRealIpDomainsDraft(event.target.value)
                      setDnsRealIpDomainsError(null)
                    }}
                    disabled={settingsControlsLocked}
                  />
                </div>
                <Button type="submit" variant="secondary" disabled={settingsControlsLocked || !dnsDirty} loading={saving && dnsDirty}>
                  {t('common.save')}
                </Button>
              </div>
              {dnsRealIpDomainsError ? (
                <span className={styles.fieldError} role="alert">{dnsRealIpDomainsError}</span>
              ) : (
                <span className={styles.hint}>{t('settings.dns_real_ip_domains_hint')}</span>
              )}
            </form>
          </Card>

          <Card className={styles.section}>
            <h2 className={styles.sectionTitle}>{t('settings.features')}</h2>
            <div className={styles.toggleRow}>
              <EnabledSwitch
                checked={enableAutoRefresh}
                aria-label={t('settings.auto_refresh')}
                disabled={settingsControlsLocked}
                onClick={() => void persistSettings({ enableAutoRefresh: !enableAutoRefresh })}
              />
              <span>{t('settings.auto_refresh')}</span>
            </div>
            <form className={styles.inlineFormGroup} onSubmit={handleSaveRefreshInterval} noValidate>
              <label htmlFor="settings-auto-refresh-interval" className={formFieldStyles.label}>
                {t('settings.auto_refresh_interval')}
              </label>
              <div className={styles.inlineFormRow}>
                <div className={styles.inlineFormField}>
                  <Input
                    id="settings-auto-refresh-interval"
                    type="number"
                    min="5"
                    value={autoRefreshIntervalDraft}
                    aria-invalid={Boolean(autoRefreshIntervalError)}
                    onChange={e => {
                      setAutoRefreshIntervalDraft(e.target.value)
                      setAutoRefreshIntervalError(null)
                    }}
                    disabled={settingsControlsLocked || !enableAutoRefresh}
                  />
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={settingsControlsLocked || !enableAutoRefresh || !intervalDirty}
                  loading={saving && intervalDirty}
                >
                  {t('common.save')}
                </Button>
              </div>
              {autoRefreshIntervalError && (
                <span className={styles.fieldError} role="alert">{autoRefreshIntervalError}</span>
              )}
            </form>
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
          </Card>

          {hasStoredAccessKey && (
            <Card className={styles.section}>
              <h2 className={styles.sectionTitle}>{t('settings.access')}</h2>
              <div className={styles.hint}>{t('settings.access_key_hint')}</div>
              <div className={styles.actionGroup}>
                <Button variant="secondary" disabled={actionLocked} onClick={() => void handleForgetAccessKey()}>
                  {t('settings.access_key_clear')}
                </Button>
              </div>
            </Card>
          )}

          <p className={styles.aboutFooter}>{t('app.name')} · v0.1.0</p>
        </>
      )}
    </div>
  )
}
