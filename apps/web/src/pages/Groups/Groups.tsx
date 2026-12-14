import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Card } from '@/components/ui/Card/Card'
import { Badge } from '@/components/ui/Badge/Badge'
import { FormModal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { ListSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { CheckboxField, formFieldStyles, SelectField } from '@/components/ui/FormFields/FormFields'
import { PlusIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { isCustomBusinessRoutingGroup, isVisibleBusinessRoutingGroup } from '@/core/groups/policy-group-categories'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { api } from '@/lib/api'
import { useGroupsStore } from '@/store/groups.store'
import { useSettingsStore } from '@/store/settings.store'
import { toast } from '@/store/toast.store'
import {
  ALL_ROUTING_POLICY_SCENARIO_IDS,
  DEFAULT_HEALTH_CHECK,
  DEFAULT_ROUTING_POLICY_SCENARIOS,
  ROUTING_POLICY_SCENARIOS,
} from '@uni-conf/shared'
import type {
  AppSettingsPatch,
  GroupType,
  ProxyGroup,
  RemoteRuleSet,
  RoutingPolicyScenarioId,
  UnmatchedTrafficPolicy,
} from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import styles from './Groups.module.css'

type GroupForm = Omit<ProxyGroup, 'id' | 'createdAt' | 'updatedAt'>

const USER_GROUP_TYPES: GroupType[] = ['select', 'url-test', 'fallback', 'load-balance']
const GROUP_TYPE_COLORS: Record<string, 'purple' | 'info' | 'success' | 'warning' | 'error' | 'default'> = {
  select: 'purple',
  'url-test': 'info',
  fallback: 'warning',
  'load-balance': 'success',
  direct: 'default',
  reject: 'error',
}
const GROUP_TYPE_KEYS: Record<string, string> = {
  select: 'groups.type_select',
  'url-test': 'groups.type_url_test',
  fallback: 'groups.type_fallback',
  'load-balance': 'groups.type_load_balance',
  direct: 'groups.type_direct',
  reject: 'groups.type_reject',
}

function createEmptyForm(order = 0): GroupForm {
  return {
    name: '',
    type: 'select',
    collectionIds: [],
    groupIds: [],
    builtins: [],
    testUrl: DEFAULT_HEALTH_CHECK.testUrl,
    interval: DEFAULT_HEALTH_CHECK.interval,
    tolerance: DEFAULT_HEALTH_CHECK.tolerance,
    lazy: DEFAULT_HEALTH_CHECK.lazy,
    enabled: true,
    order,
    isBuiltin: false,
  }
}

export function Groups() {
  const { t } = useTranslation()
  const confirmAction = useConfirmDialog()
  const { groups, loading, error: loadError, fetchGroups, addGroup, updateGroup, deleteGroup, reorderGroups } = useGroupsStore()
  const applySettings = useSettingsStore(state => state.applySettings)
  const modal = useFormModal<GroupForm, ProxyGroup>(createEmptyForm)
  const rowAction = useRowAction()
  const [reordering, setReordering] = useState(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [activeScenarios, setActiveScenarios] = useState<RoutingPolicyScenarioId[]>([...DEFAULT_ROUTING_POLICY_SCENARIOS])
  const [unmatchedTrafficPolicy, setUnmatchedTrafficPolicy] = useState<UnmatchedTrafficPolicy>('proxy')
  const [outletPreferences, setOutletPreferences] = useState<Record<string, string>>({})
  const [remoteRuleSets, setRemoteRuleSets] = useState<RemoteRuleSet[]>([])
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [savingPreferenceId, setSavingPreferenceId] = useState<string | null>(null)

  const loadRuleSets = useCallback(() => {
    void api.remoteRuleSets.list()
      .then(sets => setRemoteRuleSets(sets))
      .catch(() => {})
  }, [])

  useEffect(() => {
    void fetchGroups()
    loadRuleSets()
    void api.settings.get()
      .then(settings => {
        applySettings(settings)
        setActiveScenarios(settings.routingPolicyScenarios)
        setUnmatchedTrafficPolicy(settings.unmatchedTrafficPolicy)
        setOutletPreferences(settings.routingOutletPreferences ?? {})
        setSettingsLoaded(true)
      })
      .catch(error => {
        toast.error(error)
        setSettingsLoaded(true)
      })
  }, [applySettings, fetchGroups, loadRuleSets])

  useEffect(() => {
    if (loadError != null && groups.length > 0) toast.error(loadError)
  }, [loadError, groups.length])

  const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups])
  const visibleGroups = useMemo(() => groups.filter(isVisibleBusinessRoutingGroup), [groups])
  const customRoutingGroups = useMemo(() => visibleGroups.filter(isCustomBusinessRoutingGroup), [visibleGroups])
  const editableGroups = useMemo(() => groups.filter(group => !group.isBuiltin), [groups])
  const activeScenarioIds = useMemo(() => new Set(activeScenarios), [activeScenarios])
  const ruleSetCountByGroupId = useMemo(() => {
    const counts = new Map<string, number>()
    for (const set of remoteRuleSets) {
      const targetId = set.targetOverrideGroupId || set.targetGroupId
      if (!targetId) continue
      counts.set(targetId, (counts.get(targetId) ?? 0) + 1)
    }
    return counts
  }, [remoteRuleSets])
  const modeBaseGroupId = unmatchedTrafficPolicy === 'direct' ? 'builtin-proxy' : 'builtin-direct'
  const modeTargetGroupId = useMemo(
    () => groups.find(group => group.id === modeBaseGroupId || group.id.endsWith(`:${modeBaseGroupId}`))?.id ?? modeBaseGroupId,
    [groups, modeBaseGroupId],
  )
  const modeRuleSetCount = useMemo(
    () => remoteRuleSets.filter(set => set.enabled && (set.targetOverrideGroupId || set.targetGroupId) === modeTargetGroupId).length,
    [modeTargetGroupId, remoteRuleSets],
  )

  const { openEdit: openModalEdit } = modal
  const openEdit = useCallback((group: ProxyGroup) => {
    openModalEdit(group, {
      name: group.name,
      type: group.type,
      collectionIds: group.collectionIds,
      groupIds: group.groupIds,
      builtins: group.builtins,
      testUrl: group.testUrl ?? DEFAULT_HEALTH_CHECK.testUrl,
      interval: group.interval ?? DEFAULT_HEALTH_CHECK.interval,
      tolerance: group.tolerance ?? DEFAULT_HEALTH_CHECK.tolerance,
      lazy: group.lazy ?? DEFAULT_HEALTH_CHECK.lazy,
      enabled: group.enabled,
      order: group.order,
      isBuiltin: group.isBuiltin,
    })
  }, [openModalEdit])

  useRequestedEdit(editableGroups, openEdit, undefined, loading)

  const handleSave = async () => {
    const isSelect = modal.form.type === 'select'
    const payload: GroupForm = {
      ...modal.form,
      name: modal.form.name.trim(),
      collectionIds: [],
      groupIds: [],
      builtins: [],
      testUrl: isSelect ? undefined : modal.form.testUrl?.trim() || undefined,
      interval: isSelect ? undefined : Number(modal.form.interval) || DEFAULT_HEALTH_CHECK.interval,
      tolerance: isSelect ? undefined : Number(modal.form.tolerance) || DEFAULT_HEALTH_CHECK.tolerance,
      lazy: isSelect ? undefined : modal.form.lazy,
    }
    if (!payload.name) {
      modal.setError(t('groups.name_required'))
      return
    }
    modal.setSaving(true)
    modal.setError(null)
    try {
      if (modal.editing) await updateGroup(modal.editing.id, payload)
      else await addGroup(payload)
      modal.setOpen(false)
      modal.setEditing(null)
      modal.setForm(createEmptyForm(visibleGroups.length))
    } catch (error) {
      modal.setError(error)
    } finally {
      modal.setSaving(false)
    }
  }

  const handleDelete = async (group: ProxyGroup) => {
    if (!(await confirmAction({
      description: t('groups.delete_confirm'),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await rowAction.run(`delete:${group.id}`, () => deleteGroup(group.id))
  }

  const updateRoutingSettings = async (patch: AppSettingsPatch) => {
    if (!settingsLoaded || savingTemplate) return
    setSavingTemplate(true)
    try {
      const updated = await api.settings.update(patch)
      applySettings(updated)
      setActiveScenarios(updated.routingPolicyScenarios)
      setUnmatchedTrafficPolicy(updated.unmatchedTrafficPolicy)
      setOutletPreferences(updated.routingOutletPreferences ?? {})
      await fetchGroups()
      loadRuleSets()
    } catch (error) {
      toast.error(error)
    } finally {
      setSavingTemplate(false)
    }
  }

  const toggleScenario = (scenarioId: RoutingPolicyScenarioId) => {
    const nextIds = ALL_ROUTING_POLICY_SCENARIO_IDS.filter(id =>
      id === scenarioId ? !activeScenarioIds.has(id) : activeScenarioIds.has(id),
    )
    void updateRoutingSettings({ routingPolicyScenarios: nextIds })
  }

  const handleOutletPreference = async (group: ProxyGroup, preferredOutletRef: string) => {
    if (!settingsLoaded || savingPreferenceId !== null || savingTemplate) return
    const nextPreferences = { ...outletPreferences }
    if (preferredOutletRef) nextPreferences[group.id] = preferredOutletRef
    else delete nextPreferences[group.id]
    setSavingPreferenceId(group.id)
    try {
      const updated = await api.settings.update({ routingOutletPreferences: nextPreferences })
      applySettings(updated)
      setOutletPreferences(updated.routingOutletPreferences ?? {})
      await fetchGroups()
      loadRuleSets()
    } catch (error) {
      toast.error(error)
    } finally {
      setSavingPreferenceId(null)
    }
  }

  const moveCustomGroup = async (groupId: string, direction: -1 | 1) => {
    const index = customRoutingGroups.findIndex(group => group.id === groupId)
    const target = index + direction
    if (target < 0 || target >= customRoutingGroups.length) return
    const orderedCustom = [...customRoutingGroups]
    const [item] = orderedCustom.splice(index, 1)
    if (!item) return
    orderedCustom.splice(target, 0, item)
    const customIds = new Set(customRoutingGroups.map(group => group.id))
    const ordered = groups.map(group => (customIds.has(group.id) ? orderedCustom.shift()! : group))
    setReordering(true)
    try {
      await reorderGroups(ordered.map(group => group.id))
    } catch (error) {
      toast.error(error)
    } finally {
      setReordering(false)
    }
  }

  const typeLabel = (type: string) => (GROUP_TYPE_KEYS[type] ? t(GROUP_TYPE_KEYS[type]) : type)
  const getGroupName = (id: string | undefined) => (id ? (groupById.get(id)?.name ?? id) : 'N/A')
  const getOutletRef = (id: string) => groupById.get(id)?.outletRef ?? `group:${id}`
  const controlsDisabled = !settingsLoaded || savingTemplate

  const scenarioShortcuts: Array<{ labelKey: string; active: boolean; ids: RoutingPolicyScenarioId[] }> = [
    { labelKey: 'groups.shortcut_basic', active: activeScenarios.length === 0, ids: [] },
    {
      labelKey: 'groups.shortcut_recommended',
      active: activeScenarios.length === DEFAULT_ROUTING_POLICY_SCENARIOS.length
        && activeScenarios.every(id => DEFAULT_ROUTING_POLICY_SCENARIOS.includes(id)),
      ids: [...DEFAULT_ROUTING_POLICY_SCENARIOS],
    },
    {
      labelKey: 'groups.shortcut_all',
      active: activeScenarios.length === ALL_ROUTING_POLICY_SCENARIO_IDS.length,
      ids: [...ALL_ROUTING_POLICY_SCENARIO_IDS],
    },
  ]

  const openCreateModal = () => modal.openCreate(createEmptyForm(visibleGroups.length))

  return (
    <div className={pageStyles.page}>
      <PageHeader
        title={t('groups.title')}
        actions={<Button onClick={openCreateModal} icon={<PlusIcon />}>{t('groups.new')}</Button>}
      />

      <section className={styles.basePolicyBar}>
        <div className={styles.basePolicyCopy}>
          <div className={styles.templateTitle}>{t('groups.base_policy_title')}</div>
          <div className={styles.basePolicyMeta}>
            <span>{t(`groups.base_policy_${unmatchedTrafficPolicy}_desc`)}</span>
            {modeRuleSetCount > 0 && (
              <Link
                className={styles.ruleSetLink}
                to={`/rules?tab=sets&group=${encodeURIComponent(modeTargetGroupId)}`}
              >
                {t(`groups.base_policy_${unmatchedTrafficPolicy}_list`, { count: modeRuleSetCount })}
              </Link>
            )}
          </div>
        </div>
        <div className={styles.basePolicyToggle} role="group" aria-label={t('groups.base_policy_title')}>
          {(['proxy', 'direct'] as const).map(policy => (
            <button
              key={policy}
              type="button"
              className={`${styles.basePolicyOption} ${unmatchedTrafficPolicy === policy ? styles.basePolicyOptionActive : ''}`}
              aria-pressed={unmatchedTrafficPolicy === policy}
              onClick={() => {
                if (policy === unmatchedTrafficPolicy) return
                void updateRoutingSettings({ unmatchedTrafficPolicy: policy })
              }}
              disabled={controlsDisabled}
            >
              {t(`groups.base_policy_${policy}_name`)}
            </button>
          ))}
        </div>
      </section>

      <section className={styles.templatePanel}>
        <div className={styles.templateHeader}>
          <div>
            <div className={styles.templateTitle}>{t('groups.template_title')}</div>
            <div className={styles.templateMeta}>{t('groups.template_meta')}</div>
          </div>
          <div className={styles.scenarioShortcuts}>
            {scenarioShortcuts.map(shortcut => (
              <button
                key={shortcut.labelKey}
                type="button"
                className={shortcut.active ? styles.scenarioShortcutActive : ''}
                onClick={() => {
                  if (shortcut.active) return
                  void updateRoutingSettings({ routingPolicyScenarios: shortcut.ids })
                }}
                disabled={controlsDisabled}
              >
                {t(shortcut.labelKey)}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.templateGrid}>
          {ROUTING_POLICY_SCENARIOS.map(scenario => {
            const active = activeScenarioIds.has(scenario.id)
            const keySlug = scenario.id.replaceAll('-', '_')
            return (
              <button
                key={scenario.id}
                type="button"
                className={`${styles.templateItem} ${active ? styles.templateItemActive : ''}`}
                aria-pressed={active}
                onClick={() => toggleScenario(scenario.id)}
                disabled={controlsDisabled}
              >
                <div className={styles.templateItemTop}>
                  <span className={styles.templateName}>{t(`groups.scenario_${keySlug}_name`)}</span>
                  <Badge variant={active ? 'success' : 'default'}>
                    {t(active ? 'groups.selected' : 'groups.optional')}
                  </Badge>
                </div>
                <div className={styles.templateDesc}>{t(`groups.scenario_${keySlug}_desc`)}</div>
                <div className={styles.templateMembers}>
                  {t('groups.business_groups')}: {scenario.groupNames.join(' / ')}
                </div>
              </button>
            )
          })}
        </div>
      </section>

      <div className={styles.sectionToolbar}>
        <div className={styles.templateTitle}>{t('groups.business_groups')}</div>
      </div>

      {loading && groups.length === 0 ? (
        <ListSkeleton count={4} />
      ) : loadError != null && groups.length === 0 ? (
        <LoadErrorState error={loadError} onRetry={() => void fetchGroups()} />
      ) : (
        <div className={styles.list} role={visibleGroups.length > 0 ? 'list' : undefined}>
          {visibleGroups.map(group => {
            const customIndex = customRoutingGroups.findIndex(item => item.id === group.id)
            const toggling = rowAction.isBusy(`toggle:${group.id}`)
            const deleting = rowAction.isBusy(`delete:${group.id}`)
            const rowBusy = toggling || deleting
            const ruleSetCount = ruleSetCountByGroupId.get(group.id) ?? 0
            return (
              <Card key={group.id} className={styles.groupCard} role="listitem">
                <div className={styles.cardMain}>
                  <div className={styles.cardTop}>
                    <div className={styles.groupName}>{group.name}</div>
                    {ruleSetCount > 0 && (
                      <Link
                        className={styles.ruleSetLink}
                        to={`/rules?tab=sets&group=${encodeURIComponent(group.id)}`}
                      >
                        {t('groups.effective_rule_set_count', { count: ruleSetCount })}
                      </Link>
                    )}
                  </div>
                  <div className={styles.groupMeta}>
                    <Badge variant={GROUP_TYPE_COLORS[group.type] ?? 'default'}>{typeLabel(group.type)}</Badge>
                    {group.isBuiltin && <Badge variant="default">{t('groups.builtin_label')}</Badge>}
                    {group.groupIds.length > 0 && (
                      <label className={styles.preferenceInline}>
                        <span>{t('groups.default_outlet')}</span>
                        <select
                          className={styles.preferenceSelect}
                          value={outletPreferences[group.id] ?? ''}
                          onChange={event => void handleOutletPreference(group, event.target.value)}
                          disabled={!settingsLoaded || savingPreferenceId !== null || savingTemplate}
                        >
                          <option value="">{t('groups.system_recommended', { outlet: getGroupName(group.groupIds[0]) })}</option>
                          {group.groupIds.map(id => (
                            <option key={id} value={getOutletRef(id)}>{getGroupName(id)}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                </div>
                {!group.isBuiltin && (
                  <div className={styles.cardFooter}>
                    <div className={styles.orderControls}>
                      <IconActionButton action="move_up" disabled={reordering || customIndex <= 0} onClick={() => void moveCustomGroup(group.id, -1)} title={t('common.move_up')} />
                      <IconActionButton
                        action="move_down"
                        disabled={reordering || customIndex < 0 || customIndex === customRoutingGroups.length - 1}
                        onClick={() => void moveCustomGroup(group.id, 1)}
                        title={t('common.move_down')}
                      />
                    </div>
                    <div className={styles.cardActions}>
                      <EnabledSwitch
                        checked={group.enabled}
                        aria-label={group.name}
                        loading={toggling}
                        disabled={rowBusy}
                        onClick={() => void rowAction.run(`toggle:${group.id}`, () => updateGroup(group.id, { enabled: !group.enabled }))}
                      />
                      <IconActionButton action="edit" disabled={rowBusy} onClick={() => openEdit(group)} />
                      <IconActionButton
                        action="delete"
                        loading={deleting}
                        disabled={rowBusy}
                        aria-label={t('groups.delete_group', { name: group.name })}
                        onClick={() => void handleDelete(group)}
                      />
                    </div>
                  </div>
                )}
              </Card>
            )
          })}
          {visibleGroups.length === 0 && (
            <div className={styles.emptyGridItem}>
              <EmptyState title={t('groups.empty_title')} description={t('groups.empty_description')} action={{ label: t('groups.new'), onClick: openCreateModal }} />
            </div>
          )}
        </div>
      )}

      <FormModal
        open={modal.open}
        dirty={modal.dirty}
        onClose={modal.close}
        onSave={handleSave}
        saving={modal.saving}
        title={modal.editing ? t('common.edit') : t('groups.new')}
        size="lg"
      >
        {modal.error != null && <ErrorNotice error={modal.error} />}
        <div className={styles.formGrid}>
          <Input label={t('common.name')} value={modal.form.name} onChange={e => modal.setField('name', e.target.value)} placeholder="My Proxy Group" />
          <SelectField
            id="policy-group-type"
            label={t('common.type')}
            value={modal.form.type}
            onChange={e => modal.setField('type', e.target.value as GroupType)}
            options={USER_GROUP_TYPES.map(type => ({ value: type, label: typeLabel(type) }))}
          />
          {modal.form.type !== 'select' && (
            <>
              <Input label={t('groups.test_url')} value={modal.form.testUrl ?? ''} onChange={e => modal.setField('testUrl', e.target.value)} />
              <Input label={t('groups.interval')} type="number" min="1" value={modal.form.interval ?? DEFAULT_HEALTH_CHECK.interval} onChange={e => modal.setField('interval', Number(e.target.value))} />
              <Input label={t('groups.tolerance')} type="number" min="0" value={modal.form.tolerance ?? DEFAULT_HEALTH_CHECK.tolerance} onChange={e => modal.setField('tolerance', Number(e.target.value))} />
            </>
          )}
        </div>

        <div className={styles.toggleGrid}>
          <CheckboxField label={t('common.enabled')} checked={modal.form.enabled} onChange={e => modal.setField('enabled', e.target.checked)} />
          {modal.form.type !== 'select' && (
            <CheckboxField label={t('groups.lazy')} checked={modal.form.lazy ?? DEFAULT_HEALTH_CHECK.lazy} onChange={e => modal.setField('lazy', e.target.checked)} />
          )}
        </div>

        <p className={formFieldStyles.helperText}>{t('groups.auto_members_text')}</p>
      </FormModal>
    </div>
  )
}
