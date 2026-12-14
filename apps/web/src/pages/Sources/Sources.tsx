import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { FormModal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { Badge } from '@/components/ui/Badge/Badge'
import { Card } from '@/components/ui/Card/Card'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { CardGridSkeleton } from '@/components/ui/Skeleton/Skeleton'
import {
  AdvancedDetails,
  CheckboxField,
  SelectField,
  TextareaField,
} from '@/components/ui/FormFields/FormFields'
import { PlusIcon, SvgIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { summarizeDashboardSourceCreateResults } from '@/core/sources/dashboard-source-create'
import { buildCreateSourcePayload, resolveCreateSourceUserAgent, resolveUpdateSourceUserAgent } from '@/core/sources/source-form'
import { buildImportSourcePayload, isImportContentValid, isImportContentWithinSizeLimit, isImportFileWithinSizeLimit } from '@/core/sources/source-import'
import { shouldRefreshSourceAfterUpdate } from '@/core/sources/source-refresh'
import { maskSubscriptionUrl } from '@/core/sources/source-url-privacy'
import { parseSubscriptionUrls } from '@/core/sources/subscription-urls'
import { useSourcesStore } from '@/store/sources.store'
import { toast } from '@/store/toast.store'
import { api, ApiError } from '@/lib/api'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useSetToggle } from '@/core/hooks/useSetToggle'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { formValuesEqual, useUnsavedChangesGuard } from '@/core/forms/use-unsaved-changes'
import { getSubscriptionUrlName, MAX_SOURCE_CONTENT_BYTES, SOURCE_FORMATS } from '@uni-conf/shared'
import type { ProxySource, SourceFormat, SourceImportPreview } from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Sources.module.css'

const FORMAT_OPTIONS: SourceFormat[] = [...SOURCE_FORMATS]

interface SourceForm {
  name: string
  url: string
  format: SourceFormat
  updateInterval: number
  userAgent: string
  customUserAgent: string
  notes: string
  refreshAfterCreate: boolean
}

interface ImportForm {
  name: string
  content: string
  format: SourceFormat
  nodeImportMode: 'all' | 'new-only'
}

const createEmptySourceForm = (): SourceForm => ({
  name: '',
  url: '',
  format: 'auto',
  updateInterval: 0,
  userAgent: '',
  customUserAgent: '',
  notes: '',
  refreshAfterCreate: true,
})

const EMPTY_IMPORT_FORM: ImportForm = {
  name: '',
  content: '',
  format: 'auto',
  nodeImportMode: 'all',
}

const USER_AGENT_OPTIONS = [
  { value: '', labelKey: 'sources.user_agent_default' },
  { value: 'clash.meta/v1.19.23', labelKey: 'sources.user_agent_clash_meta' },
  { value: 'Quantumult%20X/1.4.1', label: 'Quantumult X' },
  { value: 'Surge/5.9.0', label: 'Surge' },
  { value: 'Shadowrocket/1850', label: 'Shadowrocket' },
  { value: 'Loon/308', label: 'Loon' },
  { value: 'Stash/2.4.3', label: 'Stash' },
  { value: 'clash-verge/v1.3.8', label: 'Clash Verge' },
  { value: 'ClashX/1.95.1', label: 'ClashX' },
  { value: 'ClashForWindows/0.20.39', label: 'Clash for Windows' },
  { value: 'ClashForAndroid/2.5.12', label: 'Clash for Android' },
  { value: 'v2rayNG/1.8.5', label: 'v2rayNG' },
  { value: 'custom', labelKey: 'sources.user_agent_custom' },
]

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${Math.round((bytes / Math.pow(k, i)) * 100) / 100} ${sizes[i]}`
}

export function Sources() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const confirmAction = useConfirmDialog()
  const {
    sources, loading, error: loadError, refreshErrors,
    fetchSources, addSource, importSource, updateSource, deleteSource, refreshSource,
  } = useSourcesStore()

  const sourceModal = useFormModal<SourceForm, ProxySource>(createEmptySourceForm)
  const { openEdit: openSourceModalEdit } = sourceModal
  const rowAction = useRowAction()
  const [revealedSourceIds, toggleSourceUrl, setRevealedSourceIds] = useSetToggle<string>()
  const [refreshingAll, setRefreshingAll] = useState(false)

  const [showImportModal, setShowImportModal] = useState(false)
  const [importForm, setImportForm] = useState<ImportForm>(EMPTY_IMPORT_FORM)
  const [initialImportForm, setInitialImportForm] = useState<ImportForm>(EMPTY_IMPORT_FORM)
  const [importError, setImportError] = useState<unknown | null>(null)
  const [importPreview, setImportPreview] = useState<SourceImportPreview | null>(null)
  const [importing, setImporting] = useState(false)
  const importFileInputRef = useRef<HTMLInputElement>(null)

  const importFormDirty = showImportModal && !formValuesEqual(importForm, initialImportForm)
  useUnsavedChangesGuard(importFormDirty)

  const canAddSources = parseSubscriptionUrls(sourceModal.form.url).length > 0
  const refreshAttentionMode = searchParams.get('attention') === 'refresh'
  const refreshFailureSources = sources.filter(source => Boolean(refreshErrors[source.id] || source.lastRefreshError))
  const visibleSources = refreshAttentionMode ? refreshFailureSources : sources
  const enabledUrlSources = useMemo(
    () => sources.filter(source => source.type === 'url' && source.enabled),
    [sources],
  )
  const editableUrlSources = useMemo(
    () => sources.filter(source => source.type === 'url'),
    [sources],
  )

  const clearRefreshAttentionFilter = () => {
    const nextParams = new URLSearchParams(searchParams)
    nextParams.delete('attention')
    setSearchParams(nextParams, { replace: true })
  }

  useEffect(() => {
    void fetchSources()
  }, [fetchSources])

  useEffect(() => {
    if (loadError != null && sources.length > 0) toast.error(loadError)
  }, [loadError, sources.length])

  const handleEdit = useCallback((source: ProxySource) => {
    const isPreset = USER_AGENT_OPTIONS.some(opt => opt.value === source.userAgent)
    openSourceModalEdit(source, {
      name: source.name,
      url: source.url || '',
      format: source.format,
      updateInterval: source.updateInterval || 0,
      userAgent: isPreset ? (source.userAgent || '') : (source.userAgent ? 'custom' : ''),
      customUserAgent: isPreset ? '' : (source.userAgent || ''),
      notes: source.notes || '',
      refreshAfterCreate: false,
    })
  }, [openSourceModalEdit])

  useRequestedEdit(editableUrlSources, handleEdit, undefined, loading)

  const handleRefresh = (id: string) => rowAction.run(`refresh:${id}`, async () => {
    const result = await refreshSource(id)
    toast.success(t('sources.refresh_success', {
      count: result.nodeCount,
      added: result.addedCount,
      updated: result.updatedCount ?? 0,
      removed: result.removedCount,
    }))
  })

  const handleRefreshAll = async () => {
    if (enabledUrlSources.length === 0 || refreshingAll) return
    setRefreshingAll(true)
    try {
      const results = await Promise.allSettled(enabledUrlSources.map(source => refreshSource(source.id)))
      const succeeded = results.filter(r => r.status === 'fulfilled').length
      const failed = results.length - succeeded
      if (failed === 0) {
        toast.success(t('sources.refresh_all_success', { count: succeeded }))
      } else if (succeeded === 0) {
        toast.error(t('sources.refresh_all_failed', { count: failed }))
      } else {
        toast.warning(t('sources.refresh_all_partial', { succeeded, failed }))
      }
    } finally {
      setRefreshingAll(false)
    }
  }

  const handleSaveSource = async () => {
    const { form, editing } = sourceModal
    if (editing) {
      if (!form.url.trim()) { sourceModal.setError(t('sources.url_required')); return }
      sourceModal.setError(null)
      sourceModal.setSaving(true)
      const update = {
        name: form.name,
        url: form.url,
        format: form.format,
        updateInterval: form.updateInterval,
        userAgent: resolveUpdateSourceUserAgent(form.userAgent, form.customUserAgent),
        notes: form.notes,
      }
      try {
        const shouldRefresh = shouldRefreshSourceAfterUpdate(editing, update)
        await updateSource(editing.id, update)
        if (shouldRefresh) {
          try {
            await refreshSource(editing.id)
          } catch (refreshError) {
            sourceModal.setError(withContextMessage(
              refreshError,
              `${t('sources.refresh_failed')}: ${(refreshError as Error).message}`,
            ))
            return
          }
        }
        sourceModal.setOpen(false)
        sourceModal.setEditing(null)
        sourceModal.setForm(createEmptySourceForm())
      } catch (error) {
        sourceModal.setError(error)
      } finally {
        sourceModal.setSaving(false)
      }
      return
    }

    const urls = parseSubscriptionUrls(form.url)
    if (urls.length === 0) { sourceModal.setError(t('sources.url_required')); return }
    sourceModal.setError(null)
    sourceModal.setSaving(true)
    const finalUserAgent = resolveCreateSourceUserAgent(form.userAgent, form.customUserAgent)
    try {
      const results = await Promise.allSettled(
        urls.map(url => addSource(buildCreateSourcePayload({
          name: urls.length === 1 ? form.name.trim() || undefined : undefined,
          url,
          format: form.format,
          updateInterval: form.updateInterval,
          userAgent: finalUserAgent,
          notes: form.notes,
          refreshAfterCreate: form.refreshAfterCreate,
        }))),
      )
      const summary = summarizeDashboardSourceCreateResults(urls, results)
      if (summary.nextInput || summary.error) {
        sourceModal.setField('url', summary.nextInput)
        if (summary.error?.kind === 'save-failed') {
          const firstFailure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
          sourceModal.setError(withContextMessage(
            firstFailure?.reason,
            t('sources.save_failed_count', { count: summary.error.count ?? 0, message: summary.error.message }),
          ))
        } else if (summary.error?.kind === 'refresh-failed') {
          sourceModal.setError(new Error(`${t('sources.refresh_failed')}: ${summary.error.message}`))
        }
        return
      }
      sourceModal.setOpen(false)
      sourceModal.setForm(createEmptySourceForm())
    } finally {
      sourceModal.setSaving(false)
    }
  }

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return
    const rejectTooLarge = () => {
      setImportError(t('sources.import_content_too_large', { size: MAX_SOURCE_CONTENT_BYTES / 1024 / 1024 }))
      setImportPreview(null)
      if (importFileInputRef.current) importFileInputRef.current.value = ''
    }
    if (!isImportFileWithinSizeLimit(file.size)) { rejectTooLarge(); return }
    const text = await file.text()
    if (!isImportContentWithinSizeLimit(text)) { rejectTooLarge(); return }
    setImportError(null)
    setImportPreview(null)
    setImportForm(f => ({ ...f, content: text, name: f.name || file.name.replace(/\.[^.]+$/, '') }))
    if (importFileInputRef.current) importFileInputRef.current.value = ''
  }

  const handleImportPreview = async () => {
    if (!isImportContentValid(importForm.content)) { setImportError(t('sources.import_content_required')); return }
    if (!isImportContentWithinSizeLimit(importForm.content)) {
      setImportError(t('sources.import_content_too_large', { size: MAX_SOURCE_CONTENT_BYTES / 1024 / 1024 }))
      return
    }
    setImportError(null)
    setImporting(true)
    try {
      setImportPreview(await api.sources.previewImport(buildImportSourcePayload({
        ...importForm,
        name: importForm.name.trim() || t('sources.import_default_name'),
      })))
    } catch (e) {
      setImportError(e)
    } finally {
      setImporting(false)
    }
  }

  const closeImportModal = () => {
    setShowImportModal(false)
    setImportError(null)
    setImportPreview(null)
    setImportForm(EMPTY_IMPORT_FORM)
    setInitialImportForm(EMPTY_IMPORT_FORM)
  }

  const confirmImport = async () => {
    setImportError(null)
    setImporting(true)
    try {
      const result = await importSource(buildImportSourcePayload({
        ...importForm,
        name: importForm.name.trim() || t('sources.import_default_name'),
      }))
      if (result.refreshError) {
        toast.warning(`${t('sources.refresh_failed')}: ${result.refreshError}`)
      } else {
        toast.success(t('sources.import_success'))
      }
      closeImportModal()
    } catch (e) {
      setImportError(e)
    } finally {
      setImporting(false)
    }
  }

  const handleDeleteSource = async (source: ProxySource) => {
    if (!(await confirmAction({
      description: t('sources.delete_confirm'),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await rowAction.run(`delete:${source.id}`, async () => {
      await deleteSource(source.id)
      setRevealedSourceIds(current => {
        if (!current.has(source.id)) return current
        const next = new Set(current)
        next.delete(source.id)
        return next
      })
    })
  }

  const openImportModal = () => {
    setImportForm(EMPTY_IMPORT_FORM)
    setInitialImportForm(EMPTY_IMPORT_FORM)
    setImportError(null)
    setImportPreview(null)
    setShowImportModal(true)
  }

  return (
    <div className={pageStyles.pageLg}>
      <PageHeader
        title={t('sources.title')}
        actions={
          <>
            {enabledUrlSources.length > 0 && (
              <Button variant="secondary" loading={refreshingAll} onClick={() => void handleRefreshAll()} icon={<SvgIcon name="refresh" size={16} />}>
                {t('sources.refresh_all')}
              </Button>
            )}
            <Button variant="secondary" onClick={openImportModal} icon={<SvgIcon name="export" size={16} />}>
              {t('sources.import_config')}
            </Button>
            <Button onClick={() => sourceModal.openCreate()} icon={<PlusIcon />}>
              {t('sources.add_url')}
            </Button>
          </>
        }
      />
      {refreshAttentionMode && sources.length > 0 && (
        <div className={styles.attentionFilter} role="status">
          <div>
            <strong>{t('sources.refresh_attention_title')}</strong>
            <span>{t('sources.refresh_attention_summary', { count: refreshFailureSources.length })}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={clearRefreshAttentionFilter}>{t('sources.refresh_attention_clear')}</Button>
        </div>
      )}

      {loading && sources.length === 0 ? (
        <CardGridSkeleton count={3} />
      ) : loadError != null && sources.length === 0 ? (
        <LoadErrorState error={loadError} onRetry={() => void fetchSources()} />
      ) : sources.length === 0 ? (
        <EmptyState
          icon={<SvgIcon name="sources" size={48} strokeWidth={1.5} />}
          title={t('sources.empty_title')}
          description={t('sources.empty_description')}
          action={{ label: t('sources.add_url'), onClick: () => sourceModal.openCreate() }}
        />
      ) : visibleSources.length === 0 ? (
        <EmptyState
          title={t('sources.refresh_attention_empty_title')}
          description={t('sources.refresh_attention_empty_description')}
          action={{ label: t('sources.refresh_attention_clear'), onClick: clearRefreshAttentionFilter }}
        />
      ) : (
        <div className={styles.grid}>
          {visibleSources.map(source => {
            const toggling = rowAction.isBusy(`toggle:${source.id}`)
            const deleting = rowAction.isBusy(`delete:${source.id}`)
            const refreshing = rowAction.isBusy(`refresh:${source.id}`) || (refreshingAll && source.type === 'url' && source.enabled)
            const mutating = toggling || deleting
            const revealed = revealedSourceIds.has(source.id)
            return (
              <Card key={source.id} className={styles.sourceCard}>
                <div className={styles.cardHeader}>
                  <div className={styles.titleRow}><div className={styles.cardTitle}>{source.name}</div></div>
                  <div className={styles.cardActions}>
                    <EnabledSwitch
                      checked={source.enabled}
                      aria-label={source.name}
                      loading={toggling}
                      disabled={mutating || refreshing}
                      onClick={() => void rowAction.run(`toggle:${source.id}`, () => updateSource(source.id, { enabled: !source.enabled }))}
                    />
                    {source.type === 'url' && (
                      <>
                        <IconActionButton action="edit" disabled={mutating || refreshing} aria-label={t('sources.edit_source', { name: source.name })} onClick={() => handleEdit(source)} title={t('common.edit')} />
                        <IconActionButton action="refresh" loading={refreshing} disabled={mutating} aria-label={t('sources.refresh_source', { name: source.name })} onClick={() => void handleRefresh(source.id)} title={t('sources.refresh_now')} />
                      </>
                    )}
                    <IconActionButton action="delete" loading={deleting} disabled={mutating || refreshing} aria-label={t('sources.delete_source', { name: source.name })} onClick={() => void handleDeleteSource(source)} />
                  </div>
                </div>
                <div className={styles.cardMeta}>
                  <Badge variant="info">{source.format.toUpperCase()}</Badge>
                  {source.type !== 'url' && <Badge variant="default">{t('sources.imported_source')}</Badge>}
                </div>
                {source.type === 'url' && (
                  <div className={styles.urlRow}>
                    <div className={styles.cardUrl}>{revealed ? (source.url ?? '') : maskSubscriptionUrl(source.url ?? '')}</div>
                    <Button variant="ghost" size="sm" onClick={() => toggleSourceUrl(source.id)} aria-label={t(revealed ? 'sources.hide_url' : 'sources.reveal_url')}>
                      {t(revealed ? 'sources.hide_url' : 'sources.reveal_url')}
                    </Button>
                  </div>
                )}
                <div className={styles.cardStats}>
                  <span>{t('sources.node_count')}: <strong>{source.nodeCount}</strong></span>
                  {source.lastUpdated && <span>{t('sources.last_updated')}: {new Date(source.lastUpdated).toLocaleString()}</span>}
                </div>
                {(source.totalBytes !== undefined || source.expireTime !== undefined) && (
                  <div className={styles.subscriptionInfo}>
                    {source.totalBytes !== undefined && (
                      <span>{t('sources.traffic')}: <strong>{formatBytes((source.downloadBytes || 0) + (source.uploadBytes || 0))} / {formatBytes(source.totalBytes)}</strong></span>
                    )}
                    {source.expireTime !== undefined && (
                      <span>{t('sources.expire')}: <strong>{new Date(source.expireTime * 1000).toLocaleDateString()}</strong></span>
                    )}
                  </div>
                )}
                {source.type === 'url' && (refreshErrors[source.id] || source.lastRefreshError) && (
                  <div className={styles.refreshError}>
                    {t('sources.refresh_failed')}: {refreshErrors[source.id] || source.lastRefreshError}
                  </div>
                )}
              </Card>
            )
          })}
        </div>
      )}

      <FormModal
        open={sourceModal.open}
        dirty={sourceModal.dirty}
        onClose={sourceModal.close}
        onSave={handleSaveSource}
        saving={sourceModal.saving}
        saveDisabled={!sourceModal.editing && !canAddSources}
        saveLabel={sourceModal.editing ? t('common.save') : t('sources.save_and_generate')}
        title={sourceModal.editing ? `${t('common.edit')} - ${sourceModal.editing.name}` : t('sources.add_url')}
      >
        {sourceModal.error != null && <ErrorNotice error={sourceModal.error} />}
        {sourceModal.editing ? (
          <>
            <Input label={t('sources.name_optional')} value={sourceModal.form.name} onChange={e => sourceModal.setField('name', e.target.value)} placeholder={t('sources.name_auto_placeholder')} />
            <Input label={t('sources.url')} value={sourceModal.form.url} onChange={e => sourceModal.setField('url', e.target.value)} placeholder={t('sources.url_single_placeholder')} />
            <SourceSharedFields idPrefix="edit-source" form={sourceModal.form} setField={sourceModal.setField} showUaRecommendation />
          </>
        ) : (
          <>
            <TextareaField
              label={t('sources.url')}
              value={sourceModal.form.url}
              onChange={e => {
                const nextUrl = e.target.value
                sourceModal.setForm(current => {
                  const prevUrls = parseSubscriptionUrls(current.url)
                  const nextUrls = parseSubscriptionUrls(nextUrl)
                  const prevAuto = prevUrls.length === 1 ? getSubscriptionUrlName(prevUrls[0]) : undefined
                  const nextAuto = nextUrls.length === 1 ? getSubscriptionUrlName(nextUrls[0]) : undefined
                  const shouldUpdateName = !current.name.trim() || (prevAuto !== undefined && current.name === prevAuto)
                  return { ...current, url: nextUrl, name: shouldUpdateName ? (nextAuto ?? '') : current.name }
                })
              }}
              placeholder={t('sources.url_placeholder')}
              required
            />
            <AdvancedDetails summary={t('sources.advanced_options')}>
              <CheckboxField
                label={t('sources.refresh_now')}
                checked={sourceModal.form.refreshAfterCreate}
                onChange={e => sourceModal.setField('refreshAfterCreate', e.target.checked)}
              />
              <Input label={t('sources.name_optional')} value={sourceModal.form.name} onChange={e => sourceModal.setField('name', e.target.value)} placeholder={t('sources.name_auto_placeholder')} />
              <SourceSharedFields idPrefix="add-source" form={sourceModal.form} setField={sourceModal.setField} />
            </AdvancedDetails>
          </>
        )}
      </FormModal>

      <FormModal
        open={showImportModal}
        dirty={importFormDirty}
        onClose={closeImportModal}
        onSave={() => (importPreview ? confirmImport() : handleImportPreview())}
        saving={importing}
        closeDisabled={importing}
        saveDisabled={Boolean(importPreview && importPreview.nodeCount === 0)}
        saveLabel={t(importPreview ? 'sources.import_confirm' : 'sources.import_preview')}
        title={t('sources.import_config')}
      >
        {importError != null && importError !== '' && <ErrorNotice error={importError} />}
        {importPreview && (
          <div className={styles.importPreviewCard}>
            <div className={styles.importPreviewTitle}>{t('sources.import_preview_title')}</div>
            <div className={styles.importPreviewText}>
              {t('sources.import_preview_nodes_summary', {
                format: importPreview.detectedFormat,
                nodes: importPreview.nodeCount,
                excluded: importPreview.excludedCount,
              })}
            </div>
            {importPreview.nodes.length > 0 && (
              <div className={styles.importPreviewList}>
                {importPreview.nodes.slice(0, 8).map((node, index) => (
                  <div className={styles.importPreviewRow} key={`${node.name}-${node.server}-${node.port}-${index}`}>
                    <strong>{node.name}</strong>
                    <span>{node.protocol.toUpperCase()} · {node.server}:{node.port}</span>
                  </div>
                ))}
                {importPreview.nodes.length > 8 && (
                  <div className={styles.importPreviewMore}>
                    {t('sources.import_preview_more', { count: importPreview.nodes.length - 8 })}
                  </div>
                )}
              </div>
            )}
            {importPreview.nodeCount > 0 && (
              <CheckboxField
                label={t('sources.import_new_nodes_only')}
                checked={importForm.nodeImportMode === 'new-only'}
                onChange={e => setImportForm(c => ({ ...c, nodeImportMode: e.target.checked ? 'new-only' : 'all' }))}
              />
            )}
          </div>
        )}
        <TextareaField
          label={t('sources.import_content')}
          value={importForm.content}
          onChange={e => { setImportPreview(null); setImportForm(f => ({ ...f, content: e.target.value })) }}
          placeholder={t('sources.import_content_placeholder')}
          rows={10}
        />
        <Button variant="secondary" size="sm" onClick={() => importFileInputRef.current?.click()}>
          {t('sources.import_from_file')}
        </Button>
        <input
          ref={importFileInputRef}
          type="file"
          accept=".yaml,.yml,.json,.conf,.txt"
          className={styles.fileInput}
          onChange={e => void handleImportFile(e.target.files?.[0])}
        />
        <Input
          label={t('sources.name_optional')}
          value={importForm.name}
          onChange={e => setImportForm(f => ({ ...f, name: e.target.value }))}
          placeholder={t('sources.import_name_placeholder')}
        />
        <SelectField
          id="import-source-format"
          label={t('sources.format')}
          value={importForm.format}
          onChange={e => { setImportPreview(null); setImportForm(f => ({ ...f, format: e.target.value as SourceFormat })) }}
          options={FORMAT_OPTIONS.map(f => ({ value: f, label: t(`sources.format_${f}`) }))}
        />
      </FormModal>
    </div>
  )
}

function SourceSharedFields({
  idPrefix,
  form,
  setField,
  showUaRecommendation = false,
}: {
  idPrefix: string
  form: SourceForm
  setField: <K extends keyof SourceForm>(key: K, value: SourceForm[K]) => void
  showUaRecommendation?: boolean
}) {
  const { t } = useTranslation()
  return (
    <>
      <SelectField
        id={`${idPrefix}-format`}
        label={t('sources.format')}
        value={form.format}
        onChange={e => setField('format', e.target.value as SourceFormat)}
        options={FORMAT_OPTIONS.map(f => ({ value: f, label: t(`sources.format_${f}`) }))}
      />
      <Input
        label={t('sources.update_interval')}
        type="number"
        min="0"
        value={form.updateInterval}
        onChange={e => setField('updateInterval', Number(e.target.value))}
        onBlur={e => { const v = Number(e.target.value); setField('updateInterval', v > 0 ? Math.max(5, v) : 0) }}
        helperText={t('sources.update_interval_hint')}
      />
      <SelectField
        id={`${idPrefix}-user-agent`}
        label={t('sources.user_agent')}
        value={form.userAgent}
        onChange={e => setField('userAgent', e.target.value)}
        options={USER_AGENT_OPTIONS.map(opt => ({ value: opt.value, label: opt.labelKey ? t(opt.labelKey) : opt.label! }))}
        hint={showUaRecommendation ? t('sources.user_agent_recommendation') : undefined}
      />
      {form.userAgent === 'custom' && (
        <Input
          label={t('sources.custom_user_agent')}
          value={form.customUserAgent}
          onChange={e => setField('customUserAgent', e.target.value)}
          placeholder="YourClient/1.0.0"
        />
      )}
      <Input label={t('common.notes')} value={form.notes} onChange={e => setField('notes', e.target.value)} placeholder={t('common.notes')} />
    </>
  )
}

function withContextMessage(error: unknown, message: string): Error {
  return error instanceof ApiError ? new ApiError(message, error.status, error.code, error.requestId) : new Error(message)
}
