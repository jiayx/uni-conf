import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Card } from '@/components/ui/Card/Card'
import { FormModal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { Badge } from '@/components/ui/Badge/Badge'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { CheckboxField, formFieldStyles, SelectField } from '@/components/ui/FormFields/FormFields'
import { MultiSelect } from '@/components/ui/MultiSelect/MultiSelect'
import { PlusIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { useCollectionsStore } from '@/store/collections.store'
import { useGroupsStore } from '@/store/groups.store'
import { useNodesStore } from '@/store/nodes.store'
import { useSourcesStore } from '@/store/sources.store'
import { useSettingsStore } from '@/store/settings.store'
import { api } from '@/lib/api'
import {
  buildAutoNodeGroupKeysForSuggestions,
  buildAutoNodeGroupSettingsPatch,
  buildAutoNodeTagSuggestions,
  parseAutoNodeGroupKey,
  toggleAllAutoNodeGroupScopes,
  type AutoNodeGroupMarker,
} from '@/core/collections/auto-node-settings'
import { buildSourceGroupSuggestions, mapUpstreamGroupType } from '@/core/collections/source-group-suggestions'
import { formValuesEqual, useUnsavedChangesGuard } from '@/core/forms/use-unsaved-changes'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { toggleSetItem, useSetToggle } from '@/core/hooks/useSetToggle'
import {
  AUTO_NODE_GROUP_PREFIX,
  DEFAULT_NODE_POOL_COLLECTION_ID,
  DEFAULT_NODE_POOL_PREFIX,
  makeSourceNodeGroupMarker,
} from '@uni-conf/shared'
import type {
  DedupStrategy,
  FilterOperator,
  GroupType,
  NodeCollection,
  NodeFilter,
  NodeRename,
  ProxyNode,
  SortStrategy,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Collections.module.css'

type CollectionForm = Omit<NodeCollection, 'id' | 'createdAt' | 'updatedAt'>
type GeneratedGroupType = Extract<GroupType, 'select' | 'url-test' | 'fallback'>
type CollectionEditorState = { form: CollectionForm; groupType: GeneratedGroupType }

interface AutoEditorSnapshot {
  autoCountries: string[]
  autoTags: string[]
  autoTypes: GeneratedGroupType[]
  sourceGroupKeys: string[]
  includeFlag: boolean
}

const GENERATED_GROUP_TYPES: Array<{ value: GeneratedGroupType; labelKey: string }> = [
  { value: 'select', labelKey: 'collections.group_type_select' },
  { value: 'url-test', labelKey: 'collections.group_type_url_test' },
  { value: 'fallback', labelKey: 'collections.group_type_fallback' },
]
const FILTER_FIELDS: Array<{ value: NodeFilter['field']; labelKey: string }> = [
  { value: 'name', labelKey: 'collections.filter_field_name' },
  { value: 'server', labelKey: 'collections.filter_field_server' },
  { value: 'protocol', labelKey: 'collections.filter_field_protocol' },
  { value: 'country', labelKey: 'collections.filter_field_country' },
  { value: 'countryCode', labelKey: 'collections.filter_field_country_code' },
  { value: 'tag', labelKey: 'collections.filter_field_tag' },
  { value: 'sourceId', labelKey: 'collections.filter_field_source_id' },
]
const FILTER_OPERATORS: Array<{ value: FilterOperator; labelKey: string }> = [
  { value: 'contains', labelKey: 'collections.filter_op_contains' },
  { value: 'not_contains', labelKey: 'collections.filter_op_not_contains' },
  { value: 'equals', labelKey: 'collections.filter_op_equals' },
  { value: 'not_equals', labelKey: 'collections.filter_op_not_equals' },
  { value: 'regex', labelKey: 'collections.filter_op_regex' },
  { value: 'not_regex', labelKey: 'collections.filter_op_not_regex' },
  { value: 'in', labelKey: 'collections.filter_op_in' },
  { value: 'not_in', labelKey: 'collections.filter_op_not_in' },
]
const DEDUP_OPTIONS: Array<{ value: DedupStrategy; labelKey: string }> = [
  { value: 'name', labelKey: 'collections.dedup_name' },
  { value: 'server_port', labelKey: 'collections.dedup_server_port' },
  { value: 'protocol_server_port', labelKey: 'collections.dedup_protocol_server_port' },
  { value: 'full_config', labelKey: 'collections.dedup_full_config' },
]
const SORT_OPTIONS: Array<{ value: SortStrategy; labelKey: string }> = [
  { value: 'country', labelKey: 'collections.sort_country' },
  { value: 'name', labelKey: 'collections.sort_name' },
  { value: 'source', labelKey: 'collections.sort_source' },
  { value: 'protocol', labelKey: 'collections.sort_protocol' },
  { value: 'manual', labelKey: 'collections.sort_manual' },
]
const RENAME_TYPES: Array<{ value: NodeRename['type']; labelKey: string }> = [
  { value: 'replace', labelKey: 'collections.rename_type_replace' },
  { value: 'regex', labelKey: 'collections.rename_type_regex' },
  { value: 'prefix', labelKey: 'collections.rename_type_prefix' },
  { value: 'suffix', labelKey: 'collections.rename_type_suffix' },
  { value: 'strip_emoji', labelKey: 'collections.rename_type_strip_emoji' },
  { value: 'standardize_country', labelKey: 'collections.rename_type_standardize_country' },
  { value: 'auto_number', labelKey: 'collections.rename_type_auto_number' },
]

const createEmptyEditor = (): CollectionEditorState => ({
  groupType: 'url-test',
  form: {
    name: '',
    sourceIds: [],
    nodeIds: [],
    filters: [],
    renames: [],
    dedup: 'name',
    sort: 'country',
    sortCountryOrder: [],
    enabled: true,
    notes: '',
  },
})

function createAutoEditorSnapshot(
  autoCountries: ReadonlySet<string>,
  autoTags: ReadonlySet<string>,
  autoTypes: ReadonlySet<GeneratedGroupType>,
  sourceGroupKeys: ReadonlySet<string>,
  includeFlag: boolean,
): AutoEditorSnapshot {
  return {
    autoCountries: [...autoCountries].sort(),
    autoTags: [...autoTags].sort(),
    autoTypes: [...autoTypes].sort(),
    sourceGroupKeys: [...sourceGroupKeys].sort(),
    includeFlag,
  }
}

export function Collections() {
  const { t } = useTranslation()
  const confirmAction = useConfirmDialog()
  const {
    collections, previews, loading, error: loadError,
    fetchCollections, deleteCollection, previewCollection,
  } = useCollectionsStore()
  const { groups, fetchGroups } = useGroupsStore()
  const { nodes, fetchNodes } = useNodesStore()
  const { sources, fetchSources } = useSourcesStore()
  const { applySettings } = useSettingsStore()

  const modal = useFormModal<CollectionEditorState, NodeCollection>(createEmptyEditor)
  const rowAction = useRowAction()
  const [openingAuto, setOpeningAuto] = useState(false)
  const [loadingPreviewIds, setLoadingPreviewIds] = useState<Set<string>>(() => new Set())
  const [requestedPreviewIds, setRequestedPreviewIds] = useState<Set<string>>(() => new Set())
  const [expandedPreviewIds, toggleExpandedPreview] = useSetToggle<string>()
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({})
  const [showAutoModal, setShowAutoModal] = useState(false)
  const [autoError, setAutoError] = useState<unknown | null>(null)
  const [selectedAutoCountries, toggleAutoCountry, setSelectedAutoCountries] = useSetToggle<string>()
  const [selectedAutoTags, toggleAutoTag, setSelectedAutoTags] = useSetToggle<string>()
  const [selectedAutoTypes, toggleAutoType, setSelectedAutoTypes] = useSetToggle<GeneratedGroupType>(['url-test'])
  const [selectedSourceGroupKeys, toggleSourceGroupKey, setSelectedSourceGroupKeys] = useSetToggle<string>()
  const [autoNamesIncludeFlag, setAutoNamesIncludeFlag] = useState(true)
  const [autoApplying, setAutoApplying] = useState(false)
  const [initialAutoEditor, setInitialAutoEditor] = useState<AutoEditorSnapshot>(() =>
    createAutoEditorSnapshot(new Set(), new Set(), new Set(['url-test']), new Set(), true),
  )

  const autoEditorDirty = showAutoModal && !formValuesEqual(
    createAutoEditorSnapshot(selectedAutoCountries, selectedAutoTags, selectedAutoTypes, selectedSourceGroupKeys, autoNamesIncludeFlag),
    initialAutoEditor,
  )
  const autoSelectionMissingType = selectedAutoTypes.size === 0
    && (selectedAutoCountries.size > 0 || selectedAutoTags.size > 0)
  useUnsavedChangesGuard(autoEditorDirty)

  useEffect(() => {
    void fetchCollections()
    void fetchGroups()
    void fetchSources()
    void fetchNodes()
  }, [fetchCollections, fetchGroups, fetchNodes, fetchSources])

  useEffect(() => {
    const missingIds = collections
      .filter(collection => expandedPreviewIds.has(collection.id))
      .map(collection => collection.id)
      .filter(id => previews[id] === undefined && !loadingPreviewIds.has(id) && !requestedPreviewIds.has(id))
    if (missingIds.length === 0) return

    queueMicrotask(() => {
      setLoadingPreviewIds(current => new Set([...current, ...missingIds]))
      setRequestedPreviewIds(current => new Set([...current, ...missingIds]))
      void Promise.all(missingIds.map(async id => {
        try {
          await previewCollection(id)
          setPreviewErrors(current => {
            if (!current[id]) return current
            const next = { ...current }
            delete next[id]
            return next
          })
        } catch (error) {
          setPreviewErrors(current => ({ ...current, [id]: (error as Error).message }))
        }
      })).finally(() => {
        setLoadingPreviewIds(current => {
          const next = new Set(current)
          for (const id of missingIds) next.delete(id)
          return next
        })
      })
    })
  }, [collections, expandedPreviewIds, loadingPreviewIds, previewCollection, previews, requestedPreviewIds])

  const retryPreview = (id: string) => {
    setPreviewErrors(current => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setRequestedPreviewIds(current => toggleSetItem(current, id))
  }

  const sourceOptions = useMemo(() => sources.map(s => ({ id: s.id, label: `${s.name} (${s.nodeCount})` })), [sources])
  const nodeOptions = useMemo(() => nodes.map(n => ({ id: n.id, label: `${n.name} · ${n.protocol.toUpperCase()}` })), [nodes])
  const sourceNameById = useMemo(() => Object.fromEntries(sources.map(s => [s.id, s.name])), [sources])
  const countrySuggestions = useMemo(() => buildCountrySuggestions(nodes), [nodes])
  const allRecognizedCountriesSelected = countrySuggestions.length > 0
    && countrySuggestions.every(item => selectedAutoCountries.has(item.countryCode))
  const tagSuggestions = useMemo(() => buildAutoNodeTagSuggestions(nodes), [nodes])
  const sourceGroupSuggestions = useMemo(() => buildSourceGroupSuggestions(sources, nodes, collections), [collections, nodes, sources])

  const { form, groupType: manualGroupType } = modal.form
  const setForm = (updater: (current: CollectionForm) => CollectionForm) =>
    modal.setForm(current => ({ ...current, form: updater(current.form) }))
  const setFormField = <K extends keyof CollectionForm>(key: K, value: CollectionForm[K]) =>
    setForm(current => ({ ...current, [key]: value }))

  const openAutoGenerate = async () => {
    setOpeningAuto(true)
    rowAction.setError(null)
    try {
      const settings = await api.settings.get()
      applySettings(settings)
      const configuredTypes = settings.autoNodeGroupsEnabled ? settings.autoNodeGroupTypes : []
      const existingKeys = new Set(
        collections.map(c => parseAutoNodeGroupMarker(c.notes)?.key).filter((k): k is string => Boolean(k)),
      )
      const configuredKeys = settings.autoNodeGroupKeys !== undefined ? new Set(settings.autoNodeGroupKeys) : null
      const defaultKeys = !settings.autoNodeGroupsEnabled
        ? new Set<string>()
        : configuredKeys ?? (existingKeys.size > 0
            ? existingKeys
            : buildAutoNodeGroupKeysForSuggestions({
                countryCodes: countrySuggestions.map(item => item.countryCode),
                tagKeys: tagSuggestions.map(item => item.key),
                types: configuredTypes.length > 0 ? configuredTypes : (['url-test'] as GeneratedGroupType[]),
              }))
      const defaultTypes = new Set<GeneratedGroupType>(configuredTypes.filter(isGeneratedGroupType))
      const defaultCountries = new Set<string>()
      const defaultTags = new Set<string>()
      for (const key of defaultKeys) {
        const marker = parseAutoNodeGroupKey(key)
        if (!marker) continue
        defaultTypes.add(marker.type)
        if (marker.countryCode) defaultCountries.add(marker.countryCode)
        if (marker.tagKey) defaultTags.add(marker.tagKey)
      }
      const nextTypes: Set<GeneratedGroupType> = defaultTypes.size > 0
        ? defaultTypes
        : settings.autoNodeGroupsEnabled ? new Set<GeneratedGroupType>(['url-test']) : new Set<GeneratedGroupType>()
      const nextSourceGroupKeys = new Set<string>()
      setSelectedAutoCountries(defaultCountries)
      setSelectedAutoTags(defaultTags)
      setSelectedAutoTypes(nextTypes)
      setSelectedSourceGroupKeys(nextSourceGroupKeys)
      setAutoNamesIncludeFlag(settings.autoNodeGroupIncludeFlag)
      setInitialAutoEditor(createAutoEditorSnapshot(defaultCountries, defaultTags, nextTypes, nextSourceGroupKeys, settings.autoNodeGroupIncludeFlag))
      setAutoError(null)
      setShowAutoModal(true)
    } catch (error) {
      rowAction.setError(error)
    } finally {
      setOpeningAuto(false)
    }
  }

  const openEdit = (collection: NodeCollection) => {
    const linkedGroup = groups.find(group => group.collectionIds.includes(collection.id) && isGeneratedGroupType(group.type))
    modal.openEdit(collection, {
      groupType: linkedGroup && isGeneratedGroupType(linkedGroup.type) ? linkedGroup.type : 'url-test',
      form: {
        name: collection.name,
        sourceIds: collection.sourceIds,
        nodeIds: collection.nodeIds,
        filters: collection.filters,
        renames: collection.renames,
        dedup: collection.dedup,
        sort: collection.sort,
        sortCountryOrder: collection.sortCountryOrder ?? [],
        enabled: collection.enabled,
        notes: collection.notes ?? '',
      },
    })
  }

  const handleSave = async () => {
    const payload: CollectionForm = {
      ...form,
      name: form.name.trim(),
      notes: form.notes?.trim() ?? '',
      filters: form.filters.map(filter => ({ ...filter, value: normalizeListValue(filter.operator, filter.value) })),
    }
    if (!payload.name) {
      modal.setError(t('collections.name_required'))
      return
    }
    modal.setSaving(true)
    modal.setError(null)
    try {
      const result = modal.editing
        ? await api.collections.updateWithGroup(modal.editing.id, payload, manualGroupType)
        : await api.collections.createWithGroup(payload, manualGroupType)
      await Promise.all([fetchCollections(), fetchGroups()])
      void previewCollection(result.collection.id)
      modal.setOpen(false)
      modal.setEditing(null)
      modal.setForm(createEmptyEditor())
    } catch (error) {
      modal.setError(error)
    } finally {
      modal.setSaving(false)
    }
  }

  const handleDeleteCollection = async (collection: NodeCollection) => {
    if (!(await confirmAction({
      description: t('collections.delete_confirm'),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await rowAction.run(collection.id, async () => {
      await deleteCollection(collection.id)
      await fetchGroups()
    })
  }

  const addFilter = () => setForm(c => ({
    ...c,
    filters: [...c.filters, { id: `filter-${Date.now()}`, field: 'name', operator: 'contains', value: '', enabled: true }],
  }))

  const addRename = () => setForm(c => ({
    ...c,
    renames: [...c.renames, { id: `rename-${Date.now()}`, type: 'replace', pattern: '', replacement: '', enabled: true, order: c.renames.length }],
  }))

  const applyAutoGenerate = async () => {
    if (autoSelectionMissingType) {
      setAutoError(new Error(t('collections.group_type_required')))
      return
    }
    setAutoApplying(true)
    setAutoError(null)
    try {
      const updatedSettings = await api.settings.update(buildAutoNodeGroupSettingsPatch({
        selectedTypes: [...selectedAutoTypes],
        selectedKeys: buildAutoNodeGroupKeysForSuggestions({
          countryCodes: selectedAutoCountries,
          tagKeys: selectedAutoTags,
          types: selectedAutoTypes,
        }),
        includeFlag: autoNamesIncludeFlag,
      }))
      applySettings(updatedSettings)
      for (const key of selectedSourceGroupKeys) {
        const suggestion = sourceGroupSuggestions.find(item => item.key === key)
        if (!suggestion || suggestion.exists || suggestion.nodeIds.length === 0) continue
        await api.collections.createWithGroup({
          name: suggestion.name,
          sourceIds: [],
          nodeIds: suggestion.nodeIds,
          filters: [],
          renames: [],
          dedup: 'full_config',
          sort: 'manual',
          sortCountryOrder: [],
          enabled: true,
          notes: makeSourceNodeGroupMarker(suggestion.sourceId, suggestion.groupName),
        }, mapUpstreamGroupType(suggestion.group.type))
      }
      await Promise.all([fetchCollections(), fetchGroups()])
      setShowAutoModal(false)
    } catch (error) {
      setAutoError(error)
      await Promise.allSettled([fetchCollections(), fetchGroups()])
    } finally {
      setAutoApplying(false)
    }
  }

  return (
    <div className={pageStyles.page}>
      <PageHeader
        title={t('collections.title')}
        description={t('collections.description', { count: collections.length })}
        actions={
          <>
            <Button variant="secondary" loading={openingAuto} onClick={() => void openAutoGenerate()}>{t('collections.auto_generate')}</Button>
            <Button onClick={() => modal.openCreate()} icon={<PlusIcon />}>{t('collections.new')}</Button>
          </>
        }
      />
      {loadError != null && <ErrorNotice error={loadError} />}
      {rowAction.error != null && <ErrorNotice error={rowAction.error} />}
      {loading && collections.length === 0 ? (
        <div className={pageStyles.loading}>{t('common.loading')}</div>
      ) : collections.length === 0 ? (
        <EmptyState title={t('collections.empty_title')} description={t('collections.empty_description')} action={{ label: t('collections.new'), onClick: () => modal.openCreate() }} />
      ) : (
        <div className={styles.grid}>
          {collections.map(collection => {
            const autoNodeGroup = isAutoNodeGroup(collection)
            const defaultNodePool = isDefaultNodePool(collection)
            const managedNodeGroup = autoNodeGroup || defaultNodePool
            const previewExpanded = expandedPreviewIds.has(collection.id)
            const nodeCount = previews[collection.id]?.length ?? collection.nodeCount
            return (
              <Card key={collection.id} className={styles.card}>
                <div className={styles.cardHeader}>
                  <div>
                    <div className={styles.cardTitle}>{collection.name}</div>
                    {defaultNodePool && <div className={styles.cardNotes}>{t('collections.default_pool_description')}</div>}
                    {collection.notes && !managedNodeGroup && <div className={styles.cardNotes}>{collection.notes}</div>}
                  </div>
                  <Badge variant={collection.enabled ? 'success' : 'default'}>
                    {t(collection.enabled ? 'common.enabled' : 'common.disabled')}
                  </Badge>
                </div>

                <div className={styles.cardMeta}>
                  <Badge variant="info">{scopeText(collection, t)}</Badge>
                  <Badge variant={managedNodeGroup ? 'success' : 'default'}>
                    {t(defaultNodePool ? 'collections.system_label' : autoNodeGroup ? 'collections.auto_label' : 'collections.manual_label')}
                  </Badge>
                  <Badge variant="default">{optionSummaryLabel('collections.sort_summary', SORT_OPTIONS, collection.sort, t)}</Badge>
                  <Badge variant="default">{optionSummaryLabel('collections.dedup_summary', DEDUP_OPTIONS, collection.dedup, t)}</Badge>
                  {collection.filters.length > 0 && <Badge variant="warning">{t('collections.filter_count', { count: collection.filters.length })}</Badge>}
                  {collection.renames.length > 0 && <Badge variant="purple">{t('collections.rename_count', { count: collection.renames.length })}</Badge>}
                </div>

                <button
                  type="button"
                  className={styles.previewToggle}
                  aria-label={t('collections.preview_toggle_label', { name: collection.name })}
                  aria-expanded={previewExpanded}
                  aria-controls={`collection-preview-${collection.id}`}
                  onClick={() => toggleExpandedPreview(collection.id)}
                >
                  <span>{t('collections.preview_count', { count: nodeCount })}</span>
                  <span>{t(previewExpanded ? 'collections.collapse' : 'collections.expand')}</span>
                </button>

                {previewExpanded && (
                  <div id={`collection-preview-${collection.id}`} className={styles.previewPanel}>
                    <PreviewList
                      nodes={previews[collection.id] ?? []}
                      loading={loadingPreviewIds.has(collection.id) && previews[collection.id] === undefined}
                      error={previewErrors[collection.id]}
                      onRetry={() => retryPreview(collection.id)}
                      sourceNameById={sourceNameById}
                    />
                  </div>
                )}

                <div className={styles.cardActions}>
                  {!managedNodeGroup && (
                    <>
                      <IconActionButton action="edit" onClick={() => openEdit(collection)} />
                      <IconActionButton
                        action="delete"
                        loading={rowAction.busyId === collection.id}
                        disabled={rowAction.busyId === collection.id}
                        aria-label={t('collections.delete_collection', { name: collection.name })}
                        onClick={() => void handleDeleteCollection(collection)}
                      />
                    </>
                  )}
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
        title={modal.editing ? t('common.edit') : t('collections.new')}
        size="lg"
      >
        {modal.error != null && <ErrorNotice error={modal.error} className={formFieldStyles.formError} />}

        <div className={styles.formGrid}>
          <Input label={t('common.name')} value={form.name} onChange={e => setFormField('name', e.target.value)} />
          <SelectField
            id="collection-group-type"
            label={t('collections.group_type')}
            value={manualGroupType}
            onChange={e => modal.setField('groupType', e.target.value as GeneratedGroupType)}
            options={GENERATED_GROUP_TYPES.map(o => ({ value: o.value, label: t(o.labelKey) }))}
          />
          <SelectField
            id="collection-dedup"
            label={t('collections.dedup')}
            value={form.dedup}
            onChange={e => setFormField('dedup', e.target.value as DedupStrategy)}
            options={DEDUP_OPTIONS.map(o => ({ value: o.value, label: t(o.labelKey) }))}
          />
          <SelectField
            id="collection-sort"
            label={t('collections.sort')}
            value={form.sort}
            onChange={e => setFormField('sort', e.target.value as SortStrategy)}
            options={SORT_OPTIONS.map(o => ({ value: o.value, label: t(o.labelKey) }))}
          />
          <Input label={t('common.notes')} value={form.notes ?? ''} onChange={e => setFormField('notes', e.target.value)} />
        </div>

        <CheckboxField label={t('common.enabled')} checked={form.enabled} onChange={e => setFormField('enabled', e.target.checked)} />

        <MultiSelect
          label={t('collections.sources')}
          emptyText={t('collections.all_sources')}
          clearLabel={t('collections.clear_selection')}
          noOptionsText={t('collections.no_options')}
          options={sourceOptions}
          value={form.sourceIds}
          onChange={ids => setFormField('sourceIds', ids)}
        />
        <MultiSelect
          label={t('collections.specific_nodes')}
          emptyText={t('collections.no_specific_nodes')}
          clearLabel={t('collections.clear_selection')}
          noOptionsText={t('collections.no_options')}
          options={nodeOptions}
          value={form.nodeIds}
          onChange={ids => setFormField('nodeIds', ids)}
        />

        <div className={styles.section}>
          <div className={styles.sectionHeader}>
            <span>{t('collections.filters')}</span>
            <Button type="button" variant="secondary" size="sm" onClick={addFilter}>{t('collections.add_filter')}</Button>
          </div>
          {form.filters.length === 0 ? (
            <div className={styles.inlineEmpty}>{t('collections.no_filters')}</div>
          ) : form.filters.map((filter, index) => (
            <FilterRow
              key={filter.id}
              index={index}
              filter={filter}
              onChange={next => setForm(c => ({ ...c, filters: c.filters.map(item => (item.id === filter.id ? next : item)) }))}
              onRemove={() => setForm(c => ({ ...c, filters: c.filters.filter(item => item.id !== filter.id) }))}
            />
          ))}
        </div>

        <div className={styles.section}>
          <div className={styles.sectionHeader}>
            <span>{t('collections.renames')}</span>
            <Button type="button" variant="secondary" size="sm" onClick={addRename}>{t('collections.add_rename')}</Button>
          </div>
          {form.renames.length === 0 ? (
            <div className={styles.inlineEmpty}>{t('collections.no_renames')}</div>
          ) : form.renames.map((rename, index) => (
            <RenameRow
              key={rename.id}
              index={index}
              rename={rename}
              onChange={next => setForm(c => ({ ...c, renames: c.renames.map(item => (item.id === rename.id ? next : item)) }))}
              onRemove={() => setForm(c => ({
                ...c,
                renames: c.renames.filter(item => item.id !== rename.id).map((item, i) => ({ ...item, order: i })),
              }))}
            />
          ))}
        </div>
      </FormModal>

      <FormModal
        open={showAutoModal}
        dirty={autoEditorDirty}
        onClose={() => { setShowAutoModal(false); setAutoError(null) }}
        onSave={applyAutoGenerate}
        saving={autoApplying}
        saveDisabled={autoSelectionMissingType}
        saveLabel={t('common.apply')}
        title={t('collections.auto_generate_title')}
        size="lg"
      >
        {autoError != null && <ErrorNotice error={autoError} className={formFieldStyles.formError} />}
        <div className={styles.autoPanel}>
          <div className={styles.autoSection}>
            <div className={styles.sectionHeader}>{t('collections.group_type')}</div>
            <div className={styles.optionListCompact}>
              {GENERATED_GROUP_TYPES.map(type => (
                <CheckboxField
                  key={type.value}
                  label={t(type.labelKey)}
                  checked={selectedAutoTypes.has(type.value)}
                  onChange={() => toggleAutoType(type.value)}
                />
              ))}
            </div>
            <CheckboxField
              label={t('collections.include_flag')}
              checked={autoNamesIncludeFlag}
              onChange={e => setAutoNamesIncludeFlag(e.target.checked)}
            />
            {autoSelectionMissingType && <div className={styles.inlineEmpty}>{t('collections.group_type_required')}</div>}
          </div>

          <SuggestionChecklist
            title={t('collections.recognized_countries')}
            emptyText={t('collections.no_recognized_countries')}
            headerAction={countrySuggestions.length > 0 ? (
              <button
                type="button"
                className={styles.clearButton}
                onClick={() => setSelectedAutoCountries(c => toggleAllAutoNodeGroupScopes(c, countrySuggestions.map(i => i.countryCode)))}
              >
                {t(allRecognizedCountriesSelected ? 'collections.clear_all_countries' : 'collections.select_all_countries')}
              </button>
            ) : undefined}
            items={countrySuggestions.map(item => ({
              key: item.countryCode,
              label: item.label,
              meta: t('collections.node_count', { count: item.count }),
              checked: selectedAutoCountries.has(item.countryCode),
              onToggle: () => toggleAutoCountry(item.countryCode),
            }))}
          />

          <SuggestionChecklist
            title={t('collections.recognized_tag_pools')}
            emptyText={t('collections.no_recognized_tag_pools')}
            items={tagSuggestions.map(item => ({
              key: item.key,
              label: item.label,
              meta: t('collections.node_count', { count: item.count }),
              checked: selectedAutoTags.has(item.key),
              onToggle: () => toggleAutoTag(item.key),
            }))}
          />

          <SuggestionChecklist
            title={t('collections.source_groups')}
            emptyText={t('collections.no_source_groups')}
            items={sourceGroupSuggestions.map(item => ({
              key: item.key,
              label: item.name,
              meta: item.exists
                ? t('collections.already_added')
                : t('collections.source_group_node_count', { selected: item.nodeIds.length, total: item.group.memberNames.length }),
              checked: item.exists || selectedSourceGroupKeys.has(item.key),
              disabled: item.exists || item.nodeIds.length === 0,
              onToggle: () => toggleSourceGroupKey(item.key),
            }))}
          />

          <div className={styles.inlineEmpty}>{t('collections.auto_generate_help')}</div>
        </div>
      </FormModal>
    </div>
  )
}

function SuggestionChecklist({
  title,
  emptyText,
  headerAction,
  items,
}: {
  title: string
  emptyText: string
  headerAction?: ReactNode
  items: Array<{ key: string; label: string; meta: string; checked: boolean; disabled?: boolean; onToggle: () => void }>
}) {
  return (
    <div className={styles.autoSection}>
      <div className={styles.sectionHeader}>
        <span>{title}</span>
        {headerAction}
      </div>
      {items.length === 0 ? (
        <div className={styles.inlineEmpty}>{emptyText}</div>
      ) : (
        <div className={styles.autoSuggestionList}>
          {items.map(item => (
            <label key={item.key} className={styles.autoSuggestion}>
              <input type="checkbox" disabled={item.disabled} checked={item.checked} onChange={item.onToggle} />
              <span className={styles.autoSuggestionMain}>{item.label}</span>
              <span className={styles.autoSuggestionMeta}>{item.meta}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function RuleRowShell({
  groupLabel,
  enabledLabel,
  removeLabel,
  enabled,
  onToggleEnabled,
  onRemove,
  children,
}: {
  groupLabel: string
  enabledLabel: string
  removeLabel: string
  enabled: boolean
  onToggleEnabled: (checked: boolean) => void
  onRemove: () => void
  children: ReactNode
}) {
  return (
    <div className={styles.ruleRow} role="group" aria-label={groupLabel}>
      <label className={styles.ruleToggle}>
        <input type="checkbox" aria-label={enabledLabel} checked={enabled} onChange={e => onToggleEnabled(e.target.checked)} />
      </label>
      {children}
      <IconActionButton action="delete" type="button" aria-label={removeLabel} onClick={onRemove} />
    </div>
  )
}

function FilterRow({ filter, index, onChange, onRemove }: {
  filter: NodeFilter
  index: number
  onChange: (filter: NodeFilter) => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const value = Array.isArray(filter.value) ? filter.value.join(', ') : filter.value
  const row = index + 1
  return (
    <RuleRowShell
      groupLabel={t('collections.filter_row', { row })}
      enabledLabel={t('collections.filter_enabled', { row })}
      removeLabel={t('collections.remove_filter', { row })}
      enabled={filter.enabled}
      onToggleEnabled={enabled => onChange({ ...filter, enabled })}
      onRemove={onRemove}
    >
      <SelectField
        aria-label={t('collections.filter_field', { row })}
        value={filter.field}
        onChange={e => onChange({ ...filter, field: e.target.value as NodeFilter['field'] })}
        options={FILTER_FIELDS.map(o => ({ value: o.value, label: t(o.labelKey) }))}
      />
      <SelectField
        aria-label={t('collections.filter_operator', { row })}
        value={filter.operator}
        onChange={e => onChange({ ...filter, operator: e.target.value as FilterOperator })}
        options={FILTER_OPERATORS.map(o => ({ value: o.value, label: t(o.labelKey) }))}
      />
      <input
        aria-label={t('collections.filter_value', { row })}
        className={styles.textInput}
        value={value}
        onChange={e => onChange({ ...filter, value: e.target.value })}
        placeholder={t('collections.filter_value_placeholder')}
      />
    </RuleRowShell>
  )
}

function RenameRow({ rename, index, onChange, onRemove }: {
  rename: NodeRename
  index: number
  onChange: (rename: NodeRename) => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const needsPattern = rename.type === 'replace' || rename.type === 'regex'
  const needsReplacement = rename.type !== 'strip_emoji' && rename.type !== 'standardize_country' && rename.type !== 'auto_number'
  const row = index + 1
  return (
    <RuleRowShell
      groupLabel={t('collections.rename_row', { row })}
      enabledLabel={t('collections.rename_enabled', { row })}
      removeLabel={t('collections.remove_rename', { row })}
      enabled={rename.enabled}
      onToggleEnabled={enabled => onChange({ ...rename, enabled })}
      onRemove={onRemove}
    >
      <SelectField
        aria-label={t('collections.rename_type', { row })}
        value={rename.type}
        onChange={e => onChange({ ...rename, type: e.target.value as NodeRename['type'] })}
        options={RENAME_TYPES.map(o => ({ value: o.value, label: t(o.labelKey) }))}
      />
      <input
        aria-label={t('collections.rename_pattern', { row })}
        className={styles.textInput}
        value={rename.pattern ?? ''}
        onChange={e => onChange({ ...rename, pattern: e.target.value })}
        placeholder={t(needsPattern ? 'collections.rename_pattern_placeholder' : 'collections.not_required')}
        disabled={!needsPattern}
      />
      <input
        aria-label={t('collections.rename_replacement', { row })}
        className={styles.textInput}
        value={rename.replacement ?? ''}
        onChange={e => onChange({ ...rename, replacement: e.target.value })}
        placeholder={t(needsReplacement ? 'collections.rename_replacement_placeholder' : 'collections.not_required')}
        disabled={!needsReplacement}
      />
    </RuleRowShell>
  )
}

function PreviewList({
  nodes, loading, error, onRetry, sourceNameById,
}: {
  nodes: ProxyNode[]
  loading: boolean
  error?: string
  onRetry: () => void
  sourceNameById: Record<string, string>
}) {
  const { t } = useTranslation()
  return (
    <div className={styles.preview}>
      {error ? (
        <div className={styles.previewError} role="alert">
          <span>{error}</span>
          <button type="button" onClick={onRetry}>{t('collections.preview_retry')}</button>
        </div>
      ) : loading ? (
        <div className={styles.previewEmpty}>{t('collections.preview_loading')}</div>
      ) : nodes.length === 0 ? (
        <div className={styles.previewEmpty}>{t('collections.preview_empty')}</div>
      ) : (
        <div className={styles.previewTableWrap}>
          <table className={styles.previewTable}>
            <thead>
              <tr>
                <th>#</th>
                <th>{t('collections.table_node')}</th>
                <th>{t('collections.table_protocol')}</th>
                <th>{t('collections.table_address')}</th>
                <th>{t('collections.table_source')}</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((node, index) => (
                <tr key={node.id}>
                  <td>{index + 1}</td>
                  <td title={node.name}>{node.name}</td>
                  <td>{node.protocol.toUpperCase()}</td>
                  <td title={`${node.server}:${node.port}`}>{node.server}:{node.port}</td>
                  <td title={sourceNameById[node.sourceId] ?? node.sourceId}>
                    {sourceNameById[node.sourceId] ?? node.sourceId}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function normalizeListValue(operator: FilterOperator, value: NodeFilter['value']): NodeFilter['value'] {
  if (operator !== 'in' && operator !== 'not_in') return value
  return (Array.isArray(value) ? value.join(',') : value).split(',').map(item => item.trim()).filter(Boolean)
}

type TranslateFn = {
  (key: string): string
  (key: string, options: Record<string, unknown>): string
}

function scopeText(collection: NodeCollection, t: TranslateFn): string {
  if (collection.emptySelection || collection.nodeIds.length > 0) {
    return t('collections.scope_specific_nodes', { count: collection.nodeIds.length })
  }
  return collection.sourceIds.length === 0
    ? t('collections.scope_all_sources')
    : t('collections.scope_sources', { count: collection.sourceIds.length })
}

function optionSummaryLabel<T extends string>(
  summaryKey: string,
  options: ReadonlyArray<{ value: T; labelKey: string }>,
  value: T,
  t: TranslateFn,
): string {
  const option = options.find(item => item.value === value)
  return t(summaryKey, { value: option ? t(option.labelKey) : value })
}

function buildCountrySuggestions(nodes: ProxyNode[]): Array<{ countryCode: string; label: string; count: number }> {
  const countries = new Map<string, { label: string; count: number }>()
  for (const node of nodes) {
    if (node.tags.includes('high-multiplier')) continue
    const countryCode = node.countryCode?.trim().toUpperCase()
    if (!countryCode) continue
    const current = countries.get(countryCode)
    countries.set(countryCode, { label: node.country || countryCode, count: (current?.count ?? 0) + 1 })
  }
  return [...countries.entries()]
    .map(([countryCode, item]) => ({ countryCode, label: `${item.label} (${countryCode})`, count: item.count }))
    .sort((a, b) => b.count - a.count || a.countryCode.localeCompare(b.countryCode))
}

function parseAutoNodeGroupMarker(notes?: string): AutoNodeGroupMarker | null {
  return notes?.startsWith(AUTO_NODE_GROUP_PREFIX)
    ? parseAutoNodeGroupKey(notes.slice(AUTO_NODE_GROUP_PREFIX.length).trim())
    : null
}

const isAutoNodeGroup = (c: NodeCollection): boolean => parseAutoNodeGroupMarker(c.notes) !== null
const isDefaultNodePool = (c: NodeCollection): boolean =>
  c.id === DEFAULT_NODE_POOL_COLLECTION_ID || c.notes?.startsWith(DEFAULT_NODE_POOL_PREFIX) === true
const isGeneratedGroupType = (value: string | undefined): value is GeneratedGroupType =>
  value === 'select' || value === 'url-test' || value === 'fallback'
