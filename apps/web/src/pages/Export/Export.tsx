import { UniversalSubscriptionLinks } from '@/components/export/UniversalSubscriptionLinks/UniversalSubscriptionLinks'
import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SubscriptionQrModal } from '@/components/export/SubscriptionQrModal'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Card } from '@/components/ui/Card/Card'
import { Badge } from '@/components/ui/Badge/Badge'
import { FormModal, Modal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { AdvancedDetails, CheckboxField, SelectField } from '@/components/ui/FormFields/FormFields'
import { MultiSelect } from '@/components/ui/MultiSelect/MultiSelect'
import { PlusIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { CompatibilityWarningNotice } from '@/components/export/CompatibilityWarningNotice/CompatibilityWarningNotice'
import { TransformationReport } from '@/components/export/TransformationReport/TransformationReport'
import { api } from '@/lib/api'
import { saveExportDownload } from '@/core/export/download-file'
import { maskSubscriptionTokenUrl } from '@/core/sources/source-url-privacy'
import { EXPORT_FORMAT_NAMES, EXPORT_FORMAT_OPTIONS } from '@/core/export/formats'
import { exportConfigScopeSummary } from '@/core/export/scope-summary'
import { exportWarningSummaryText, summarizeExportWarnings } from '@/core/export/warning-summary'
import { highlightExportContent } from '@/core/export/config-syntax'
import { buildPublicSubscriptionUrl, buildSubscriptionDisplayName } from '@/core/export/quick-subscriptions'
import { buildClientImportLink, type ClientImportLink } from '@/core/export/client-import-schemes'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useSetToggle } from '@/core/hooks/useSetToggle'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { describeCompatibleRuleSetFormats, getRemoteRuleSetCompatibilityMode, isRemoteRuleSetCompatible } from '@/core/remote-rules/compatibility'
import { getExportClientCapabilities, getExportSubscriptionFilename, isWorkspaceEntityId } from '@uni-conf/shared'
import type {
  CompatibilityWarning,
  ExportArtifactValidationResult,
  ExportConfig,
  ExportDownloadReadiness,
  ExportFormat,
  NodeCollection,
  ProxyGroup,
  ProxyRule,
  RemoteRuleSet,
  RuleSetConversionPolicy,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Export.module.css'

const BASE_URL = window.location.origin
const DEFAULT_EXPORT_CONFIG_ID = 'default-mihomo'

interface ExportForm {
  name: string
  format: ExportFormat
  enabled: boolean
  includeCollectionIds: string[]
  includeGroupIds: string[]
  includeRuleIds: string[]
  includeRemoteSetIds: string[]
  ruleSetConversionPolicy: 'inherit' | RuleSetConversionPolicy
}

const createEmptyForm = (): ExportForm => ({
  name: '',
  format: 'mihomo',
  enabled: true,
  includeCollectionIds: [],
  includeGroupIds: [],
  includeRuleIds: [],
  includeRemoteSetIds: [],
  ruleSetConversionPolicy: 'inherit',
})

const configToForm = (config: ExportConfig, name = config.name): ExportForm => ({
  name,
  format: config.format,
  enabled: config.enabled,
  includeCollectionIds: [...config.includeCollectionIds],
  includeGroupIds: [...config.includeGroupIds],
  includeRuleIds: [...config.includeRuleIds],
  includeRemoteSetIds: [...config.includeRemoteSetIds],
  ruleSetConversionPolicy: config.ruleSetConversionPolicy ?? 'inherit',
})

const isDefaultExportConfig = (config: ExportConfig): boolean =>
  isWorkspaceEntityId(config.id, DEFAULT_EXPORT_CONFIG_ID)

export function Export() {
  const { t } = useTranslation()
  const confirmAction = useConfirmDialog()
  const [configs, setConfigs] = useState<ExportConfig[]>([])
  const [globalRuleSetConversionPolicy, setGlobalRuleSetConversionPolicy] = useState<RuleSetConversionPolicy | null>(null)
  const [collections, setCollections] = useState<NodeCollection[]>([])
  const [groups, setGroups] = useState<ProxyGroup[]>([])
  const [rules, setRules] = useState<ProxyRule[]>([])
  const [remoteSets, setRemoteSets] = useState<RemoteRuleSet[]>([])
  const [loading, setLoading] = useState(true)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null)
  const [subscriptionQr, setSubscriptionQr] = useState<{ title: string; url: string } | null>(null)
  const [revealedUrlScopes, toggleUrlVisibility, setRevealedUrlScopes] = useSetToggle<string>()
  const modal = useFormModal<ExportForm, ExportConfig>(createEmptyForm)
  const { openEdit: openModalEdit } = modal
  const rowAction = useRowAction()
  const { setError: setRowActionError } = rowAction
  const { isCopied, copy } = useCopyWithFeedback()
  const previewRequestRef = useRef(0)

  const selectedFormatCapabilities = getExportClientCapabilities(modal.form.format)

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true)
    try {
      const [nextConfigs, nextCollections, nextGroups, nextRules, nextRemoteSets, nextSettings] = await Promise.all([
        api.export.listConfigs(),
        api.collections.list(),
        api.groups.list(),
        api.rules.list(),
        api.remoteRuleSets.list(),
        api.settings.get().catch(() => null),
      ])
      setConfigs(nextConfigs)
      setCollections(nextCollections)
      setGroups(nextGroups)
      setRules(nextRules)
      setRemoteSets(nextRemoteSets)
      if (nextSettings) setGlobalRuleSetConversionPolicy(nextSettings.ruleSetConversionPolicy)
      setRevealedUrlScopes(new Set())
    } catch (error) {
      setRowActionError(error)
    } finally {
      if (showLoading) setLoading(false)
    }
  }, [setRevealedUrlScopes, setRowActionError])

  useEffect(() => { queueMicrotask(() => { void load() }) }, [load])

  const openEdit = useCallback((config: ExportConfig) => {
    openModalEdit(config, configToForm(config))
  }, [openModalEdit])

  const openDuplicate = (config: ExportConfig) => {
    modal.openCreate(configToForm(config, t('export.copy_name', { name: config.name })))
  }

  useRequestedEdit(configs.filter(config => !isDefaultExportConfig(config)), openEdit)

  const hideRevealedUrl = (id: string) => {
    setRevealedUrlScopes(current => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }

  const handleSave = async () => {
    const payload = {
      ...modal.form,
      ruleSetConversionPolicy:
        modal.form.ruleSetConversionPolicy === 'inherit' ? null : modal.form.ruleSetConversionPolicy,
    }
    modal.setSaving(true)
    modal.setError(null)
    try {
      if (modal.editing) {
        const saved = await api.export.updateConfig(modal.editing.id, payload)
        setConfigs(current => current.map(c => (c.id === saved.id ? saved : c)))
      } else {
        const saved = await api.export.createConfig(payload)
        setConfigs(current => [...current, saved])
      }
      modal.setOpen(false)
      modal.setEditing(null)
      modal.setForm(createEmptyForm())
    } catch (error) {
      modal.setError(error)
    } finally {
      modal.setSaving(false)
    }
  }

  const runConfigAction = async (busyKey: string, task: () => Promise<string | void>) => {
    setActionNotice(null)
    await rowAction.run(busyKey, async () => {
      const notice = await task()
      if (notice) setActionNotice(notice)
    })
  }

  const handleDelete = async (config: ExportConfig) => {
    if (!(await confirmAction({
      description: t('export.delete_confirm_named', { name: config.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await runConfigAction(`delete:${config.id}`, async () => {
      await api.export.deleteConfig(config.id)
      setConfigs(current => current.filter(item => item.id !== config.id))
      hideRevealedUrl(config.id)
    })
  }

  const handleResetToken = async (config: ExportConfig) => {
    const profileName = isDefaultExportConfig(config) ? t('export.default_profile_name') : config.name
    if (!(await confirmAction({
      title: t('export.reset_token_title'),
      description: t('export.reset_token_confirm_named', { name: profileName }),
      confirmLabel: t('export.reset_token'),
      danger: true,
    }))) return
    await runConfigAction(`reset:${config.id}`, async () => {
      const updated = await api.export.resetToken(config.id)
      setConfigs(current => current.map(item => (item.id === updated.id ? updated : item)))
      hideRevealedUrl(config.id)
      return t('export.token_reset_success')
    })
  }

  const handleToggleEnabled = async (config: ExportConfig) => {
    const nextEnabled = !config.enabled
    const profileName = isDefaultExportConfig(config) ? t('export.default_profile_name') : config.name
    if (!nextEnabled && !(await confirmAction({
      title: t('export.pause_subscription_title'),
      description: t('export.pause_confirm_named', { name: profileName }),
      confirmLabel: t('export.pause_subscription'),
      danger: true,
    }))) return
    await runConfigAction(`toggle:${config.id}`, async () => {
      const updated = await api.export.updateConfig(config.id, { enabled: nextEnabled })
      setConfigs(current => current.map(item => (item.id === updated.id ? updated : item)))
      return t(nextEnabled ? 'export.link_resumed_success' : 'export.link_paused_success')
    })
  }

  const handleDownloadFormat = (config: ExportConfig, format: ExportFormat) =>
    rowAction.run(`download:${config.id}:${format}`, async () => {
      saveExportDownload(await api.export.downloadFormat(format, config.id))
    })

  const handlePreviewFormat = async (key: string, title: string, format: ExportFormat, configId?: string) => {
    const requestId = previewRequestRef.current + 1
    previewRequestRef.current = requestId
    const previous = previewModal?.key === key && previewModal.status === 'ready' ? previewModal : null
    setPreviewModal(previous
      ? { ...previous, refreshing: true, refreshError: undefined }
      : { key, title, format, configId, status: 'loading' })
    try {
      const result = await api.export.previewFormat(format, configId)
      if (previewRequestRef.current !== requestId) return
      setPreviewModal({
        key, title, format, configId, status: 'ready',
        content: result.content,
        contentType: result.contentType,
        warnings: result.warnings ?? [],
        artifactValidation: result.artifactValidation,
        readiness: result.readiness,
        refreshing: false,
      })
    } catch (e) {
      if (previewRequestRef.current !== requestId) return
      const error = (e as Error).message
      setPreviewModal(previous
        ? { ...previous, refreshing: false, refreshError: error }
        : { key, title, format, configId, status: 'error', error })
    }
  }

  const copyUrl = async (url: string, id: string) => {
    rowAction.setError(null)
    if (!(await copy(url, id))) rowAction.setError(new Error(t('common.clipboard_copy_failed')))
  }

  const handleFormatChange = (format: ExportFormat) => {
    modal.setForm(f => ({
      ...f,
      format,
      includeRemoteSetIds: f.includeRemoteSetIds.filter(id => {
        const remoteSet = remoteSets.find(item => item.id === id)
        return remoteSet ? isRemoteRuleSetCompatible(format, remoteSet) : false
      }),
    }))
  }

  const defaultConfig = configs.find(isDefaultExportConfig)
  const advancedConfigs = configs.filter(config => !isDefaultExportConfig(config))
  const inheritedConversionPolicyLabel = globalRuleSetConversionPolicy
    ? t('export.conversion_policy_badge_inherit_effective', {
        policy: t(`settings.rule_set_conversion_${globalRuleSetConversionPolicy}`),
      })
    : t('export.conversion_policy_badge_inherit')
  const conversionPolicyLabel = (policy: ExportConfig['ruleSetConversionPolicy']) =>
    policy ? t(`export.conversion_policy_badge_${policy}`) : inheritedConversionPolicyLabel
  const conversionPolicyBadgeVariant = (policy: ExportConfig['ruleSetConversionPolicy']): 'warning' | 'info' | 'default' =>
    policy === 'strict' ? 'warning' : policy === 'compatible' ? 'info' : 'default'

  return (
    <div className={pageStyles.pageLg}>
      <PageHeader
        title={t('export.title')}
        description={t('export.description')}
        actions={<Button onClick={() => modal.openCreate()} icon={<PlusIcon />}>{t('export.new_config')}</Button>}
      />
      {actionNotice && <div className={pageStyles.successBanner} role="status">{actionNotice}</div>}
      {rowAction.error != null && <ErrorNotice error={rowAction.error} className={pageStyles.errorBanner} />}
      {loading ? (
        <div className={pageStyles.loading}>{t('common.loading')}</div>
      ) : configs.length === 0 ? (
        <EmptyState title={t('export.empty_title')} description={t('export.empty_description')} action={{ label: t('export.new_config'), onClick: () => modal.openCreate() }} />
      ) : (
        <div className={styles.list}>
          {defaultConfig && (
            <Card className={styles.configCard}>
              <div className={styles.configHeader}>
                <div>
                  <div className={styles.configName}>{t('export.default_profile_name')}</div>
                  <div className={styles.badges}>
                    <Badge variant="purple">{t('export.all_formats')}</Badge>
                    <Badge variant={conversionPolicyBadgeVariant(defaultConfig.ruleSetConversionPolicy)}>
                      {conversionPolicyLabel(defaultConfig.ruleSetConversionPolicy)}
                    </Badge>
                  </div>
                </div>
                <div className={styles.configActions}>
                  <EnabledSwitch
                    checked={defaultConfig.enabled}
                    aria-label={defaultConfig.name}
                    loading={rowAction.busyId === `toggle:${defaultConfig.id}`}
                    onClick={() => void handleToggleEnabled(defaultConfig)}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={rowAction.busyId === `reset:${defaultConfig.id}`}
                    onClick={() => void handleResetToken(defaultConfig)}
                  >{t('export.reset_token')}</Button>
                </div>
              </div>
              {!defaultConfig.enabled && <div className={styles.disabledNotice}>{t('export.link_paused_hint')}</div>}
              <div className={styles.urlRow}>
                <div className={styles.urlLabelRow}>
                  <span className={styles.urlLabel}>{t('export.quick_links_label')}</span>
                  <Button variant="ghost" size="sm" onClick={() => toggleUrlVisibility(defaultConfig.id)}>
                    {t(revealedUrlScopes.has(defaultConfig.id) ? 'export.hide_urls' : 'export.reveal_urls')}
                  </Button>
                </div>
                <UniversalSubscriptionLinks
                  key={defaultConfig.token}
                  origin={BASE_URL}
                  token={defaultConfig.token}
                  enabled={defaultConfig.enabled}
                  revealed={revealedUrlScopes.has(defaultConfig.id)}
                />
                <AdvancedDetails summary={t('export.client_specific_links')} className={styles.advancedSummary}>
                  <p className={styles.scopeText}>{t('export.client_specific_hint')}</p>
                  <div className={styles.quickFormatList}>
                    {EXPORT_FORMAT_OPTIONS.map(item => {
                      const displayName = buildSubscriptionDisplayName(defaultConfig.name, EXPORT_FORMAT_NAMES[item.value])
                      const subUrl = buildPublicSubscriptionUrl(
                        BASE_URL, defaultConfig.token, getExportSubscriptionFilename(item.value), displayName,
                      )
                      const actionKey = `${defaultConfig.id}:${item.value}`
                      const formatName = t(`export.formats.${item.value}`)
                      return (
                        <div key={item.value} className={styles.quickFormatRow}>
                          <button
                            type="button"
                            className={styles.quickFormatPreview}
                            disabled={!defaultConfig.enabled}
                            aria-label={t('export.preview_format', { name: formatName })}
                            onClick={() => void handlePreviewFormat(actionKey, formatName, item.value)}
                          >
                            <strong className={styles.quickFormatName}>{formatName}</strong>
                            <code className={styles.urlCode}>
                              {revealedUrlScopes.has(defaultConfig.id) ? subUrl : maskSubscriptionTokenUrl(subUrl)}
                            </code>
                          </button>
                          <div className={styles.quickFormatActions}>
                            <SubscriptionUrlActions
                              enabled={defaultConfig.enabled}
                              importLink={buildClientImportLink(item.value, subUrl, displayName)}
                              copied={isCopied(actionKey)}
                              onCopy={() => void copyUrl(subUrl, actionKey)}
                              onShowQr={() => setSubscriptionQr({ title: t('export.qr_title', { name: formatName }), url: subUrl })}
                            />
                            <QuickExportMoreMenu
                              disabled={!defaultConfig.enabled || rowAction.busyId === `download:${actionKey}`}
                              onPreview={() => void handlePreviewFormat(actionKey, formatName, item.value)}
                              onDownload={() => void handleDownloadFormat(defaultConfig, item.value)}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </AdvancedDetails>
              </div>
            </Card>
          )}
          {advancedConfigs.length > 0 && <div className={styles.sectionLabel}>{t('export.advanced_profiles')}</div>}
          {advancedConfigs.map(cfg => {
            const subUrl = buildPublicSubscriptionUrl(
              BASE_URL,
              cfg.token,
              getExportSubscriptionFilename(cfg.format),
              buildSubscriptionDisplayName(cfg.name, EXPORT_FORMAT_NAMES[cfg.format]),
            )
            const deleting = rowAction.busyId === `delete:${cfg.id}`
            const actionKey = `${cfg.id}:${cfg.format}`
            return (
              <Card key={cfg.id} className={styles.configCard}>
                <div className={styles.configHeader}>
                  <div>
                    <div className={styles.configName}>{cfg.name}</div>
                    <div className={styles.badges}>
                      <Badge variant="purple">{cfg.format.toUpperCase()}</Badge>
                      <Badge variant={conversionPolicyBadgeVariant(cfg.ruleSetConversionPolicy)}>
                        {conversionPolicyLabel(cfg.ruleSetConversionPolicy)}
                      </Badge>
                    </div>
                    <div className={styles.scopeText}>
                      {exportConfigScopeSummary(cfg, collections, groups, rules, remoteSets, t)}
                    </div>
                  </div>
                  <div className={styles.configActions}>
                    <EnabledSwitch
                      checked={cfg.enabled}
                      aria-label={cfg.name}
                      disabled={deleting}
                      loading={rowAction.busyId === `toggle:${cfg.id}`}
                      onClick={() => void handleToggleEnabled(cfg)}
                    />
                    <IconActionButton action="edit" disabled={deleting} onClick={() => openEdit(cfg)} />
                    <Button variant="ghost" size="sm" disabled={deleting} onClick={() => openDuplicate(cfg)}>
                      {t('export.duplicate_config')}
                    </Button>
                    <Button
                      variant="secondary" size="sm"
                      disabled={!cfg.enabled || deleting}
                      loading={previewModal?.key === actionKey && previewModal.status === 'loading'}
                      onClick={() => void handlePreviewFormat(actionKey, `${cfg.name} · ${t(`export.formats.${cfg.format}`)}`, cfg.format, cfg.id)}
                    >{t('export.preview_config')}</Button>
                    <Button
                      variant="secondary" size="sm"
                      disabled={!cfg.enabled || deleting}
                      loading={rowAction.busyId === `download:${actionKey}`}
                      onClick={() => void handleDownloadFormat(cfg, cfg.format)}
                    >{t('export.download')}</Button>
                    <Button
                      variant="secondary" size="sm"
                      disabled={deleting}
                      loading={rowAction.busyId === `reset:${cfg.id}`}
                      onClick={() => void handleResetToken(cfg)}
                    >{t('export.reset_token')}</Button>
                    <IconActionButton
                      action="delete"
                      loading={deleting}
                      aria-label={t('export.delete_config_named', { name: cfg.name })}
                      onClick={() => void handleDelete(cfg)}
                    />
                  </div>
                </div>
                {!cfg.enabled && <div className={styles.disabledNotice}>{t('export.link_paused_hint')}</div>}
                <div className={styles.urlRow}>
                  <span className={styles.urlLabel}>{t('export.subscription_url')}</span>
                  <div className={styles.urlBox}>
                    <code className={styles.urlCode}>
                      {revealedUrlScopes.has(cfg.id) ? subUrl : maskSubscriptionTokenUrl(subUrl)}
                    </code>
                    <SubscriptionUrlActions
                      enabled={cfg.enabled}
                      importLink={buildClientImportLink(cfg.format, subUrl, cfg.name)}
                      copied={isCopied(cfg.id)}
                      onCopy={() => void copyUrl(subUrl, cfg.id)}
                      onShowQr={() => setSubscriptionQr({ title: t('export.qr_title', { name: cfg.name }), url: subUrl })}
                    />
                    <Button variant="ghost" size="sm" onClick={() => toggleUrlVisibility(cfg.id)}>
                      {t(revealedUrlScopes.has(cfg.id) ? 'export.hide_url' : 'export.reveal_url')}
                    </Button>
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}

      <FormModal
        open={modal.open}
        dirty={modal.dirty}
        onClose={modal.close}
        onSave={handleSave}
        saving={modal.saving}
        title={modal.editing ? t('export.edit_config') : t('export.new_config')}
      >
        {modal.error != null && <ErrorNotice error={modal.error} className={pageStyles.errorBanner} />}
        <Input
          label={t('export.name_optional')}
          value={modal.form.name}
          onChange={e => modal.setField('name', e.target.value)}
          placeholder={t('export.name_placeholder')}
        />
        <SelectField
          id="export-profile-format"
          label={t('export.format')}
          value={modal.form.format}
          onChange={e => handleFormatChange(e.target.value as ExportFormat)}
          options={EXPORT_FORMAT_OPTIONS}
          hint={
            <span className={styles.formatCapabilityHint}>
              {selectedFormatCapabilities.outputKind === 'node-subscription'
                ? t('export.format_node_subscription_capability_hint', { protocols: selectedFormatCapabilities.nodeProtocols.join(', ') })
                : t('export.format_full_config_capability_hint', {
                    protocols: selectedFormatCapabilities.nodeProtocols.join(', '),
                    dnsCapability: t('export.dns_capability_unified'),
                  })}
            </span>
          }
        />
        <SelectField
          id="export-profile-conversion-policy"
          label={t('export.conversion_policy')}
          value={modal.form.ruleSetConversionPolicy}
          onChange={e => modal.setField('ruleSetConversionPolicy', e.target.value as ExportForm['ruleSetConversionPolicy'])}
          options={[
            { value: 'inherit', label: t('export.conversion_policy_inherit') },
            { value: 'compatible', label: t('settings.rule_set_conversion_compatible') },
            { value: 'strict', label: t('settings.rule_set_conversion_strict') },
          ]}
          hint={
            <span className={styles.formatCapabilityHint}>
              {modal.form.ruleSetConversionPolicy === 'inherit' && globalRuleSetConversionPolicy
                ? t('export.conversion_policy_hint_inherit_effective', {
                    policy: t(`settings.rule_set_conversion_${globalRuleSetConversionPolicy}`),
                  })
                : t(`export.conversion_policy_hint_${modal.form.ruleSetConversionPolicy}`)}
            </span>
          }
        />
        <CheckboxField
          label={t('export.enable_config')}
          checked={modal.form.enabled}
          onChange={e => modal.setField('enabled', e.target.checked)}
        />
        <AdvancedDetails summary={t('export.advanced_scope')} className={styles.advancedSummary}>
          <MultiSelect
            label={t('export.scope_collections')}
            emptyText={t('export.scope_collections_all')}
            clearLabel={t('export.scope_reset_all')}
            noOptionsText={t('common.empty')}
            options={collections.map(item => ({ id: item.id, label: item.name }))}
            value={modal.form.includeCollectionIds}
            onChange={ids => modal.setField('includeCollectionIds', ids)}
          />
          <MultiSelect
            label={t('export.scope_groups')}
            emptyText={t('export.scope_groups_all')}
            clearLabel={t('export.scope_reset_all')}
            noOptionsText={t('common.empty')}
            options={groups.map(item => ({ id: item.id, label: item.name }))}
            value={modal.form.includeGroupIds}
            onChange={ids => modal.setField('includeGroupIds', ids)}
          />
          <MultiSelect
            label={t('export.scope_rules')}
            emptyText={t('export.scope_rules_all')}
            clearLabel={t('export.scope_reset_all')}
            noOptionsText={t('common.empty')}
            options={rules.map(item => ({ id: item.id, label: `${item.type}, ${item.payload}` }))}
            value={modal.form.includeRuleIds}
            onChange={ids => modal.setField('includeRuleIds', ids)}
          />
          <MultiSelect
            label={t('export.scope_remote_sets')}
            emptyText={t('export.scope_remote_sets_all')}
            clearLabel={t('export.scope_reset_all')}
            noOptionsText={t('common.empty')}
            hint={`${t('export.compatible_remote_sets_hint', {
              format: modal.form.format,
              formats: describeCompatibleRuleSetFormats(modal.form.format, t),
            })} ${t('export.auto_conversion_hint')}`}
            options={remoteSets.map(item => {
              const compatibilityMode = getRemoteRuleSetCompatibilityMode(modal.form.format, item)
              const compatible = compatibilityMode !== 'unsupported'
              const formatLabel = item.presetSource === 'quixotic'
                ? t('export.remote_set_dynamic_preset')
                : item.presetSource
                  ? t('export.remote_set_builtin_format', { format: item.format })
                  : item.format
              return {
                id: item.id,
                label: item.name,
                description: t(
                  compatibilityMode === 'converted'
                    ? 'export.remote_set_converted_desc'
                    : compatible
                      ? 'export.remote_set_compatible_desc'
                      : 'export.remote_set_incompatible_desc',
                  { label: formatLabel, format: modal.form.format },
                ),
                disabled: !compatible,
              }
            })}
            value={modal.form.includeRemoteSetIds}
            onChange={ids => modal.setField('includeRemoteSetIds', ids)}
          />
        </AdvancedDetails>
      </FormModal>

      <SubscriptionQrModal subscription={subscriptionQr} onClose={() => setSubscriptionQr(null)} />
      <Modal
        open={Boolean(previewModal)}
        onOpenChange={open => { if (!open) setPreviewModal(null) }}
        title={previewModal?.title ?? ''}
        size="lg"
      >
        {previewModal && (
          <PreviewModalContent
            preview={previewModal}
            onRefresh={() => void handlePreviewFormat(
              previewModal.key,
              previewModal.title,
              previewModal.format,
              previewModal.configId,
            )}
          />
        )}
      </Modal>
    </div>
  )
}

function SubscriptionUrlActions({
  enabled,
  importLink,
  copied,
  onCopy,
  onShowQr,
}: {
  enabled: boolean
  importLink: ClientImportLink | null
  copied: boolean
  onCopy: () => void
  onShowQr: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      {importLink && (enabled ? (
        <a
          className={styles.importLink}
          href={importLink.url}
          aria-label={t('export.import_to_app', { app: importLink.appName })}
        >
          {t('export.one_click_import')}
        </a>
      ) : (
        <span className={`${styles.importLink} ${styles.importLinkDisabled}`} aria-disabled="true">
          {t('export.one_click_import')}
        </span>
      ))}
      <IconActionButton
        action={copied ? 'copied' : 'copy'}
        aria-label={copied ? t('common.copied') : t('export.copy_url')}
        disabled={!enabled}
        onClick={onCopy}
      />
      <Button variant="ghost" size="sm" disabled={!enabled} onClick={onShowQr}>
        {t('export.scan_to_add')}
      </Button>
    </>
  )
}

function QuickExportMoreMenu({
  disabled,
  onPreview,
  onDownload,
}: {
  disabled: boolean
  onPreview: () => void
  onDownload: () => void
}) {
  const { t } = useTranslation()
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={styles.moreTrigger} disabled={disabled}>
        <span>{t('export.more_actions')}</span>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
          <path d="m6 8 4 4 4-4" />
        </svg>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.moreMenu} align="end" sideOffset={6}>
          <DropdownMenu.Item className={styles.moreMenuItem} onSelect={onPreview}>
            {t('export.preview_config')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={styles.moreMenuItem} onSelect={onDownload}>
            {t('export.download')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

type PreviewModalState =
  | { key: string; title: string; format: ExportFormat; configId?: string; status: 'loading' }
  | {
      key: string
      title: string
      format: ExportFormat
      configId?: string
      status: 'ready'
      content: string
      contentType: string
      warnings: CompatibilityWarning[]
      artifactValidation: ExportArtifactValidationResult
      readiness: ExportDownloadReadiness
      refreshing?: boolean
      refreshError?: string
    }
  | { key: string; title: string; format: ExportFormat; configId?: string; status: 'error'; error: string }

function PreviewModalContent({ preview, onRefresh }: { preview: PreviewModalState; onRefresh: () => void }) {
  const { t } = useTranslation()
  const { isCopied, copyFailed, copy } = useCopyWithFeedback()
  const [highlighted, setHighlighted] = useState<{ key: string; html: string | null } | null>(null)
  const highlightKey = preview.status === 'ready' ? `${preview.format}\u0000${preview.content}` : ''
  const lineCount = useMemo(
    () => (preview.status === 'ready' ? countContentLines(preview.content) : 0),
    [preview],
  )

  useEffect(() => {
    if (preview.status !== 'ready') return
    let active = true
    void highlightExportContent(preview.content, preview.format)
      .then(html => { if (active) setHighlighted({ key: highlightKey, html }) })
      .catch(() => { if (active) setHighlighted({ key: highlightKey, html: null }) })
    return () => { active = false }
  }, [highlightKey, preview])

  if (preview.status === 'loading') {
    return <div className={styles.previewModalEmpty}>{t('preview.generating')}</div>
  }
  if (preview.status === 'error') {
    return (
      <div className={`${styles.validation} ${styles.validationBlocked}`}>
        <span>{preview.error}</span>
        <Button variant="secondary" size="sm" onClick={onRefresh}>{t('common.retry')}</Button>
      </div>
    )
  }

  const summary = summarizeExportWarnings(preview.warnings)
  const canUsePreview = preview.readiness.ready && !preview.refreshing && !preview.refreshError
  const diagnosticWarnings = preview.warnings.filter(warning => !warning.transformation)
  const copied = isCopied()

  return (
    <>
      <div className={styles.previewModalHeader}>
        <div>
          <span>{preview.contentType} · {t('preview.line_count', { count: lineCount })}</span>
          <span className={preview.artifactValidation.valid ? styles.structureValid : styles.structureInvalid}>
            {preview.artifactValidation.valid
              ? t('preview.structure_valid', { kind: preview.artifactValidation.kind.toUpperCase() })
              : t('preview.structure_invalid', { count: preview.artifactValidation.issues.length })}
          </span>
        </div>
        <div className={styles.previewModalActions}>
          <Button variant="secondary" size="sm" loading={preview.refreshing} onClick={onRefresh}>
            {t('common.refresh')}
          </Button>
          <IconActionButton
            action={copied ? 'copied' : 'copy'}
            aria-label={copied ? t('common.copied') : t('common.copy')}
            disabled={!canUsePreview}
            onClick={() => canUsePreview && void copy(preview.content)}
          />
        </div>
      </div>
      {(preview.refreshError || !preview.readiness.ready) && (
        <div className={`${styles.validation} ${styles.validationBlocked}`}>
          <strong>{t(preview.refreshError ? 'preview.stale_title' : 'export.validation_blocked')}</strong>
          <span>
            {preview.refreshError
              ? t('preview.stale_after_refresh_error')
              : exportWarningSummaryText(summary, t, preview.readiness)}
          </span>
        </div>
      )}
      {preview.refreshError && <ErrorNotice error={new Error(preview.refreshError)} />}
      {copyFailed && <ErrorNotice error={new Error(t('common.clipboard_copy_failed'))} />}
      <TransformationReport warnings={preview.warnings} />
      {diagnosticWarnings.length > 0 && (
        <div className={styles.validationWarnings}>
          {diagnosticWarnings.map((warning, index) => (
            <CompatibilityWarningNotice key={`${warning.level}-${index}`} warning={warning} className={styles.validationWarning} />
          ))}
        </div>
      )}
      <div className={styles.previewModalCode}>
        {highlighted?.key === highlightKey && highlighted.html
          ? <div className={styles.previewModalSyntax} dangerouslySetInnerHTML={{ __html: highlighted.html }} />
          : <pre>{preview.content}</pre>}
      </div>
    </>
  )
}

function countContentLines(content: string): number {
  if (content.length === 0) return 0
  let lines = 1
  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) === 10) lines += 1
  }
  return lines
}
