import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Card } from '@/components/ui/Card/Card'
import { Badge } from '@/components/ui/Badge/Badge'
import { FormModal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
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
import {
  ALL_ROUTING_POLICY_SCENARIO_IDS,
  DEFAULT_HEALTH_CHECK,
  DEFAULT_ROUTING_POLICY_SCENARIOS,
  GLOBAL_NODE_OUTLET_GROUP_IDS,
  GLOBAL_NODE_OUTLET_GROUP_NAMES,
  ROUTING_POLICY_SCENARIOS,
  RULE_TARGET_FOUNDATION_GROUP_IDS,
  RULE_TARGET_FOUNDATION_GROUP_NAMES,
  isWorkspaceEntityId,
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
const FOUNDATION_GROUP_DESC_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['builtin-proxy', 'groups.foundation_proxy_desc'],
  ['builtin-direct', 'groups.foundation_direct_desc'],
  ['builtin-reject', 'groups.foundation_reject_desc'],
  ['builtin-all-nodes', 'groups.foundation_all_nodes_desc'],
  ['builtin-node-select', 'groups.foundation_node_select_desc'],
  ['builtin-auto-select', 'groups.foundation_auto_select_desc'],
  ['builtin-fallback-select', 'groups.foundation_fallback_desc'],
]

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
  const [activeScenarios, setActiveScenarios] = useState<RoutingPolicyScenarioId[]>([...DEFAULT_ROUTING_POLICY_SCENARIOS])
  const [unmatchedTrafficPolicy, setUnmatchedTrafficPolicy] = useState<UnmatchedTrafficPolicy>('proxy')
  const [ruleSets, setRuleSets] = useState<RemoteRuleSet[]>([])
  const [outletPreferences, setOutletPreferences] = useState<Record<string, string>>({})
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [savingPreferenceId, setSavingPreferenceId] = useState<string | null>(null)

  useEffect(() => {
    void fetchGroups()
    void api.settings.get()
      .then(settings => {
        setActiveScenarios(settings.routingPolicyScenarios)
        setUnmatchedTrafficPolicy(settings.unmatchedTrafficPolicy)
        setOutletPreferences(settings.routingOutletPreferences ?? {})
      })
      .catch(rowAction.setError)
    void api.remoteRuleSets.list().then(setRuleSets).catch(rowAction.setError)
  }, [fetchGroups, rowAction.setError])

  const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups])
  const groupByName = useMemo(() => new Map(groups.map(g => [g.name, g])), [groups])
  const visibleGroups = useMemo(() => groups.filter(isVisibleBusinessRoutingGroup), [groups])
  const customRoutingGroups = useMemo(() => visibleGroups.filter(isCustomBusinessRoutingGroup), [visibleGroups])
  const foundationSections = useMemo(
    () => [
      {
        title: t('groups.foundation_rule_targets'),
        description: t('groups.foundation_rule_targets_desc'),
        groups: RULE_TARGET_FOUNDATION_GROUP_IDS.map(id => groupById.get(id)).filter((g): g is ProxyGroup => Boolean(g)),
      },
      {
        title: t('groups.global_node_outlets'),
        description: t('groups.global_node_outlets_desc'),
        groups: GLOBAL_NODE_OUTLET_GROUP_IDS.map(id => groupById.get(id)).filter((g): g is ProxyGroup => Boolean(g)),
      },
    ].filter(section => section.groups.length > 0),
    [groupById, t],
  )
  const activeScenarioIds = useMemo(() => new Set(activeScenarios), [activeScenarios])
  const activeBusinessGroupNames = useMemo(
    () => Array.from(new Set(
      ROUTING_POLICY_SCENARIOS.filter(s => activeScenarioIds.has(s.id)).flatMap(s => s.groupNames),
    )),
    [activeScenarioIds],
  )
  const scenarioGroups = useMemo(
    () => activeBusinessGroupNames.map(name => ({ name, group: groupByName.get(name) })),
    [activeBusinessGroupNames, groupByName],
  )
  const effectivePolicyRows = useMemo(() => {
    const enabledGroupIds = new Set(groups.filter(g => g.enabled).map(g => g.id))
    const effectiveSets = ruleSets.filter(set => set.enabled && enabledGroupIds.has(set.targetGroupId))
    const targets = [
      ...RULE_TARGET_FOUNDATION_GROUP_IDS.map(id => groupById.get(id)),
      ...activeBusinessGroupNames.map(name => groupByName.get(name)),
    ].filter((g): g is ProxyGroup => Boolean(g))
    return targets
      .map(group => ({
        name: group.name,
        ruleSets: effectiveSets.filter(set => set.targetGroupId === group.id).map(set => set.name),
      }))
      .filter(row => row.ruleSets.length > 0)
  }, [activeBusinessGroupNames, groupById, groupByName, groups, ruleSets])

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

  useRequestedEdit(groups.filter(group => !group.isBuiltin), openEdit)

  const handleSave = async () => {
    const payload: GroupForm = {
      ...modal.form,
      name: modal.form.name.trim(),
      collectionIds: [],
      groupIds: [],
      builtins: [],
      testUrl: modal.form.testUrl?.trim() || undefined,
      interval: Number(modal.form.interval) || DEFAULT_HEALTH_CHECK.interval,
      tolerance: Number(modal.form.tolerance) || DEFAULT_HEALTH_CHECK.tolerance,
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
    setSavingTemplate(true)
    rowAction.setError(null)
    try {
      const updated = await api.settings.update(patch)
      applySettings(updated)
      setActiveScenarios(updated.routingPolicyScenarios)
      setUnmatchedTrafficPolicy(updated.unmatchedTrafficPolicy)
      setOutletPreferences(updated.routingOutletPreferences ?? {})
      await Promise.all([fetchGroups(), api.remoteRuleSets.list().then(setRuleSets)])
    } catch (error) {
      rowAction.setError(error)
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
    const nextPreferences = { ...outletPreferences }
    if (preferredOutletRef) nextPreferences[group.id] = preferredOutletRef
    else delete nextPreferences[group.id]
    setSavingPreferenceId(group.id)
    rowAction.setError(null)
    try {
      const updated = await api.settings.update({ routingOutletPreferences: nextPreferences })
      applySettings(updated)
      setOutletPreferences(updated.routingOutletPreferences ?? {})
      await fetchGroups()
    } catch (error) {
      rowAction.setError(error)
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
    rowAction.setError(null)
    try {
      await reorderGroups(ordered.map(group => group.id))
    } catch (error) {
      rowAction.setError(error)
    } finally {
      setReordering(false)
    }
  }

  const typeLabel = (type: string) => (GROUP_TYPE_KEYS[type] ? t(GROUP_TYPE_KEYS[type]) : type)
  const getGroupName = (id: string | undefined) => (id ? (groupById.get(id)?.name ?? id) : 'N/A')
  const getOutletRef = (id: string) => groupById.get(id)?.outletRef ?? `group:${id}`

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

  const summaryBadgeRows = [
    { labelKey: 'groups.fixed_rule_foundation', items: RULE_TARGET_FOUNDATION_GROUP_NAMES.map(name => ({ name, active: false })) },
    { labelKey: 'groups.fixed_node_outlets', items: GLOBAL_NODE_OUTLET_GROUP_NAMES.map(name => ({ name, active: false })) },
    {
      labelKey: 'groups.current_business_groups',
      items: scenarioGroups.length === 0
        ? [{ name: t('groups.no_extra_business_groups'), active: false }]
        : scenarioGroups.map(item => ({ name: item.name, active: Boolean(item.group?.enabled) })),
    },
  ]

  const openCreateModal = () => modal.openCreate(createEmptyForm(visibleGroups.length))

  return (
    <div className={pageStyles.page}>
      <PageHeader
        title={t('groups.title')}
        description={t('groups.description')}
        actions={<Button onClick={openCreateModal} icon={<PlusIcon />}>{t('groups.new')}</Button>}
      />
      {loadError != null && <ErrorNotice error={loadError} />}
      {rowAction.error != null && <ErrorNotice error={rowAction.error} />}

      <section className={styles.templatePanel}>
        <div className={styles.templateHeader}>
          <div>
            <div className={styles.templateTitle}>{t('groups.base_policy_title')}</div>
            <div className={styles.templateMeta}>{t('groups.base_policy_meta')}</div>
          </div>
        </div>
        <div className={styles.basePolicyGrid}>
          {(['proxy', 'direct'] as const).map(policy => (
            <button
              key={policy}
              type="button"
              className={`${styles.templateItem} ${unmatchedTrafficPolicy === policy ? styles.templateItemActive : ''}`}
              aria-pressed={unmatchedTrafficPolicy === policy}
              onClick={() => void updateRoutingSettings({ unmatchedTrafficPolicy: policy })}
              disabled={savingTemplate}
            >
              <div className={styles.templateItemTop}>
                <span className={styles.templateName}>{t(`groups.base_policy_${policy}_name`)}</span>
                {unmatchedTrafficPolicy === policy && <Badge variant="success">{t('common.current')}</Badge>}
              </div>
              <div className={styles.templateDesc}>{t(`groups.base_policy_${policy}_desc`)}</div>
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
                onClick={() => void updateRoutingSettings({ routingPolicyScenarios: shortcut.ids })}
                disabled={savingTemplate}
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
                disabled={savingTemplate}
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
        {summaryBadgeRows.map(row => (
          <div key={row.labelKey} className={styles.activeTemplateGroups}>
            <span className={styles.activeTemplateLabel}>{t(row.labelKey)}</span>
            {row.items.map(item => (
              <Badge key={item.name} variant={item.active ? 'purple' : 'default'}>{item.name}</Badge>
            ))}
          </div>
        ))}
      </section>

      <section className={styles.effectivePanel}>
        <div>
          <div className={styles.templateTitle}>{t('groups.effective_policy_title')}</div>
          <div className={styles.templateMeta}>{t('groups.effective_policy_meta')}</div>
        </div>
        <div className={styles.effectiveRows}>
          {effectivePolicyRows.map(row => (
            <details key={row.name} className={styles.effectiveRow}>
              <summary>
                <strong>{row.name}</strong>
                <span>{t('groups.effective_rule_set_count', { count: row.ruleSets.length })}</span>
              </summary>
              <div className={styles.effectiveRuleSets}>{row.ruleSets.join(' / ')}</div>
            </details>
          ))}
          <div className={styles.effectiveRowStatic}>
            <strong>{t('groups.unmatched_traffic')}</strong>
            <span>→ {unmatchedTrafficPolicy === 'proxy' ? 'PROXY' : 'DIRECT'}</span>
          </div>
        </div>
      </section>

      {foundationSections.length > 0 && (
        <details className={styles.foundationPanel}>
          <summary className={styles.foundationHeader}>
            <div>
              <div className={styles.foundationTitle}>{t('groups.foundation_title')}</div>
              <div className={styles.foundationMeta}>{t('groups.foundation_meta')}</div>
            </div>
            <span className={styles.foundationExpandHint}>{t('groups.foundation_expand_hint')}</span>
          </summary>
          <div className={styles.foundationBody}>
            {foundationSections.map(section => (
              <div key={section.title} className={styles.foundationSection}>
                <div className={styles.foundationSectionHeader}>
                  <div className={styles.foundationSectionTitle}>{section.title}</div>
                  <div className={styles.foundationSectionDesc}>{section.description}</div>
                </div>
                <div className={styles.foundationGrid}>
                  {section.groups.map(group => (
                    <div key={group.id} className={styles.foundationItem}>
                      <div className={styles.foundationItemTop}>
                        <span className={styles.foundationName}>{group.name}</span>
                        <Badge variant={GROUP_TYPE_COLORS[group.type] ?? 'default'}>{typeLabel(group.type)}</Badge>
                      </div>
                      <div className={styles.foundationSummary}>{describeFoundationGroup(group, t)}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {loading && visibleGroups.length === 0 ? (
        <div className={pageStyles.loading}>{t('common.loading')}</div>
      ) : (
        <div className={styles.list} role={visibleGroups.length > 0 ? 'list' : undefined}>
          {visibleGroups.map(group => {
            const customIndex = customRoutingGroups.findIndex(item => item.id === group.id)
            const rowBusy = rowAction.busyId === `toggle:${group.id}` || rowAction.busyId === `delete:${group.id}`
            return (
              <Card key={group.id} className={styles.groupCard} role="listitem">
                <div className={styles.cardMain}>
                  <div className={styles.cardTop}>
                    <div className={styles.groupName}>{group.name}</div>
                  </div>
                  <div className={styles.groupMeta}>
                    <Badge variant={GROUP_TYPE_COLORS[group.type] ?? 'default'}>{typeLabel(group.type)}</Badge>
                    {group.isBuiltin && <Badge variant="default">{t('groups.builtin_label')}</Badge>}
                    <Badge variant="purple">{t('groups.auto_outlet_candidates')}</Badge>
                    {group.groupIds.length > 0 && (
                      <label className={styles.preferenceInline}>
                        <span>{t('groups.default_outlet')}</span>
                        <select
                          className={styles.preferenceSelect}
                          value={outletPreferences[group.id] ?? ''}
                          onChange={event => void handleOutletPreference(group, event.target.value)}
                          disabled={savingPreferenceId === group.id}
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
                        loading={rowAction.busyId === `toggle:${group.id}`}
                        disabled={rowBusy}
                        onClick={() => void rowAction.run(`toggle:${group.id}`, () => updateGroup(group.id, { enabled: !group.enabled }))}
                      />
                      <IconActionButton action="edit" disabled={rowBusy} onClick={() => openEdit(group)} />
                      <IconActionButton
                        action="delete"
                        loading={rowAction.busyId === `delete:${group.id}`}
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
        {modal.error != null && <ErrorNotice error={modal.error} className={formFieldStyles.formError} />}
        <div className={styles.formGrid}>
          <Input label={t('common.name')} value={modal.form.name} onChange={e => modal.setField('name', e.target.value)} placeholder="My Proxy Group" />
          <SelectField
            id="policy-group-type"
            label={t('common.type')}
            value={modal.form.type}
            onChange={e => modal.setField('type', e.target.value as GroupType)}
            options={USER_GROUP_TYPES.map(type => ({ value: type, label: typeLabel(type) }))}
          />
          <Input label={t('groups.test_url')} value={modal.form.testUrl ?? ''} onChange={e => modal.setField('testUrl', e.target.value)} />
          <Input label={t('groups.interval')} type="number" min="1" value={modal.form.interval ?? DEFAULT_HEALTH_CHECK.interval} onChange={e => modal.setField('interval', Number(e.target.value))} />
          <Input label={t('groups.tolerance')} type="number" min="0" value={modal.form.tolerance ?? DEFAULT_HEALTH_CHECK.tolerance} onChange={e => modal.setField('tolerance', Number(e.target.value))} />
        </div>

        <div className={styles.toggleGrid}>
          <CheckboxField label={t('common.enabled')} checked={modal.form.enabled} onChange={e => modal.setField('enabled', e.target.checked)} />
          <CheckboxField label={t('groups.lazy')} checked={modal.form.lazy ?? DEFAULT_HEALTH_CHECK.lazy} onChange={e => modal.setField('lazy', e.target.checked)} />
        </div>

        <div className={styles.autoMembersInfo}>
          <div className={styles.autoMembersTitle}>{t('groups.auto_members_title')}</div>
          <div className={styles.autoMembersText}>{t('groups.auto_members_text')}</div>
        </div>
      </FormModal>
    </div>
  )
}

function describeFoundationGroup(group: ProxyGroup, t: (key: string) => string): string {
  const match = FOUNDATION_GROUP_DESC_KEYS.find(([id]) => isWorkspaceEntityId(group.id, id))
  return t(match?.[1] ?? 'groups.foundation_default_desc')
}
