import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Badge } from '@/components/ui/Badge/Badge'
import { Button } from '@/components/ui/Button/Button'
import { Card } from '@/components/ui/Card/Card'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { Input } from '@/components/ui/Input/Input'
import { FormModal } from '@/components/ui/Modal/Modal'
import { CheckboxField, FormError, formFieldStyles, SelectField } from '@/components/ui/FormFields/FormFields'
import { PlusIcon, SvgIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { getRemoteRuleSetCompatibilityMode } from '@/core/remote-rules/compatibility'
import { isSystemDisabledRemoteRuleSet, visibleRemoteRuleSetNotes } from '@/core/remote-rules/managed-notes'
import { RULE_SET_FORMAT_OPTIONS } from '@/core/remote-rules/quixotic-presets'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRuleTargetGroups } from '@/core/hooks/useRuleTargetGroups'
import { toggleSetItem } from '@/core/hooks/useSetToggle'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { api } from '@/lib/api'
import { useGroupsStore } from '@/store/groups.store'
import { useSettingsStore } from '@/store/settings.store'
import {
  FULL_CONFIG_EXPORT_FORMATS,
  GLOBAL_NODE_OUTLET_GROUP_NAMES,
  RULE_TARGET_FOUNDATION_GROUP_NAMES,
  inferQuixoticRuleSetSourceFromUrl,
  resolveQuixoticRuleSetForExport as resolveQuixoticPresetSourceForExport,
} from '@uni-conf/shared'
import type {
  ExportFormat,
  ProxySource,
  RemoteRuleSet,
  RemoteRuleSetSourceOverrideTarget,
  RuleSetBehavior,
  RuleSetCatalog,
  RuleSetCatalogItem,
  RuleSetFormat,
  SourceRemoteRuleSetCandidate,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './RemoteRuleSets.module.css'

type RemoteSetForm = Omit<RemoteRuleSet, 'id' | 'createdAt' | 'updatedAt'>
type CompatibilityMode = 'all' | 'direct' | 'converted' | 'unsupported'

const RULE_SET_BEHAVIOR_OPTIONS: Array<{ value: RuleSetBehavior; labelKey: string }> = [
  { value: 'domain', labelKey: 'remoteRuleSets.behavior_domain' },
  { value: 'ipcidr', labelKey: 'remoteRuleSets.behavior_ipcidr' },
  { value: 'classical', labelKey: 'remoteRuleSets.behavior_classical' },
]
const REQUESTED_EDIT_PARAMS = ['nativeSource'] as const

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

export function RemoteRuleSets() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const confirmAction = useConfirmDialog()
  const { groups, fetchGroups } = useGroupsStore()
  const applySettings = useSettingsStore(state => state.applySettings)
  const [sets, setSets] = useState<RemoteRuleSet[]>([])
  const [sources, setSources] = useState<ProxySource[]>([])
  const [quixoticCatalog, setQuixoticCatalog] = useState<RuleSetCatalog | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown | null>(null)

  const modal = useFormModal<RemoteSetForm, RemoteRuleSet>(createEmptyForm)
  const { openEdit: openModalEdit } = modal
  const [selectedCatalogItemKey, setSelectedCatalogItemKey] = useState('')
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [sourceCandidates, setSourceCandidates] = useState<SourceRemoteRuleSetCandidate[]>([])
  const [loadingSourceCandidates, setLoadingSourceCandidates] = useState(false)
  const [sourceCandidateError, setSourceCandidateError] = useState('')
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set())
  const [autoDiscoveredSourceOverrides, setAutoDiscoveredSourceOverrides] = useState<RemoteRuleSet['sourceOverrides']>({})
  const [sourceOverridesExpanded, setSourceOverridesExpanded] = useState(false)
  const [sourceOverrideFocusTarget, setSourceOverrideFocusTarget] = useState<RemoteRuleSetSourceOverrideTarget | null>(null)

  const [targetOverrideSet, setTargetOverrideSet] = useState<RemoteRuleSet | null>(null)
  const [targetOverrideGroupId, setTargetOverrideGroupId] = useState('')
  const [targetOverrideError, setTargetOverrideError] = useState('')
  const [savingTargetOverride, setSavingTargetOverride] = useState(false)

  const [searchQuery, setSearchQuery] = useState('')
  const [compatibilityTarget, setCompatibilityTarget] = useState<ExportFormat | ''>('')
  const [compatibilityMode, setCompatibilityMode] = useState<CompatibilityMode>('all')
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string> | null>(null)

  useEffect(() => {
    let cancelled = false
    api.remoteRuleSets.list()
      .then(result => { if (!cancelled) setSets(result) })
      .catch(e => { if (!cancelled) setError(e) })
      .finally(() => { if (!cancelled) setLoading(false) })
    void fetchGroups()
    void api.settings.get().then(s => { if (!cancelled) applySettings(s) }).catch(e => { if (!cancelled) setError(e) })
    void api.sources.list()
      .then(res => { if (!cancelled) setSources(res.filter(s => s.type !== 'manual')) })
      .catch(e => { if (!cancelled) setError(e) })
    return () => { cancelled = true }
  }, [applySettings, fetchGroups])

  const { targetGroups, defaultTargetGroupId, getGroupName } = useRuleTargetGroups(groups)
  const setsByTargetGroup = useMemo(() => groupSetsByTargetGroup(sets, groups), [groups, sets])
  const defaultExpandedGroupIds = useMemo(
    () => new Set(setsByTargetGroup.length <= 3 ? setsByTargetGroup.map(s => s.groupId) : []),
    [setsByTargetGroup],
  )
  const searchedSections = useMemo(() => filterRuleSetSections(setsByTargetGroup, searchQuery), [searchQuery, setsByTargetGroup])
  const compatibilityCounts = useMemo(() => countCompatibilityModes(searchedSections, compatibilityTarget), [compatibilityTarget, searchedSections])
  const visibleSections = useMemo(
    () => filterSectionsByCompatibility(searchedSections, compatibilityTarget, compatibilityMode),
    [compatibilityMode, compatibilityTarget, searchedSections],
  )

  const compatibilityFilterActive = compatibilityTarget !== '' && compatibilityMode !== 'all'
  const listFilterActive = searchQuery.trim().length > 0 || compatibilityFilterActive
  const resolvedExpandedGroupIds = expandedGroupIds ?? defaultExpandedGroupIds
  const allSectionsExpanded = setsByTargetGroup.length > 0
    && setsByTargetGroup.every(section => resolvedExpandedGroupIds.has(section.groupId))
  const visibleSetCount = visibleSections.reduce((count, section) => count + section.sets.length, 0)

  const { form, editing: editingSet } = modal
  const selectedFormatOption = RULE_SET_FORMAT_OPTIONS.find(item => item.value === form.format)
  const editingManagedSet = Boolean(editingSet && !canEditRemoteRuleSet(editingSet))
  const formPresetId = form.presetId || (editingSet?.presetSource === 'quixotic' ? editingSet.presetId : undefined)
  const formSourceLinked = Boolean(form.sourceId && form.sourceRuleSetKey)
  const inferredQuixoticSource = formPresetId
    ? { id: formPresetId, format: form.format }
    : inferQuixoticRuleSetSourceFromUrl(form.url)
  const discoverableSourceOverrides = inferredQuixoticSource
    ? FULL_CONFIG_EXPORT_FORMATS.flatMap(target => {
        if (form.sourceOverrides[target]?.trim()) return []
        const resolved = resolveQuixoticPresetSourceForExport(inferredQuixoticSource.id, target)
        return resolved.format === inferredQuixoticSource.format ? [] : [{ target, url: resolved.url }]
      })
    : []

  const loadSets = async () => {
    setLoading(true)
    setError(null)
    try {
      setSets(await api.remoteRuleSets.list())
    } catch (e) {
      setError(e)
    } finally {
      setLoading(false)
    }
  }

  const loadQuixoticCatalog = async () => {
    if (catalogLoading || quixoticCatalog) return
    setCatalogLoading(true)
    setCatalogError('')
    try {
      setQuixoticCatalog(await api.ruleSetCatalogs.getQuixotic())
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : t('remoteRuleSets.quixotic_load_error'))
    } finally {
      setCatalogLoading(false)
    }
  }

  const resetModalExtras = useCallback((options?: {
    sourceId?: string
    catalogKey?: string
    expanded?: boolean
    focusTarget?: RemoteRuleSetSourceOverrideTarget | null
  }) => {
    setSelectedCatalogItemKey(options?.catalogKey ?? '')
    setSelectedSourceId(options?.sourceId ?? '')
    setSourceCandidates([])
    setSourceCandidateError('')
    setAutoDiscoveredSourceOverrides({})
    if (options?.expanded !== undefined) setSourceOverridesExpanded(options.expanded)
    if (options?.focusTarget !== undefined) setSourceOverrideFocusTarget(options.focusTarget)
  }, [])

  const openCreate = (targetGroupId = defaultTargetGroupId) => {
    resetModalExtras({ expanded: false, focusTarget: null })
    modal.openCreate(createEmptyForm(targetGroupId))
    void loadQuixoticCatalog()
  }

  const openEdit = useCallback((set: RemoteRuleSet, focusTarget?: RemoteRuleSetSourceOverrideTarget, expandSources = Boolean(focusTarget)) => {
    resetModalExtras({ sourceId: set.sourceId ?? '', expanded: expandSources, focusTarget: focusTarget ?? null })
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

  useRequestedEdit(sets, (set, requestParams) => {
    const requestedTarget = requestParams.get('nativeSource')
    openEdit(set, isSourceOverrideTarget(requestedTarget) ? requestedTarget : undefined)
  }, REQUESTED_EDIT_PARAMS)

  const closeFormModal = () => {
    setAutoDiscoveredSourceOverrides({})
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
      ? targetGroups.find(group => group.name.toUpperCase() === suggestedTarget)?.id ?? ''
      : ''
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
      sourceId: undefined,
      sourceRuleSetKey: undefined,
      sourceMissing: false,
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
    const clearedLinks = {
      sourceId: undefined,
      sourceRuleSetKey: undefined,
      sourceMissing: false,
      presetSource: undefined,
      presetId: undefined,
    }
    if (!value.startsWith('source:')) {
      resetModalExtras()
      modal.setForm(current => ({ ...current, ...clearedLinks }))
      return
    }
    const sourceId = value.slice('source:'.length)
    resetModalExtras({ sourceId })
    modal.setForm(current => ({ ...current, name: '', url: '', sourceOverrides: {}, ...clearedLinks }))
    setLoadingSourceCandidates(true)
    try {
      setSourceCandidates(await api.sources.listRuleSets(sourceId))
    } catch (candidateError) {
      setSourceCandidateError(candidateError instanceof Error ? candidateError.message : String(candidateError))
    } finally {
      setLoadingSourceCandidates(false)
    }
  }

  const applySourceCandidate = (key: string) => {
    const candidate = sourceCandidates.find(item => item.key === key)
    if (!candidate) return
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
      targetGroupId,
      updateInterval: candidate.updateInterval,
      sourceId: selectedSourceId,
      sourceRuleSetKey: candidate.key,
      sourceMissing: false,
      presetSource: undefined,
      presetId: undefined,
      notes: '',
    }))
  }

  const handleSave = async () => {
    const payload: RemoteSetForm = {
      name: form.name.trim(),
      url: form.url.trim(),
      format: form.format,
      behavior: form.behavior,
      sourceOverrides: Object.fromEntries(
        Object.entries(form.sourceOverrides)
          .map(([target, url]) => [target, url?.trim()])
          .filter((entry): entry is [string, string] => Boolean(entry[1])),
      ),
      sourceId: form.sourceId,
      sourceRuleSetKey: form.sourceRuleSetKey,
      sourceMissing: form.sourceMissing,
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
        const updated = await api.remoteRuleSets.update(
          editingSet.id,
          editingManagedSet ? { sourceOverrides: payload.sourceOverrides } : payload,
        )
        setSets(current => current.map(item => (item.id === editingSet.id ? updated : item)))
      } else {
        const created = await api.remoteRuleSets.create(payload)
        setSets(current => [created, ...current])
      }
      modal.setOpen(false)
      modal.setEditing(null)
    } catch (saveError) {
      modal.setError(saveError instanceof Error && saveError.message ? saveError.message : t('remoteRuleSets.save_error'))
    } finally {
      modal.setSaving(false)
    }
  }

  const handleToggle = async (set: RemoteRuleSet, targetEnabled: boolean) => {
    if (togglingIds.has(set.id)) return
    if (!targetEnabled && !set.enabled) { setError(t('remoteRuleSets.disabled_target_error')); return }
    setError(null)
    setTogglingIds(current => new Set(current).add(set.id))
    try {
      const updated = await api.remoteRuleSets.update(set.id, { enabled: !set.enabled })
      setSets(current => current.map(item => (item.id === set.id ? updated : item)))
    } catch (e) {
      setError(e)
    } finally {
      setTogglingIds(current => toggleSetItem(current, set.id))
    }
  }

  const handleDelete = async (set: RemoteRuleSet) => {
    if (!(await confirmAction({
      description: t('remoteRuleSets.delete_confirm', { name: set.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await api.remoteRuleSets.remove(set.id)
    setSets(current => current.filter(item => item.id !== set.id))
  }

  const handleSourceOverrideChange = (target: RemoteRuleSetSourceOverrideTarget, url: string) => {
    setAutoDiscoveredSourceOverrides(current => {
      const next = { ...current }
      delete next[target]
      return next
    })
    modal.setForm(current => ({ ...current, sourceOverrides: { ...current.sourceOverrides, [target]: url } }))
  }

  const handleDefaultSourceUrlChange = (url: string) => {
    modal.setForm(current => {
      const sourceOverrides = { ...current.sourceOverrides }
      for (const [target, discoveredUrl] of Object.entries(autoDiscoveredSourceOverrides)) {
        const typedTarget = target as RemoteRuleSetSourceOverrideTarget
        if (sourceOverrides[typedTarget] === discoveredUrl) delete sourceOverrides[typedTarget]
      }
      return { ...current, url, sourceOverrides }
    })
    setAutoDiscoveredSourceOverrides({})
  }

  const handleDiscoverSourceOverrides = () => {
    if (discoverableSourceOverrides.length === 0) return
    const discovered = Object.fromEntries(discoverableSourceOverrides.map(c => [c.target, c.url])) as RemoteRuleSet['sourceOverrides']
    modal.setForm(current => {
      const sourceOverrides = { ...current.sourceOverrides }
      for (const [target, url] of Object.entries(discovered)) {
        const typedTarget = target as RemoteRuleSetSourceOverrideTarget
        if (!sourceOverrides[typedTarget]?.trim()) sourceOverrides[typedTarget] = url
      }
      return { ...current, sourceOverrides }
    })
    setAutoDiscoveredSourceOverrides(current => ({ ...current, ...discovered }))
  }

  const openTargetOverride = (ruleSet: RemoteRuleSet) => {
    setTargetOverrideSet(ruleSet)
    setTargetOverrideGroupId(ruleSet.targetOverrideGroupId ?? '')
    setTargetOverrideError('')
  }

  const closeTargetOverride = () => {
    setTargetOverrideSet(null)
    setTargetOverrideGroupId('')
    setTargetOverrideError('')
  }

  const saveTargetOverride = async () => {
    if (!targetOverrideSet) return
    setSavingTargetOverride(true)
    setTargetOverrideError('')
    try {
      const updated = await api.remoteRuleSets.update(targetOverrideSet.id, { targetOverrideGroupId: targetOverrideGroupId || null })
      setSets(current => current.map(item => (item.id === updated.id ? updated : item)))
      closeTargetOverride()
    } catch (e) {
      setTargetOverrideError(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingTargetOverride(false)
    }
  }

  const toggleSection = (groupId: string) => {
    setExpandedGroupIds(current => toggleSetItem(current ?? defaultExpandedGroupIds, groupId))
  }

  return (
    <div className={pageStyles.page}>
      <PageHeader
        title={t('remoteRuleSets.title')}
        description={t('remoteRuleSets.description', { strategyCount: setsByTargetGroup.length, setCount: sets.length })}
        actions={
          <>
            <Button variant="secondary" onClick={() => void loadSets()} loading={loading}>{t('common.refresh')}</Button>
            <Button onClick={() => openCreate()} icon={<PlusIcon />}>{t('remoteRuleSets.add_supplement')}</Button>
          </>
        }
      />

      {error != null && <ErrorNotice error={error} className={pageStyles.errorBanner} />}

      <section className={styles.foundationPanel}>
        <div>
          <div className={styles.foundationTitle}>{t('remoteRuleSets.foundation_title')}</div>
          <div className={styles.foundationMeta}>{t('remoteRuleSets.foundation_meta')}</div>
        </div>
        <div className={styles.foundationRows}>
          {[
            { labelKey: 'groups.rule_foundation', names: RULE_TARGET_FOUNDATION_GROUP_NAMES },
            { labelKey: 'groups.node_outlets', names: GLOBAL_NODE_OUTLET_GROUP_NAMES },
          ].map(row => (
            <div key={row.labelKey} className={styles.foundationRow}>
              <span className={styles.foundationLabel}>{t(row.labelKey)}</span>
              <div className={styles.foundationBadges}>
                {row.names.map(name => <Badge key={name} variant="default">{name}</Badge>)}
              </div>
            </div>
          ))}
        </div>
      </section>

      {loading && sets.length === 0 ? (
        <div className={pageStyles.loading}>{t('common.loading')}</div>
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
            <SelectField
              id="rule-set-compatibility-target"
              label={t('remoteRuleSets.compatibility_target')}
              value={compatibilityTarget}
              onChange={e => { setCompatibilityTarget(e.target.value as ExportFormat | ''); setCompatibilityMode('all') }}
            >
              <option value="">{t('remoteRuleSets.compatibility_target_all')}</option>
              {FULL_CONFIG_EXPORT_FORMATS.map(format => <option key={format} value={format}>{t(`export.formats.${format}`)}</option>)}
            </SelectField>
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
            <div className={styles.toolbarSummary} aria-live="polite">
              <div className={styles.searchSummary}>
                {listFilterActive
                  ? t('remoteRuleSets.search_results', { setCount: visibleSetCount, strategyCount: visibleSections.length })
                  : t('remoteRuleSets.browse_hint')}
              </div>
              {compatibilityTarget && (
                <div className={styles.compatibilityFilters} aria-label={t('remoteRuleSets.compatibility_filter_label')}>
                  {(['all', 'direct', 'converted', 'unsupported'] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      className={`${styles.compatibilityFilter} ${compatibilityMode === mode ? styles.compatibilityFilterActive : ''}`}
                      aria-pressed={compatibilityMode === mode}
                      disabled={mode !== 'all' && compatibilityCounts[mode] === 0}
                      onClick={() => setCompatibilityMode(mode)}
                    >
                      {t(`remoteRuleSets.compatibility_${mode}`, {
                        count: mode === 'all'
                          ? compatibilityCounts.direct + compatibilityCounts.converted + compatibilityCounts.unsupported
                          : compatibilityCounts[mode],
                      })}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {visibleSections.length === 0 ? (
            <EmptyState
              title={t('remoteRuleSets.no_search_results')}
              description={t(compatibilityFilterActive ? 'remoteRuleSets.no_compatibility_results_help' : 'remoteRuleSets.no_search_results_help')}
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
                      const overrideCount = Object.keys(set.sourceOverrides).length
                      const editable = canEditRemoteRuleSet(set)
                      const automaticallyUnused = !editable && (!section.targetEnabled || isSystemDisabledRemoteRuleSet(set.notes))
                      const effective = section.targetEnabled && set.enabled && !automaticallyUnused
                      const notes = visibleRemoteRuleSetNotes(set.notes)
                      return (
                        <Card key={set.id} className={`${styles.card} ${effective ? '' : styles.cardInactive}`}>
                          <div className={styles.cardHeader}>
                            {automaticallyUnused ? (
                              <Badge variant="default">{t('remoteRuleSets.automatically_unused')}</Badge>
                            ) : (
                              <EnabledSwitch
                                checked={set.enabled}
                                aria-label={set.name}
                                loading={togglingIds.has(set.id)}
                                onClick={() => void handleToggle(set, section.targetEnabled)}
                                disabled={!section.targetEnabled && !set.enabled}
                              />
                            )}
                            <div className={styles.cardTitle}>{set.name}</div>
                          </div>
                          <div className={styles.meta}>
                            <Badge variant="info">{ruleSetBadgeLabel(set, t)}</Badge>
                            <Badge variant="default">{ruleSetBehaviorLabel(set.behavior, t)}</Badge>
                            <Badge variant="default">{set.updateInterval}h</Badge>
                            {set.sourceId && !set.sourceMissing && <Badge variant="success">{t('remoteRuleSets.subscription_linked')}</Badge>}
                            {set.sourceMissing && <Badge variant="warning">{t('remoteRuleSets.subscription_missing')}</Badge>}
                            {overrideCount > 0 && <Badge variant="success">{t('remoteRuleSets.source_override_badge', { count: overrideCount })}</Badge>}
                            {compatibilityTarget && <CompatibilityBadge mode={getRemoteRuleSetCompatibilityMode(compatibilityTarget, set)} />}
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
                          <div className={styles.cardActions}>
                            {editable ? (
                              <>
                                <IconActionButton action="edit" onClick={() => openEdit(set)} />
                                <IconActionButton action="delete" aria-label={`${t('common.delete')}: ${set.name}`} onClick={() => void handleDelete(set)} />
                              </>
                            ) : (
                              <>
                                {!automaticallyUnused && (
                                  <Button variant="ghost" size="sm" onClick={() => openTargetOverride(set)}>{t('remoteRuleSets.change_target')}</Button>
                                )}
                                <Button variant="ghost" size="sm" onClick={() => openEdit(set, undefined, true)}>{t('remoteRuleSets.configure_native_sources')}</Button>
                                <Badge variant="default">{t('remoteRuleSets.system_managed')}</Badge>
                              </>
                            )}
                          </div>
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
        onClose={closeTargetOverride}
        onSave={saveTargetOverride}
        saving={savingTargetOverride}
        title={t('remoteRuleSets.target_override_title', { name: targetOverrideSet?.name ?? '' })}
      >
        <FormError error={targetOverrideError} />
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
        title={editingManagedSet
          ? t('remoteRuleSets.configure_managed_sources_title', { name: editingSet?.name ?? '' })
          : editingSet ? t('remoteRuleSets.edit_supplement') : t('remoteRuleSets.add_supplement')}
      >
        <FormError error={typeof modal.error === 'string' ? modal.error : null} />
        {!editingSet && (
          <div className={styles.presetSection}>
            <SelectField
              id="remote-rule-set-preset"
              label={t('remoteRuleSets.source_selection_label')}
              hint={t('remoteRuleSets.preset_help')}
              value={selectedSourceId ? `source:${selectedSourceId}` : selectedCatalogItemKey}
              onChange={e => void handleSourceOptionChange(e.target.value)}
            >
              <option value="">{t('remoteRuleSets.manual_url_option')}</option>
              {sources.length > 0 && (
                <optgroup label={t('remoteRuleSets.subscription_sources')}>
                  {sources.map(source => <option key={source.id} value={`source:${source.id}`}>{source.name}</option>)}
                </optgroup>
              )}
              {catalogLoading && <option disabled>{t('common.loading')}</option>}
              {quixoticCatalog && (
                <optgroup label="QuixoticHeart">
                  {quixoticCatalog.items.map(item => (
                    <option key={item.id} value={`catalog:${encodeURIComponent(item.id)}`}>{item.name}</option>
                  ))}
                </optgroup>
              )}
            </SelectField>
            <FormError error={catalogError ? `${t('remoteRuleSets.quixotic_load_error')}: ${catalogError}` : null} />
            {selectedSourceId && (
              <div>
                <SelectField
                  id="remote-rule-set-source-candidate"
                  label={t('remoteRuleSets.subscription_rule_set')}
                  value={form.sourceRuleSetKey ?? ''}
                  disabled={loadingSourceCandidates}
                  onChange={e => applySourceCandidate(e.target.value)}
                >
                  <option value="">{t(loadingSourceCandidates ? 'common.loading' : 'remoteRuleSets.select_subscription_rule_set')}</option>
                  {sourceCandidates.map(candidate => {
                    const alreadyAdded = sets.some(s => s.sourceId === selectedSourceId && s.sourceRuleSetKey === candidate.key)
                    return (
                      <option key={candidate.key} value={candidate.key} disabled={alreadyAdded}>
                        {candidate.name} · {candidate.upstreamTarget ?? t('remoteRuleSets.unreferenced')}
                        {alreadyAdded ? ` · ${t('remoteRuleSets.already_added')}` : ''}
                      </option>
                    )
                  })}
                </SelectField>
                <FormError error={sourceCandidateError} />
                {!loadingSourceCandidates && !sourceCandidateError && sourceCandidates.length === 0 && (
                  <div className={formFieldStyles.helperText}>{t('remoteRuleSets.no_subscription_rule_sets')}</div>
                )}
              </div>
            )}
          </div>
        )}
        {editingManagedSet ? (
          <div className={styles.managedSourceNotice}>
            <strong>{form.name}</strong>
            <span>{t('remoteRuleSets.managed_sources_help')}</span>
          </div>
        ) : (
          <Input label={t('common.name')} value={form.name} onChange={e => modal.setField('name', e.target.value)} />
        )}
        {formPresetId || formSourceLinked ? (
          <div>
            <label className={formFieldStyles.label}>{t('remoteRuleSets.source_label')}</label>
            <div className={formFieldStyles.helperText}>
              {formPresetId
                ? t(editingManagedSet ? 'remoteRuleSets.managed_preset_source_help' : 'remoteRuleSets.preset_source_help', { presetId: formPresetId })
                : t('remoteRuleSets.subscription_source_linked', {
                    source: sources.find(s => s.id === form.sourceId)?.name ?? form.sourceId,
                    ruleSet: form.sourceRuleSetKey,
                  })}
            </div>
          </div>
        ) : (
          <>
            <Input label="URL" value={form.url} onChange={e => handleDefaultSourceUrlChange(e.target.value)} />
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
          </>
        )}
        <details
          className={styles.sourceOverrides}
          open={sourceOverridesExpanded}
          onToggle={e => setSourceOverridesExpanded(e.currentTarget.open)}
        >
          <summary>{t('remoteRuleSets.source_overrides_title')}</summary>
          <div className={formFieldStyles.helperText}>{t('remoteRuleSets.source_overrides_help')}</div>
          <div className={styles.sourceOverrideBulkActions}>
            {discoverableSourceOverrides.length > 0 && (
              <Button variant="secondary" size="sm" onClick={handleDiscoverSourceOverrides}>
                {t('remoteRuleSets.source_override_discover', { count: discoverableSourceOverrides.length })}
              </Button>
            )}
            {Object.keys(autoDiscoveredSourceOverrides).length > 0 && (
              <span className={styles.sourceOverrideDiscoveryNotice}>
                {t('remoteRuleSets.source_override_discovered', { count: Object.keys(autoDiscoveredSourceOverrides).length })}
              </span>
            )}
          </div>
          <div className={styles.sourceOverrideGrid}>
            {FULL_CONFIG_EXPORT_FORMATS.map(target => (
              <div className={styles.sourceOverrideField} key={target}>
                <Input
                  label={t('remoteRuleSets.source_override_label', { client: t(`export.formats.${target}`) })}
                  type="url"
                  placeholder={t('remoteRuleSets.source_override_placeholder')}
                  value={form.sourceOverrides[target] ?? ''}
                  autoFocus={sourceOverrideFocusTarget === target}
                  onChange={e => handleSourceOverrideChange(target, e.target.value)}
                />
              </div>
            ))}
          </div>
        </details>

        {!editingManagedSet && (
          <>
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
            {!formSourceLinked && (
              <Input label={t('remoteRuleSets.update_interval')} type="number" min="1" value={form.updateInterval} onChange={e => modal.setField('updateInterval', Number(e.target.value))} />
            )}
            <Input label={t('common.notes')} value={form.notes ?? ''} onChange={e => modal.setField('notes', e.target.value)} />
            <CheckboxField label={t('common.enabled')} checked={form.enabled} onChange={e => modal.setField('enabled', e.target.checked)} />
          </>
        )}
      </FormModal>
    </div>
  )
}

function CompatibilityBadge({ mode }: { mode: Exclude<CompatibilityMode, 'all'> }) {
  const { t } = useTranslation()
  const variant = mode === 'direct' ? 'success' : mode === 'converted' ? 'info' : 'error'
  return <Badge variant={variant}>{t(`remoteRuleSets.preview_mode_${mode}`)}</Badge>
}

const isSourceOverrideTarget = (value: string | null): value is RemoteRuleSetSourceOverrideTarget =>
  value !== null && FULL_CONFIG_EXPORT_FORMATS.some(target => target === value)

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

function countCompatibilityModes<T extends { sets: RemoteRuleSet[] }>(sections: T[], target: ExportFormat | '') {
  const counts = { direct: 0, converted: 0, unsupported: 0 }
  if (!target) return counts
  for (const section of sections) {
    for (const set of section.sets) counts[getRemoteRuleSetCompatibilityMode(target, set)] += 1
  }
  return counts
}

function filterSectionsByCompatibility<T extends { sets: RemoteRuleSet[] }>(sections: T[], target: ExportFormat | '', mode: CompatibilityMode): T[] {
  if (!target || mode === 'all') return sections
  return sections.flatMap(section => {
    const matchingSets = section.sets.filter(set => getRemoteRuleSetCompatibilityMode(target, set) === mode)
    return matchingSets.length > 0 ? [{ ...section, sets: matchingSets }] : []
  })
}
