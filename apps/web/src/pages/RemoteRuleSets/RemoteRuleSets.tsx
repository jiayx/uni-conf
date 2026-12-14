import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Badge } from '@/components/ui/Badge/Badge'
import { Button } from '@/components/ui/Button/Button'
import { Card } from '@/components/ui/Card/Card'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { ListSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { Input } from '@/components/ui/Input/Input'
import { FormModal } from '@/components/ui/Modal/Modal'
import { CheckboxField, formFieldStyles, SelectField } from '@/components/ui/FormFields/FormFields'
import { PlusIcon, SvgIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { isSystemDisabledRemoteRuleSet, visibleRemoteRuleSetNotes } from '@/core/remote-rules/managed-notes'
import { RULE_SET_FORMAT_OPTIONS } from '@/core/remote-rules/quixotic-presets'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useRuleTargetGroups } from '@/core/hooks/useRuleTargetGroups'
import { toggleSetItem } from '@/core/hooks/useSetToggle'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { useUnsavedChangesGuard } from '@/core/forms/use-unsaved-changes'
import { api } from '@/lib/api'
import { useGroupsStore } from '@/store/groups.store'
import { useSettingsStore } from '@/store/settings.store'
import { toast } from '@/store/toast.store'
import type {
  ProxySource,
  RemoteRuleSet,
  RuleSetBehavior,
  RuleSetCatalog,
  RuleSetCatalogItem,
  RuleSetFormat,
  SourceRemoteRuleSetCandidate,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './RemoteRuleSets.module.css'

type RemoteSetForm = Omit<RemoteRuleSet, 'id' | 'createdAt' | 'updatedAt'>

const RULE_SET_BEHAVIOR_OPTIONS: Array<{ value: RuleSetBehavior; labelKey: string }> = [
  { value: 'domain', labelKey: 'remoteRuleSets.behavior_domain' },
  { value: 'ipcidr', labelKey: 'remoteRuleSets.behavior_ipcidr' },
  { value: 'classical', labelKey: 'remoteRuleSets.behavior_classical' },
]

const createEmptyForm = (targetGroupId = ''): RemoteSetForm => ({
  name: '',
  url: '',
  format: 'text',
  behavior: 'domain',
  sourceOverrides: {},
  targetGroupId,
  updateInterval: 24,
  enabled: true,
  sortOrder: 500,
  notes: '',
})

export function RemoteRuleSets({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const requestedGroupId = searchParams.get('group')
  const confirmAction = useConfirmDialog()
  const { groups, fetchGroups } = useGroupsStore()
  const applySettings = useSettingsStore(state => state.applySettings)
  const [sets, setSets] = useState<RemoteRuleSet[]>([])
  const [sources, setSources] = useState<ProxySource[]>([])
  const [quixoticCatalog, setQuixoticCatalog] = useState<RuleSetCatalog | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogRefreshing, setCatalogRefreshing] = useState(false)
  const [catalogError, setCatalogError] = useState<unknown | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown | null>(null)

  const modal = useFormModal<RemoteSetForm, RemoteRuleSet>(createEmptyForm)
  const { openEdit: openModalEdit } = modal
  const rowAction = useRowAction()
  const { isCopied, copy } = useCopyWithFeedback()
  const [selectedCatalogItemKey, setSelectedCatalogItemKey] = useState('')
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [sourceCandidates, setSourceCandidates] = useState<SourceRemoteRuleSetCandidate[]>([])
  const [loadingSourceCandidates, setLoadingSourceCandidates] = useState(false)
  const [sourceCandidateError, setSourceCandidateError] = useState<unknown | null>(null)
  const sourceCandidateSeqRef = useRef(0)

  const [targetOverrideSet, setTargetOverrideSet] = useState<RemoteRuleSet | null>(null)
  const [targetOverrideGroupId, setTargetOverrideGroupId] = useState('')
  const [targetOverrideError, setTargetOverrideError] = useState<unknown | null>(null)
  const [savingTargetOverride, setSavingTargetOverride] = useState(false)

  const [searchQuery, setSearchQuery] = useState('')
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string> | null>(null)

  const targetOverrideDirty = targetOverrideSet !== null
    && targetOverrideGroupId !== (targetOverrideSet.targetOverrideGroupId ?? '')
  useUnsavedChangesGuard(targetOverrideDirty)

  useEffect(() => {
    let cancelled = false
    api.remoteRuleSets.list()
      .then(result => { if (!cancelled) setSets(result) })
      .catch(e => { if (!cancelled) setLoadError(e) })
      .finally(() => { if (!cancelled) setLoading(false) })
    void fetchGroups()
    void api.settings.get().then(s => { if (!cancelled) applySettings(s) }).catch(e => { if (!cancelled) toast.error(e) })
    void api.sources.list()
      .then(res => { if (!cancelled) setSources(res.filter(s => s.type !== 'manual')) })
      .catch(e => { if (!cancelled) toast.error(e) })
    return () => { cancelled = true }
  }, [applySettings, fetchGroups])

  const { targetGroups, defaultTargetGroupId, getGroupName } = useRuleTargetGroups(groups)
  const setsByTargetGroup = useMemo(() => groupSetsByTargetGroup(sets, groups), [groups, sets])
  const defaultExpandedGroupIds = useMemo(() => {
    if (requestedGroupId && setsByTargetGroup.some(section => section.groupId === requestedGroupId)) {
      return new Set([requestedGroupId])
    }
    return new Set(setsByTargetGroup.length <= 3 ? setsByTargetGroup.map(s => s.groupId) : [])
  }, [requestedGroupId, setsByTargetGroup])

  useEffect(() => {
    if (!requestedGroupId || loading) return
    const target = document.getElementById(`rule-set-section-${requestedGroupId}`)
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [loading, requestedGroupId])
  const visibleSections = useMemo(() => filterRuleSetSections(setsByTargetGroup, searchQuery), [searchQuery, setsByTargetGroup])

  const listFilterActive = searchQuery.trim().length > 0
  const resolvedExpandedGroupIds = expandedGroupIds ?? defaultExpandedGroupIds
  const allSectionsExpanded = setsByTargetGroup.length > 0
    && setsByTargetGroup.every(section => resolvedExpandedGroupIds.has(section.groupId))
  const visibleSetCount = visibleSections.reduce((count, section) => count + section.sets.length, 0)
  const editableSets = useMemo(() => sets.filter(canEditRemoteRuleSet), [sets])

  const { form, editing: editingSet } = modal
  const selectedFormatOption = RULE_SET_FORMAT_OPTIONS.find(item => item.value === form.format)

  const loadSets = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      setSets(await api.remoteRuleSets.list())
    } catch (e) {
      if (sets.length > 0) toast.error(e)
      else setLoadError(e)
    } finally {
      setLoading(false)
    }
  }

  const loadQuixoticCatalog = async () => {
    if (catalogLoading || quixoticCatalog) return
    setCatalogLoading(true)
    setCatalogError(null)
    try {
      setQuixoticCatalog(await api.ruleSetCatalogs.getQuixotic())
    } catch (e) {
      setCatalogError(e)
    } finally {
      setCatalogLoading(false)
    }
  }

  const refreshCatalog = async () => {
    if (catalogRefreshing) return
    setCatalogRefreshing(true)
    setCatalogError(null)
    try {
      const refreshed = await api.ruleSetCatalogs.refresh()
      const nextCatalog = 'catalogs' in refreshed
        ? (refreshed.catalogs.find(item => item.id === 'quixotic') ?? null)
        : refreshed
      const resolved = nextCatalog ?? await api.ruleSetCatalogs.getQuixotic()
      setQuixoticCatalog(resolved)
      toast.success(t('remoteRuleSets.catalog_refreshed', { count: resolved.items.length }))
    } catch (e) {
      setCatalogError(e)
      toast.error(e)
    } finally {
      setCatalogRefreshing(false)
    }
  }

  const resetModalExtras = useCallback((options?: { sourceId?: string; catalogKey?: string }) => {
    sourceCandidateSeqRef.current += 1
    setSelectedCatalogItemKey(options?.catalogKey ?? '')
    setSelectedSourceId(options?.sourceId ?? '')
    setSourceCandidates([])
    setLoadingSourceCandidates(false)
    setSourceCandidateError(null)
  }, [])

  const openCreate = (targetGroupId = defaultTargetGroupId) => {
    resetModalExtras()
    modal.openCreate(createEmptyForm(targetGroupId))
    void loadQuixoticCatalog()
  }

  const openEdit = useCallback((set: RemoteRuleSet) => {
    if (!canEditRemoteRuleSet(set)) return
    resetModalExtras()
    openModalEdit(set, {
      name: set.name,
      url: set.url,
      format: set.format,
      behavior: set.behavior,
      sourceOverrides: { ...set.sourceOverrides },
      targetGroupId: set.targetGroupId,
      updateInterval: set.updateInterval,
      enabled: set.enabled,
      sortOrder: set.sortOrder,
      lastUpdated: set.lastUpdated,
      notes: set.notes ?? '',
      presetSource: set.presetSource,
      presetId: set.presetId,
    })
  }, [openModalEdit, resetModalExtras])

  useRequestedEdit(editableSets, openEdit, undefined, loading)

  const closeFormModal = () => {
    resetModalExtras()
    modal.close()
  }

  const applyCatalogItem = (item: RuleSetCatalogItem, selection: string) => {
    const defaultSource = item.sources.find(source => source.default)
    if (!defaultSource) return
    const sourceOverrides = Object.fromEntries(
      item.sources
        .filter(source => !source.default)
        .flatMap(source => source.nativeFor.map(target => [target, source.url] as const)),
    )
    const suggestedTarget = item.suggestedTarget?.toUpperCase()
    const targetGroupId = suggestedTarget
      ? targetGroups.find(group => group.name.toUpperCase() === suggestedTarget)?.id ?? defaultTargetGroupId
      : defaultTargetGroupId
    resetModalExtras({ catalogKey: selection })
    modal.setForm(current => ({
      ...current,
      name: item.name,
      url: defaultSource.url,
      format: defaultSource.format,
      behavior: defaultSource.behavior,
      sourceOverrides,
      targetGroupId,
      updateInterval: 24,
      enabled: true,
      sortOrder: item.sortOrder ?? 500,
      notes: '',
      presetSource: undefined,
      presetId: undefined,
    }))
  }

  const handleSourceOptionChange = async (value: string) => {
    if (value.startsWith('catalog:')) {
      const id = decodeURIComponent(value.slice('catalog:'.length))
      const item = quixoticCatalog?.items.find(candidate => candidate.id === id)
      if (item) applyCatalogItem(item, value)
      return
    }
    if (!value.startsWith('source:')) {
      resetModalExtras()
      modal.setForm(current => ({ ...current, presetSource: undefined, presetId: undefined }))
      return
    }
    const sourceId = value.slice('source:'.length)
    resetModalExtras({ sourceId })
    const requestSeq = sourceCandidateSeqRef.current
    setLoadingSourceCandidates(true)
    try {
      const candidates = await api.sources.listRuleSets(sourceId)
      if (sourceCandidateSeqRef.current !== requestSeq) return
      setSourceCandidates(candidates)
    } catch (candidateError) {
      if (sourceCandidateSeqRef.current !== requestSeq) return
      setSourceCandidateError(candidateError)
    } finally {
      if (sourceCandidateSeqRef.current === requestSeq) {
        setLoadingSourceCandidates(false)
      }
    }
  }

  const applySourceCandidate = (candidate: SourceRemoteRuleSetCandidate) => {
    const upstreamTarget = candidate.upstreamTarget?.toUpperCase()
    const targetGroupId = upstreamTarget
      ? targetGroups.find(group => group.name.toUpperCase() === upstreamTarget)?.id ?? defaultTargetGroupId
      : defaultTargetGroupId
    modal.setForm(current => ({
      ...current,
      name: candidate.name,
      url: candidate.url,
      format: candidate.format,
      behavior: candidate.behavior,
      sourceOverrides: {},
      targetGroupId,
      updateInterval: candidate.updateInterval,
      presetSource: undefined,
      presetId: undefined,
    }))
  }

  const handleSave = async () => {
    const payload: RemoteSetForm = {
      name: form.name.trim(),
      url: form.url.trim(),
      format: form.format,
      behavior: form.behavior,
      sourceOverrides: form.sourceOverrides,
      targetGroupId: form.targetGroupId,
      updateInterval: Number(form.updateInterval) || 24,
      enabled: form.enabled,
      sortOrder: Number(form.sortOrder) || 500,
      notes: form.notes?.trim() ?? '',
    }
    if (!payload.name || !payload.url || !payload.targetGroupId) {
      modal.setError(t('remoteRuleSets.required_error'))
      return
    }
    modal.setError(null)
    modal.setSaving(true)
    try {
      if (editingSet) {
        const updated = await api.remoteRuleSets.update(editingSet.id, payload)
        setSets(current => current.map(item => (item.id === editingSet.id ? updated : item)))
      } else {
        const created = await api.remoteRuleSets.create(payload)
        setSets(current => [created, ...current])
      }
      resetModalExtras()
      modal.setOpen(false)
      modal.setEditing(null)
    } catch (saveError) {
      modal.setError(saveError instanceof Error ? saveError : t('remoteRuleSets.save_error'))
    } finally {
      modal.setSaving(false)
    }
  }

  const handleToggle = async (set: RemoteRuleSet, targetEnabled: boolean) => {
    if (!targetEnabled && !set.enabled) {
      toast.warning(t('remoteRuleSets.disabled_target_error'))
      return
    }
    await rowAction.run(`toggle:${set.id}`, async () => {
      const updated = await api.remoteRuleSets.update(set.id, { enabled: !set.enabled })
      setSets(current => current.map(item => (item.id === set.id ? updated : item)))
    })
  }

  const handleDelete = async (set: RemoteRuleSet) => {
    if (!(await confirmAction({
      description: t('remoteRuleSets.delete_confirm', { name: set.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await rowAction.run(`delete:${set.id}`, async () => {
      await api.remoteRuleSets.remove(set.id)
      setSets(current => current.filter(item => item.id !== set.id))
    })
  }

  const openTargetOverride = (ruleSet: RemoteRuleSet) => {
    setTargetOverrideSet(ruleSet)
    setTargetOverrideGroupId(ruleSet.targetOverrideGroupId ?? '')
    setTargetOverrideError(null)
  }

  const closeTargetOverride = () => {
    setTargetOverrideSet(null)
    setTargetOverrideGroupId('')
    setTargetOverrideError(null)
  }

  const saveTargetOverride = async () => {
    if (!targetOverrideSet) return
    setSavingTargetOverride(true)
    setTargetOverrideError(null)
    try {
      const updated = await api.remoteRuleSets.update(targetOverrideSet.id, { targetOverrideGroupId: targetOverrideGroupId || null })
      setSets(current => current.map(item => (item.id === updated.id ? updated : item)))
      closeTargetOverride()
    } catch (e) {
      setTargetOverrideError(e)
    } finally {
      setSavingTargetOverride(false)
    }
  }

  const toggleSection = (groupId: string) => {
    setExpandedGroupIds(current => toggleSetItem(current ?? defaultExpandedGroupIds, groupId))
  }

  const headerActions = (
    <>
      <Button variant="secondary" onClick={() => void refreshCatalog()} loading={catalogRefreshing} icon={<SvgIcon name="refresh" size={16} />}>
        {t('remoteRuleSets.refresh_catalog')}
      </Button>
      <Button onClick={() => openCreate()} icon={<PlusIcon />}>
        {t('remoteRuleSets.add_supplement')}
      </Button>
    </>
  )

  return (
    <div className={pageStyles.page}>
      {embedded ? (
        <div className={styles.embeddedHeader}>
          <div className={styles.embeddedSummary}>
            {t('remoteRuleSets.description', { strategyCount: setsByTargetGroup.length, setCount: sets.length })}
          </div>
          <div className={styles.embeddedActions}>{headerActions}</div>
        </div>
      ) : (
        <PageHeader
          title={t('remoteRuleSets.title')}
          description={t('remoteRuleSets.description', { strategyCount: setsByTargetGroup.length, setCount: sets.length })}
          actions={headerActions}
        />
      )}

      {loading && sets.length === 0 ? (
        <ListSkeleton count={4} />
      ) : loadError != null && sets.length === 0 ? (
        <LoadErrorState error={loadError} onRetry={() => void loadSets()} />
      ) : sets.length === 0 ? (
        <EmptyState
          title={t('remoteRuleSets.empty_title')}
          description={t('remoteRuleSets.empty_description')}
          action={{ label: t('remoteRuleSets.add_supplement'), onClick: () => openCreate() }}
        />
      ) : (
        <div className={styles.groupedList}>
          <div className={styles.listToolbar}>
            <Input
              id="rule-set-search"
              label={t('remoteRuleSets.search_label')}
              placeholder={t('remoteRuleSets.search_placeholder')}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
            <div className={styles.listToolbarActions}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setExpandedGroupIds(allSectionsExpanded ? new Set() : new Set(setsByTargetGroup.map(s => s.groupId)))}
                disabled={listFilterActive}
              >
                {t(allSectionsExpanded ? 'remoteRuleSets.collapse_all' : 'remoteRuleSets.expand_all')}
              </Button>
            </div>
            {listFilterActive && (
              <div className={styles.toolbarSummary} aria-live="polite">
                <div className={styles.searchSummary}>
                  {t('remoteRuleSets.search_results', { setCount: visibleSetCount, strategyCount: visibleSections.length })}
                </div>
              </div>
            )}
          </div>

          {visibleSections.length === 0 ? (
            <EmptyState
              title={t('remoteRuleSets.no_search_results')}
              description={t('remoteRuleSets.no_search_results_help')}
            />
          ) : visibleSections.map(section => {
            const sectionExpanded = listFilterActive || resolvedExpandedGroupIds.has(section.groupId)
            const contentId = `rule-set-section-${section.groupId}`
            const activeCount = section.sets.filter(set => set.enabled && section.targetEnabled).length
            return (
              <section key={section.groupId} className={styles.ruleSetSection}>
                <div className={styles.sectionHeader}>
                  <button
                    type="button"
                    className={styles.sectionToggle}
                    aria-expanded={sectionExpanded}
                    aria-controls={contentId}
                    aria-label={t('remoteRuleSets.toggle_section', { name: section.groupName })}
                    onClick={() => toggleSection(section.groupId)}
                  >
                    <SvgIcon name="chevronRight" size={18} className={`${styles.chevron} ${sectionExpanded ? styles.chevronExpanded : ''}`} />
                    <div>
                      <div className={styles.sectionTitle}>{section.groupName}</div>
                      <div className={styles.sectionMeta}>
                        {t('remoteRuleSets.section_meta', { activeCount, inactiveCount: section.sets.length - activeCount })}
                      </div>
                    </div>
                    {!section.targetEnabled && (
                      <span className={styles.sectionStatus}>
                        <Badge variant="default">{t('remoteRuleSets.target_disabled')}</Badge>
                      </span>
                    )}
                  </button>
                </div>
                {sectionExpanded && (
                  <div id={contentId} className={styles.grid}>
                    {section.sets.map(set => {
                      const editable = canEditRemoteRuleSet(set)
                      const automaticallyUnused = !editable && (!section.targetEnabled || isSystemDisabledRemoteRuleSet(set.notes))
                      const effective = section.targetEnabled && set.enabled && !automaticallyUnused
                      const notes = visibleRemoteRuleSetNotes(set.notes)
                      const toggling = rowAction.isBusy(`toggle:${set.id}`)
                      const deleting = rowAction.isBusy(`delete:${set.id}`)
                      const rowBusy = toggling || deleting
                      const metaSummary = [
                        ruleSetBadgeLabel(set, t),
                        ruleSetBehaviorLabel(set.behavior, t),
                        `${set.updateInterval}h`,
                      ].join(' · ')
                      return (
                        <Card key={set.id} className={`${styles.card} ${effective ? '' : styles.cardInactive}`}>
                          <div className={styles.cardHeader}>
                            <div className={styles.cardTitle}>{set.name}</div>
                            <div className={styles.cardActions}>
                              {automaticallyUnused ? (
                                <Badge variant="default">{t('remoteRuleSets.automatically_unused')}</Badge>
                              ) : (
                                <EnabledSwitch
                                  checked={set.enabled}
                                  aria-label={set.name}
                                  loading={toggling}
                                  onClick={() => void handleToggle(set, section.targetEnabled)}
                                  disabled={rowBusy || (!section.targetEnabled && !set.enabled)}
                                />
                              )}
                              {editable ? (
                                <>
                                  <IconActionButton action="edit" disabled={rowBusy} onClick={() => openEdit(set)} />
                                  <IconActionButton
                                    action="delete"
                                    loading={deleting}
                                    disabled={rowBusy}
                                    aria-label={`${t('common.delete')}: ${set.name}`}
                                    onClick={() => void handleDelete(set)}
                                  />
                                </>
                              ) : !automaticallyUnused ? (
                                <Button variant="ghost" size="sm" onClick={() => openTargetOverride(set)}>
                                  {t('remoteRuleSets.change_target')}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                          <div className={styles.meta}>
                            <span className={styles.metaText}>{metaSummary}</span>
                            {!editable && !automaticallyUnused && (
                              <Badge variant="default">{t('remoteRuleSets.system_managed')}</Badge>
                            )}
                            {set.targetOverrideGroupId && (
                              <Badge variant="purple">
                                {t('remoteRuleSets.target_override_badge', {
                                  default: getGroupName(set.defaultTargetGroupId ?? ''),
                                  target: getGroupName(set.targetGroupId),
                                })}
                              </Badge>
                            )}
                          </div>
                          <div className={styles.url}>{set.url}</div>
                          {automaticallyUnused && (
                            <div className={styles.systemNotice}>
                              <span>{t('remoteRuleSets.system_disabled_notice')}</span>
                              <div className={styles.systemNoticeActions}>
                                <Button variant="ghost" size="sm" onClick={() => void navigate('/groups')}>{t('remoteRuleSets.adjust_routing_plan')}</Button>
                                <Button variant="ghost" size="sm" onClick={() => openTargetOverride(set)}>{t('remoteRuleSets.change_target')}</Button>
                              </div>
                            </div>
                          )}
                          {notes && <div className={styles.notes}>{notes}</div>}
                        </Card>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}

      <FormModal
        open={targetOverrideSet !== null}
        dirty={targetOverrideDirty}
        onClose={closeTargetOverride}
        onSave={saveTargetOverride}
        saving={savingTargetOverride}
        title={t('remoteRuleSets.target_override_title', { name: targetOverrideSet?.name ?? '' })}
      >
        {targetOverrideError != null && <ErrorNotice error={targetOverrideError} />}
        <SelectField
          id="remote-rule-set-target-override"
          label={t('remoteRuleSets.new_destination')}
          hint={t('remoteRuleSets.target_override_help')}
          value={targetOverrideGroupId}
          onChange={e => setTargetOverrideGroupId(e.target.value)}
        >
          <option value="">
            {t('remoteRuleSets.use_default_target', {
              target: targetOverrideSet?.defaultTargetGroupId ? getGroupName(targetOverrideSet.defaultTargetGroupId) : '',
            })}
          </option>
          {targetGroups
            .filter(group => group.id !== targetOverrideSet?.defaultTargetGroupId)
            .map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </SelectField>
      </FormModal>

      <FormModal
        open={modal.open}
        dirty={modal.dirty}
        onClose={closeFormModal}
        onSave={handleSave}
        saving={modal.saving}
        size="lg"
        title={editingSet ? t('remoteRuleSets.edit_supplement') : t('remoteRuleSets.add_supplement')}
      >
        {modal.error != null && <ErrorNotice error={modal.error} />}
        {!editingSet && (
          <div className={styles.presetSection}>
            <div className={styles.presetField}>
              <label htmlFor="remote-rule-set-preset" className={formFieldStyles.label}>
                {t('remoteRuleSets.source_selection_label')}
              </label>
              <div className={styles.presetRow}>
                <SelectField
                  id="remote-rule-set-preset"
                  value={selectedSourceId ? `source:${selectedSourceId}` : selectedCatalogItemKey}
                  onChange={e => void handleSourceOptionChange(e.target.value)}
                >
                  <option value="">{t('remoteRuleSets.manual_url_option')}</option>
                  {sources.length > 0 && (
                    <optgroup label={t('remoteRuleSets.subscription_sources')}>
                      {sources.map(source => <option key={source.id} value={`source:${source.id}`}>{source.name}</option>)}
                    </optgroup>
                  )}
                  {quixoticCatalog && (
                    <optgroup label="QuixoticHeart">
                      {quixoticCatalog.items.map(item => (
                        <option key={item.id} value={`catalog:${encodeURIComponent(item.id)}`}>{item.name}</option>
                      ))}
                    </optgroup>
                  )}
                </SelectField>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={catalogRefreshing}
                  onClick={() => void refreshCatalog()}
                  className={styles.refreshCatalogBtn}
                >
                  {t('remoteRuleSets.refresh_catalog')}
                </Button>
              </div>
              <p className={formFieldStyles.helperText}>{t('remoteRuleSets.preset_help')}</p>
            </div>
            {catalogError != null && <ErrorNotice error={catalogError} />}
            {selectedSourceId && (
              <div className={styles.candidateBox}>
                <div className={styles.candidateHeader}>{t('remoteRuleSets.subscription_rule_set')}</div>
                {sourceCandidateError != null && <ErrorNotice error={sourceCandidateError} />}
                {loadingSourceCandidates ? (
                  <ListSkeleton count={2} />
                ) : sourceCandidates.length === 0 && !sourceCandidateError ? (
                  <div className={formFieldStyles.helperText}>{t('remoteRuleSets.no_subscription_rule_sets')}</div>
                ) : (
                  <div className={styles.candidateList}>
                    {sourceCandidates.map(candidate => {
                      const alreadyAdded = sets.some(s => s.url === candidate.url)
                      const copied = isCopied(candidate.key)
                      const selected = form.url === candidate.url
                      return (
                        <div key={candidate.key} className={`${styles.candidateItem} ${selected ? styles.candidateItemSelected : ''}`}>
                          <div className={styles.candidateInfo}>
                            <div className={styles.candidateTitleRow}>
                              <strong>{candidate.name}</strong>
                              <span className={styles.candidateMeta}>
                                {[candidate.format, ruleSetBehaviorLabel(candidate.behavior, t)].join(' · ')}
                              </span>
                              {candidate.upstreamTarget && <Badge variant="purple">{candidate.upstreamTarget}</Badge>}
                              {alreadyAdded && <Badge variant="default">{t('remoteRuleSets.already_added')}</Badge>}
                            </div>
                            <code className={styles.candidateUrl}>{candidate.url}</code>
                          </div>
                          <div className={styles.candidateActions}>
                            <IconActionButton
                              type="button"
                              action={copied ? 'copied' : 'copy'}
                              aria-label={t(copied ? 'common.copied' : 'remoteRuleSets.copy_candidate_url', { name: candidate.name })}
                              onClick={() => void copy(candidate.url, candidate.key)}
                            />
                            <Button
                              type="button"
                              variant={selected ? 'primary' : 'secondary'}
                              size="sm"
                              onClick={() => applySourceCandidate(candidate)}
                            >
                              {t('remoteRuleSets.fill_candidate')}
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        <Input label={t('common.name')} value={form.name} onChange={e => modal.setField('name', e.target.value)} />
        <Input label="URL" value={form.url} onChange={e => modal.setField('url', e.target.value)} />
        <SelectField
          id="remote-rule-set-format"
          label={t('remoteRuleSets.format_label')}
          value={form.format}
          onChange={e => modal.setField('format', e.target.value as RuleSetFormat)}
          options={RULE_SET_FORMAT_OPTIONS}
          hint={selectedFormatOption ? t('remoteRuleSets.export_targets', { targets: selectedFormatOption.exportTargets }) : undefined}
        />
        <SelectField
          id="remote-rule-set-behavior"
          label={t('remoteRuleSets.behavior_label')}
          value={form.behavior}
          onChange={e => modal.setField('behavior', e.target.value as RuleSetBehavior)}
          options={RULE_SET_BEHAVIOR_OPTIONS.map(o => ({ value: o.value, label: t(o.labelKey) }))}
          hint={t('remoteRuleSets.behavior_help')}
        />
        <SelectField
          id="remote-rule-set-target"
          label={t('remoteRuleSets.traffic_destination')}
          hint={t('remoteRuleSets.traffic_destination_help')}
          value={form.targetGroupId}
          onChange={e => modal.setField('targetGroupId', e.target.value)}
        >
          <option value="">{t('remoteRuleSets.default_target')}</option>
          {targetGroups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </SelectField>
        <Input label={t('remoteRuleSets.update_interval')} type="number" min="1" value={form.updateInterval} onChange={e => modal.setField('updateInterval', Number(e.target.value))} />
        <Input label={t('common.notes')} value={form.notes ?? ''} onChange={e => modal.setField('notes', e.target.value)} />
        <CheckboxField label={t('common.enabled')} checked={form.enabled} onChange={e => modal.setField('enabled', e.target.checked)} />
      </FormModal>
    </div>
  )
}

const canEditRemoteRuleSet = (set: Pick<RemoteRuleSet, 'presetSource' | 'presetId'>): boolean =>
  !(set.presetSource && set.presetId)

function ruleSetBadgeLabel(set: Pick<RemoteRuleSet, 'format' | 'presetSource'>, t: (key: string) => string): string {
  if (set.presetSource === 'quixotic') return t('remoteRuleSets.preset_badge')
  if (set.presetSource) return t('remoteRuleSets.builtin_badge')
  return set.format
}

function ruleSetBehaviorLabel(behavior: RuleSetBehavior, t: (key: string) => string): string {
  const option = RULE_SET_BEHAVIOR_OPTIONS.find(opt => opt.value === behavior)
  return option ? t(option.labelKey) : behavior
}

function groupSetsByTargetGroup(sets: RemoteRuleSet[], groups: Array<{ id: string; name: string; order?: number; enabled?: boolean }>) {
  const byId = new Map(groups.map(g => [g.id, g.name]))
  const orderById = new Map(groups.map((g, i) => [g.id, g.order ?? i]))
  const enabledById = new Map(groups.map(g => [g.id, g.enabled !== false]))
  const sections = new Map<string, { groupId: string; groupName: string; targetEnabled: boolean; sets: RemoteRuleSet[] }>()

  for (const set of sets) {
    const groupId = set.targetGroupId
    const section = sections.get(groupId) ?? {
      groupId,
      groupName: byId.get(groupId) ?? groupId,
      targetEnabled: enabledById.get(groupId) ?? false,
      sets: [],
    }
    section.sets.push(set)
    sections.set(groupId, section)
  }

  return [...sections.values()]
    .map(section => ({
      ...section,
      sets: section.sets.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => Number(b.targetEnabled) - Number(a.targetEnabled) || (orderById.get(a.groupId) ?? 9999) - (orderById.get(b.groupId) ?? 9999) || a.groupName.localeCompare(b.groupName))
}

function filterRuleSetSections<T extends { groupName: string; sets: RemoteRuleSet[] }>(sections: T[], query: string): T[] {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  if (!normalizedQuery) return sections
  return sections.flatMap(section => {
    const matchingSets = section.groupName.toLocaleLowerCase().includes(normalizedQuery)
      ? section.sets
      : section.sets.filter(set =>
          [set.name, set.url, set.format, set.behavior, visibleRemoteRuleSetNotes(set.notes) ?? '']
            .some(value => value.toLocaleLowerCase().includes(normalizedQuery)))
    return matchingSets.length > 0 ? [{ ...section, sets: matchingSets }] : []
  })
}
