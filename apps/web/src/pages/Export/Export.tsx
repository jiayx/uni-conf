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
import { Disclosure } from '@/components/ui/Disclosure/Disclosure'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { CodeSkeleton, ListSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { AdvancedDetails, CheckboxField, SelectField } from '@/components/ui/FormFields/FormFields'
import { PlusIcon, SvgIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { CompatibilityWarningNotice } from '@/components/export/CompatibilityWarningNotice/CompatibilityWarningNotice'
import { api } from '@/lib/api'
import { toast } from '@/store/toast.store'
import { saveExportDownload } from '@/core/export/download-file'
import { maskSubscriptionTokenUrl } from '@/core/sources/source-url-privacy'
import { EXPORT_FORMAT_NAMES, EXPORT_FORMAT_OPTIONS } from '@/core/export/formats'
import { exportWarningSummaryText, summarizeExportWarnings } from '@/core/export/warning-summary'
import { highlightExportContent } from '@/core/export/config-syntax'
import { buildPublicSubscriptionUrl, buildSubscriptionDisplayName } from '@/core/export/quick-subscriptions'
import { buildClientImportLink, type ClientImportLink } from '@/core/export/client-import-schemes'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useSetToggle } from '@/core/hooks/useSetToggle'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { getExportClientCapabilities, getExportSubscriptionFilename, isWorkspaceEntityId } from '@uni-conf/shared'
import type {
  CompatibilityWarning,
  ExportConfig,
  ExportDownloadReadiness,
  ExportFormat,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Export.module.css'

const BASE_URL = window.location.origin
const DEFAULT_EXPORT_CONFIG_ID = 'default-mihomo'

interface ExportForm {
  name: string
  format: ExportFormat
  enabled: boolean
}

const createEmptyForm = (): ExportForm => ({
  name: '',
  format: 'mihomo',
  enabled: true,
})

const configToForm = (config: ExportConfig, name = config.name): ExportForm => ({
  name,
  format: config.format,
  enabled: config.enabled,
})

const isDefaultExportConfig = (config: ExportConfig): boolean =>
  isWorkspaceEntityId(config.id, DEFAULT_EXPORT_CONFIG_ID)

export function Export() {
  const { t } = useTranslation()
  const confirmAction = useConfirmDialog()
  const [configs, setConfigs] = useState<ExportConfig[]>([])
  const configsRef = useRef<ExportConfig[]>([])
  const [quickFormat, setQuickFormat] = useState<ExportFormat>('mihomo')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null)
  const [subscriptionQr, setSubscriptionQr] = useState<{ title: string; url: string } | null>(null)
  const [revealedUrlScopes, toggleUrlVisibility, setRevealedUrlScopes] = useSetToggle<string>()
  const modal = useFormModal<ExportForm, ExportConfig>(createEmptyForm)
  const { openEdit: openModalEdit } = modal
  const rowAction = useRowAction()
  const { isCopied, copy } = useCopyWithFeedback()
  const previewRequestRef = useRef(0)

  const selectedFormatCapabilities = getExportClientCapabilities(modal.form.format)

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) {
      setLoading(true)
      setLoadError(null)
    }
    try {
      const nextConfigs = await api.export.listConfigs()
      configsRef.current = nextConfigs
      setConfigs(nextConfigs)
      setLoadError(null)
      setRevealedUrlScopes(new Set())
    } catch (error) {
      if (configsRef.current.length > 0) toast.error(error)
      else setLoadError(error)
    } finally {
      if (showLoading) setLoading(false)
    }
  }, [setRevealedUrlScopes])

  useEffect(() => { queueMicrotask(() => { void load() }) }, [load])

  const openEdit = useCallback((config: ExportConfig) => {
    openModalEdit(config, configToForm(config))
  }, [openModalEdit])

  const openDuplicate = (config: ExportConfig) => {
    modal.openCreate(configToForm(config, t('export.copy_name', { name: config.name })))
  }

  const editableConfigs = useMemo(() => configs.filter(config => !isDefaultExportConfig(config)), [configs])
  useRequestedEdit(editableConfigs, openEdit, undefined, loading)

  const hideRevealedUrl = (id: string) => {
    setRevealedUrlScopes(current => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }

  const handleSave = async () => {
    modal.setSaving(true)
    modal.setError(null)
    try {
      if (modal.editing) {
        const saved = await api.export.updateConfig(modal.editing.id, modal.form)
        setConfigs(current => current.map(c => (c.id === saved.id ? saved : c)))
      } else {
        const saved = await api.export.createConfig(modal.form)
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
    await rowAction.run(busyKey, async () => {
      const notice = await task()
      if (notice) toast.success(notice)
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

  const handleDownloadFormat = (format: ExportFormat, configId?: string, busyKey?: string) =>
    rowAction.run(busyKey ?? `download:${configId ?? 'default'}:${format}`, async () => {
      saveExportDownload(await api.export.downloadFormat(format, configId))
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
    await copy(url, id)
  }

  const defaultConfig = configs.find(isDefaultExportConfig)
  const advancedConfigs = configs.filter(config => !isDefaultExportConfig(config))

  return (
    <div className={pageStyles.pageLg}>
      <PageHeader
        title={t('export.title')}
        actions={<Button onClick={() => modal.openCreate()} icon={<PlusIcon />}>{t('export.new_config')}</Button>}
      />
      {loading && configs.length === 0 ? (
        <ListSkeleton count={3} />
      ) : loadError != null && configs.length === 0 ? (
        <LoadErrorState error={loadError} onRetry={() => void load()} />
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
                  </div>
                </div>
                <div className={styles.configActions}>
                  <EnabledSwitch
                    checked={defaultConfig.enabled}
                    aria-label={defaultConfig.name}
                    loading={rowAction.isBusy(`toggle:${defaultConfig.id}`)}
                    onClick={() => void handleToggleEnabled(defaultConfig)}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={rowAction.isBusy(`reset:${defaultConfig.id}`)}
                    onClick={() => void handleResetToken(defaultConfig)}
                  >{t('export.reset_token')}</Button>
                </div>
              </div>
              {!defaultConfig.enabled && <div className={styles.disabledNotice}>{t('export.link_paused_hint')}</div>}
              <div className={styles.quickActionBar}>
                <select
                  aria-label={t('export.format')}
                  className={styles.quickFormatSelect}
                  value={quickFormat}
                  onChange={e => setQuickFormat(e.target.value as ExportFormat)}
                >
                  {EXPORT_FORMAT_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>{t(`export.formats.${option.value}`)}</option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!defaultConfig.enabled}
                  loading={previewModal?.key === `${defaultConfig.id}:${quickFormat}` && previewModal.status === 'loading'}
                  onClick={() => void handlePreviewFormat(
                    `${defaultConfig.id}:${quickFormat}`,
                    t(`export.formats.${quickFormat}`),
                    quickFormat,
                  )}
                >
                  {t('export.preview_config')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!defaultConfig.enabled}
                  loading={rowAction.isBusy(`download:${defaultConfig.id}:${quickFormat}`)}
                  onClick={() => void handleDownloadFormat(quickFormat, defaultConfig.id, `download:${defaultConfig.id}:${quickFormat}`)}
                >
                  {t('export.download')}
                </Button>
              </div>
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
                              disabled={!defaultConfig.enabled || rowAction.isBusy(`download:${actionKey}`)}
                              onPreview={() => void handlePreviewFormat(actionKey, formatName, item.value)}
                              onDownload={() => void handleDownloadFormat(item.value, defaultConfig.id, `download:${actionKey}`)}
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
            const deleting = rowAction.isBusy(`delete:${cfg.id}`)
            const actionKey = `${cfg.id}:${cfg.format}`
            return (
              <Card key={cfg.id} className={styles.configCard}>
                <div className={styles.configHeader}>
                  <div>
                    <div className={styles.configName}>{cfg.name}</div>
                    <div className={styles.badges}>
                      <Badge variant="purple">{cfg.format.toUpperCase()}</Badge>
                    </div>
                  </div>
                  <div className={styles.configActions}>
                    <EnabledSwitch
                      checked={cfg.enabled}
                      aria-label={cfg.name}
                      disabled={deleting}
                      loading={rowAction.isBusy(`toggle:${cfg.id}`)}
                      onClick={() => void handleToggleEnabled(cfg)}
                    />
                    <Button
                      variant="secondary" size="sm"
                      disabled={!cfg.enabled || deleting}
                      loading={previewModal?.key === actionKey && previewModal.status === 'loading'}
                      onClick={() => void handlePreviewFormat(actionKey, `${cfg.name} · ${t(`export.formats.${cfg.format}`)}`, cfg.format, cfg.id)}
                    >{t('export.preview_config')}</Button>
                    <Button
                      variant="secondary" size="sm"
                      disabled={!cfg.enabled || deleting}
                      loading={rowAction.isBusy(`download:${actionKey}`)}
                      onClick={() => void handleDownloadFormat(cfg.format, cfg.id, `download:${actionKey}`)}
                    >{t('export.download')}</Button>
                    <ProfileMoreMenu
                      name={cfg.name}
                      disabled={deleting || rowAction.isBusy(`reset:${cfg.id}`)}
                      onEdit={() => openEdit(cfg)}
                      onDuplicate={() => openDuplicate(cfg)}
                      onResetToken={() => void handleResetToken(cfg)}
                      onDelete={() => void handleDelete(cfg)}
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
        {modal.error != null && <ErrorNotice error={modal.error} />}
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
          onChange={e => modal.setField('format', e.target.value as ExportFormat)}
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
        <CheckboxField
          label={t('export.enable_config')}
          checked={modal.form.enabled}
          onChange={e => modal.setField('enabled', e.target.checked)}
        />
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
            downloading={rowAction.isBusy(`preview-download:${previewModal.key}`)}
            onRefresh={() => void handlePreviewFormat(
              previewModal.key,
              previewModal.title,
              previewModal.format,
              previewModal.configId,
            )}
            onDownload={() => void handleDownloadFormat(
              previewModal.format,
              previewModal.configId,
              `preview-download:${previewModal.key}`,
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
        <SvgIcon name="chevronDown" size={14} />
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

function ProfileMoreMenu({
  name,
  disabled,
  onEdit,
  onDuplicate,
  onResetToken,
  onDelete,
}: {
  name: string
  disabled: boolean
  onEdit: () => void
  onDuplicate: () => void
  onResetToken: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={styles.moreIconTrigger}
        disabled={disabled}
        aria-label={`${t('export.more_actions')}: ${name}`}
      >
        <SvgIcon name="moreHorizontal" size={16} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.moreMenu} align="end" sideOffset={6}>
          <DropdownMenu.Item className={styles.moreMenuItem} onSelect={onEdit}>
            {t('common.edit')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={styles.moreMenuItem} onSelect={onDuplicate}>
            {t('export.duplicate_config')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={styles.moreMenuItem} onSelect={onResetToken}>
            {t('export.reset_token')}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className={styles.moreMenuSeparator} />
          <DropdownMenu.Item className={`${styles.moreMenuItem} ${styles.moreMenuDanger}`} onSelect={onDelete}>
            {t('common.delete')}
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
      readiness: ExportDownloadReadiness
      refreshing?: boolean
      refreshError?: string
    }
  | { key: string; title: string; format: ExportFormat; configId?: string; status: 'error'; error: string }

function PreviewModalContent({
  preview,
  downloading,
  onRefresh,
  onDownload,
}: {
  preview: PreviewModalState
  downloading: boolean
  onRefresh: () => void
  onDownload: () => void
}) {
  const { t } = useTranslation()
  const { isCopied, copy } = useCopyWithFeedback()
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
    return (
      <div className={styles.previewModalCode}>
        <CodeSkeleton lines={12} />
      </div>
    )
  }
  if (preview.status === 'error') {
    return (
      <div className={`${styles.validation} ${styles.validationBlocked}`} role="alert">
        <span>{preview.error}</span>
        <Button variant="secondary" size="sm" onClick={onRefresh}>{t('common.retry')}</Button>
      </div>
    )
  }

  const summary = summarizeExportWarnings(preview.warnings)
  const canUsePreview = preview.readiness.ready && !preview.refreshing && !preview.refreshError
  const copied = isCopied()

  return (
    <>
      <div className={styles.previewModalHeader}>
        <div>
          <span>{preview.contentType} · {t('preview.line_count', { count: lineCount })}</span>
        </div>
        <div className={styles.previewModalActions}>
          <Button variant="secondary" size="sm" loading={preview.refreshing} onClick={onRefresh}>
            {t('common.refresh')}
          </Button>
          <Button variant="secondary" size="sm" loading={downloading} disabled={!canUsePreview} onClick={onDownload}>
            {t('export.download')}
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
        <div className={`${styles.validation} ${styles.validationBlocked}`} role="alert">
          <div className={styles.validationHeader}>
            <strong>{t(preview.refreshError ? 'preview.stale_title' : 'export.validation_blocked')}</strong>
            {preview.refreshError && (
              <Button variant="secondary" size="sm" loading={preview.refreshing} onClick={onRefresh}>
                {t('common.retry')}
              </Button>
            )}
          </div>
          <span>
            {preview.refreshError
              ? `${t('preview.stale_after_refresh_error')} · ${preview.refreshError}`
              : exportWarningSummaryText(summary, t, preview.readiness)}
          </span>
        </div>
      )}
      {preview.warnings.length > 0 && (
        <Disclosure
          defaultOpen={!preview.readiness.ready || preview.warnings.length <= 3}
          className={styles.warningDetails}
          summary={(
            <span className={styles.warningSummary}>
              <strong>{t('preview.warnings_title', { count: preview.warnings.length })}</strong>
              <span>{exportWarningSummaryText(summary, t, preview.readiness)}</span>
            </span>
          )}
        >
          <div className={styles.validationWarnings}>
            {preview.warnings.map((warning, index) => (
              <CompatibilityWarningNotice key={`${warning.code ?? warning.level}-${index}`} warning={warning} className={styles.validationWarning} />
            ))}
          </div>
        </Disclosure>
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
