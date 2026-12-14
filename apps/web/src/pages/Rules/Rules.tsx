import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Badge } from '@/components/ui/Badge/Badge'
import { FormModal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { TableSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { BatchSelectionBar } from '@/components/ui/BatchSelectionBar/BatchSelectionBar'
import { CheckboxField, SelectField, TextareaField } from '@/components/ui/FormFields/FormFields'
import { PlusIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { useRulesStore } from '@/store/rules.store'
import { useGroupsStore } from '@/store/groups.store'
import { toast } from '@/store/toast.store'
import { RemoteRuleSets } from '@/pages/RemoteRuleSets/RemoteRuleSets'
import { MANUAL_RULE_TYPES, parseManualRulesWithDiagnostics, type ManualRuleForm } from '@/core/rules/manual-rules'
import { useBatchSelection } from '@/core/hooks/useBatchSelection'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useRuleTargetGroups } from '@/core/hooks/useRuleTargetGroups'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import {
  MAX_NODE_SEARCH_LENGTH,
  MAX_RULE_BATCH_SELECTION,
  validateAndNormalizeRulePayload,
} from '@uni-conf/shared'
import type { ProxyRule, RuleType } from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import tableStyles from '@/components/ui/DataTable/DataTable.module.css'
import styles from './Rules.module.css'

type RulesTab = 'custom' | 'sets'

const ISSUE_REASON_KEYS = {
  'unsupported-type': 'rules.batch_issue_unsupported_type',
  'missing-payload': 'rules.batch_issue_missing_payload',
  'invalid-payload': 'rules.batch_issue_invalid_payload',
  'unknown-target': 'rules.batch_issue_unknown_target',
  'unsupported-option': 'rules.batch_issue_unsupported_option',
} as const

function createEmptyForm(order = 0, targetGroupId = ''): ManualRuleForm {
  return {
    name: '',
    type: 'DOMAIN-SUFFIX',
    payload: '',
    targetGroupId,
    noResolve: false,
    enabled: true,
    order,
    compatibility: [],
    notes: '',
  }
}

type BatchForm = { text: string; targetGroupId: string }
const createEmptyBatchForm = (targetGroupId = ''): BatchForm => ({ text: '', targetGroupId })

export function Rules() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab: RulesTab = searchParams.get('tab') === 'sets' ? 'sets' : 'custom'

  const setTab = (tab: RulesTab) => {
    const next = new URLSearchParams(searchParams)
    if (tab === 'custom') {
      next.delete('tab')
      next.delete('group')
    } else {
      next.set('tab', tab)
    }
    next.delete('edit')
    setSearchParams(next, { replace: true })
  }

  return (
    <div className={pageStyles.page}>
      <PageHeader title={t('rules.title')} />
      <div className={pageStyles.tabs} role="tablist" aria-label={t('rules.title')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'custom'}
          className={`${pageStyles.tab} ${activeTab === 'custom' ? pageStyles.tabActive : ''}`}
          onClick={() => setTab('custom')}
        >
          {t('rules.tab_custom')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'sets'}
          className={`${pageStyles.tab} ${activeTab === 'sets' ? pageStyles.tabActive : ''}`}
          onClick={() => setTab('sets')}
        >
          {t('rules.tab_sets')}
        </button>
      </div>

      {activeTab === 'sets' ? <RemoteRuleSets embedded /> : <CustomRulesTab />}
    </div>
  )
}

function CustomRulesTab() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const confirmAction = useConfirmDialog()
  const {
    rules, loading, error: loadError,
    fetchRules, addRule, updateRule, deleteRule, reorderRules, batchAddRules, setRulesEnabled,
  } = useRulesStore()
  const { groups, fetchGroups } = useGroupsStore()
  const modal = useFormModal<ManualRuleForm, ProxyRule>(createEmptyForm)
  const batchModal = useFormModal<BatchForm>(createEmptyBatchForm)
  const rowAction = useRowAction()
  const [search, setSearch] = useState('')
  const [filterType, setFilterType] = useState('')
  const [filterTarget, setFilterTarget] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [reordering, setReordering] = useState(false)

  useEffect(() => {
    void fetchRules()
    void fetchGroups()
  }, [fetchRules, fetchGroups])

  useEffect(() => {
    if (loadError != null && rules.length > 0) toast.error(loadError)
  }, [loadError, rules.length])

  const { targetGroups, defaultTargetGroupId, getGroupName } = useRuleTargetGroups(groups)
  const ruleIndexById = useMemo(
    () => new Map(rules.map((rule, index) => [rule.id, index])),
    [rules],
  )
  const batchParsed = useMemo(
    () => parseManualRulesWithDiagnostics(
      batchModal.form.text,
      batchModal.form.targetGroupId || defaultTargetGroupId,
      targetGroups,
      rules.length,
    ),
    [batchModal.form.targetGroupId, batchModal.form.text, defaultTargetGroupId, rules.length, targetGroups],
  )

  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filteredRules = rules.filter(rule => {
    if (normalizedSearch && ![rule.name ?? '', rule.payload || 'MATCH', rule.type, rule.notes ?? '', getGroupName(rule.targetGroupId)]
      .some(value => value.toLocaleLowerCase().includes(normalizedSearch))) return false
    if (filterType && rule.type !== filterType) return false
    if (filterTarget && rule.targetGroupId !== filterTarget) return false
    if (filterStatus === 'enabled' && !rule.enabled) return false
    if (filterStatus === 'disabled' && rule.enabled) return false
    return true
  })

  const ruleTypes = [...new Set(rules.map(rule => rule.type))]
  const ruleTargets = [...new Set(rules.map(rule => rule.targetGroupId))]
  const filtersActive = Boolean(normalizedSearch || filterType || filterTarget || filterStatus)
  const selection = useBatchSelection(filteredRules.map(r => r.id), MAX_RULE_BATCH_SELECTION, setRulesEnabled)

  const ruleTypeOptions = MANUAL_RULE_TYPES.includes(modal.form.type)
    ? MANUAL_RULE_TYPES
    : [...MANUAL_RULE_TYPES, modal.form.type]

  const resetFilters = () => {
    setSearch('')
    setFilterType('')
    setFilterTarget('')
    setFilterStatus('')
    selection.clear()
  }

  const { openCreate: openModalCreate, openEdit: openModalEdit } = modal
  const openCreate = useCallback(
    () => openModalCreate(createEmptyForm(rules.length, defaultTargetGroupId)),
    [defaultTargetGroupId, openModalCreate, rules.length],
  )
  useEffect(() => {
    if (searchParams.get('create') !== '1') return
    openCreate()
    const next = new URLSearchParams(searchParams)
    next.delete('create')
    setSearchParams(next, { replace: true })
  }, [openCreate, searchParams, setSearchParams])
  const openEdit = useCallback((rule: ProxyRule) => {
    openModalEdit(rule, {
      name: rule.name ?? '',
      type: rule.type,
      payload: rule.payload,
      targetGroupId: rule.targetGroupId,
      noResolve: rule.noResolve ?? false,
      enabled: rule.enabled,
      order: rule.order,
      compatibility: rule.compatibility,
      notes: rule.notes ?? '',
    })
  }, [openModalEdit])
  useRequestedEdit(rules, openEdit, undefined, loading)

  const openBatch = () => batchModal.openCreate(createEmptyBatchForm(defaultTargetGroupId))

  const handleSave = async () => {
    const payloadValidation = validateAndNormalizeRulePayload(modal.form.type, modal.form.payload)
    if (!payloadValidation.valid) {
      modal.setError(t(`rules.payload_error_${payloadValidation.code}`))
      return
    }
    const payload: ManualRuleForm = {
      ...modal.form,
      name: modal.form.name?.trim() ?? '',
      payload: payloadValidation.payload,
      targetGroupId: modal.form.targetGroupId || defaultTargetGroupId,
      notes: modal.form.notes?.trim() ?? '',
    }
    if (payload.type !== 'MATCH' && !payload.payload) {
      modal.setError(t('rules.payload_required'))
      return
    }
    modal.setSaving(true)
    modal.setError(null)
    try {
      if (modal.editing) await updateRule(modal.editing.id, payload)
      else await addRule(payload)
      modal.setOpen(false)
      modal.setEditing(null)
      modal.setForm(createEmptyForm(rules.length, defaultTargetGroupId))
    } catch (error) {
      modal.setError(error instanceof Error ? error : t('rules.save_failed'))
    } finally {
      modal.setSaving(false)
    }
  }

  const handleDelete = async (rule: ProxyRule) => {
    if (!(await confirmAction({
      description: t('rules.delete_confirm'),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await rowAction.run(`delete:${rule.id}`, async () => {
      await deleteRule(rule.id)
      selection.removeId(rule.id)
    })
  }

  const handleBatchImport = async () => {
    if (batchParsed.issues.length > 0) {
      const shownIssues = batchParsed.issues.slice(0, 5).map(issue =>
        t(ISSUE_REASON_KEYS[issue.reason], {
          line: issue.lineNumber,
          detail: issue.reason === 'invalid-payload' ? t(`rules.payload_error_${issue.detail}`) : issue.detail,
        }),
      )
      const remaining = batchParsed.issues.length - shownIssues.length
      batchModal.setError([
        ...shownIssues,
        ...(remaining > 0 ? [t('rules.batch_issue_more', { count: remaining })] : []),
        t('rules.batch_issue_fix_all'),
      ].join(' '))
      return
    }
    if (batchParsed.rules.length === 0) {
      batchModal.setError(t('rules.no_valid_rules'))
      return
    }
    if (batchParsed.rules.length > MAX_RULE_BATCH_SELECTION) {
      batchModal.setError(t('rules.batch_limit', { count: MAX_RULE_BATCH_SELECTION }))
      return
    }
    batchModal.setSaving(true)
    batchModal.setError(null)
    try {
      await batchAddRules(batchParsed.rules)
      batchModal.setOpen(false)
      batchModal.setForm(createEmptyBatchForm(defaultTargetGroupId))
    } catch (error) {
      batchModal.setError(error instanceof Error ? error : t('rules.batch_save_failed'))
    } finally {
      batchModal.setSaving(false)
    }
  }

  const moveRuleTo = async (index: number, target: number) => {
    if (index === target || target < 0 || target >= rules.length || reordering) return
    const ordered = [...rules]
    const [item] = ordered.splice(index, 1)
    if (!item) return
    ordered.splice(target, 0, item)
    setReordering(true)
    try {
      await reorderRules(ordered.map(rule => rule.id))
    } catch (error) {
      toast.error(error)
    } finally {
      setReordering(false)
    }
  }

  const selectAllText = t(
    filteredRules.length > MAX_RULE_BATCH_SELECTION ? 'rules.select_visible_limit' : 'rules.select_all_visible',
    { count: MAX_RULE_BATCH_SELECTION },
  )

  return (
    <>
      <div className={styles.tabToolbar}>
        <div className={styles.tabSummary}>
          {t('rules.count_summary', { shown: filteredRules.length, total: rules.length })}
        </div>
        <div className={styles.tabActions}>
          <Button variant="secondary" onClick={openBatch}>{t('rules.batch_add')}</Button>
          <Button onClick={openCreate} icon={<PlusIcon />}>{t('rules.new')}</Button>
        </div>
      </div>

      {rules.length > 0 && (
        <div className={`${tableStyles.filters} ${styles.filters}`}>
          <input
            className={tableStyles.searchInput}
            aria-label={t('common.search')}
            placeholder={t('rules.search_placeholder')}
            value={search}
            onChange={e => { setSearch(e.target.value.slice(0, MAX_NODE_SEARCH_LENGTH)); selection.clear() }}
          />
          <select aria-label={t('rules.type')} className={tableStyles.filterSelect} value={filterType} onChange={e => { setFilterType(e.target.value); selection.clear() }}>
            <option value="">{t('rules.all_types')}</option>
            {ruleTypes.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
          <select aria-label={t('rules.target')} className={tableStyles.filterSelect} value={filterTarget} onChange={e => { setFilterTarget(e.target.value); selection.clear() }}>
            <option value="">{t('rules.all_targets')}</option>
            {ruleTargets.map(id => <option key={id} value={id}>{getGroupName(id)}</option>)}
          </select>
          <select aria-label={t('common.status')} className={tableStyles.filterSelect} value={filterStatus} onChange={e => { setFilterStatus(e.target.value); selection.clear() }}>
            <option value="">{t('rules.all_statuses')}</option>
            <option value="enabled">{t('common.enabled')}</option>
            <option value="disabled">{t('common.disabled')}</option>
          </select>
          {filtersActive && <Button variant="ghost" size="sm" onClick={resetFilters}>{t('rules.clear_filters')}</Button>}
          {filtersActive && <div className={styles.filterNotice}>{t('rules.reorder_filtered_notice')}</div>}
        </div>
      )}

      <BatchSelectionBar
        selectedCount={selection.selectedIds.size}
        selectedLabel={t('rules.selected_count', { count: selection.selectedIds.size })}
        enableLabel={t('rules.enable_selected')}
        disableLabel={t('rules.disable_selected')}
        clearLabel={t('rules.clear_selection')}
        limitNotice={filteredRules.length > MAX_RULE_BATCH_SELECTION
          ? t('rules.selection_limit_notice', { count: MAX_RULE_BATCH_SELECTION })
          : null}
        busy={selection.busy}
        error={selection.error}
        onEnable={() => selection.setEnabled(true)}
        onDisable={() => selection.setEnabled(false)}
        onClear={selection.clear}
      />

      {loading && rules.length === 0 ? (
        <TableSkeleton rows={6} cols={5} />
      ) : loadError != null && rules.length === 0 ? (
        <LoadErrorState error={loadError} onRetry={() => void fetchRules()} />
      ) : rules.length === 0 ? (
        <EmptyState title={t('rules.empty_title')} description={t('rules.empty_description')} action={{ label: t('rules.new'), onClick: openCreate }} />
      ) : filteredRules.length === 0 ? (
        <EmptyState title={t('rules.no_results')} description={t('rules.no_results_help')} action={{ label: t('rules.clear_filters'), onClick: resetFilters }} />
      ) : (
        <div className={tableStyles.tableWrapper}>
          <table className={`${tableStyles.table} ${styles.table}`}>
            <thead>
              <tr>
                <th className={tableStyles.selectionColumn}>
                  <label className={tableStyles.selectAll}>
                    <input type="checkbox" aria-label={selectAllText} checked={selection.allVisibleSelected} onChange={selection.toggleAllVisible} />
                    <span className={tableStyles.selectionLabel}>{selectAllText}</span>
                  </label>
                </th>
                <th>#</th>
                <th>{t('rules.type')}</th>
                <th>{t('rules.payload')}</th>
                <th>{t('rules.target')}</th>
                <th>{t('common.status')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredRules.map(rule => {
                const index = ruleIndexById.get(rule.id) ?? 0
                const toggling = rowAction.isBusy(`toggle:${rule.id}`)
                const deleting = rowAction.isBusy(`delete:${rule.id}`)
                const rowBusy = toggling || deleting
                const labelName = rule.name || rule.payload || rule.type
                const isFirst = index === 0
                const isLast = index === rules.length - 1
                return (
                  <tr key={rule.id} className={tableStyles.row}>
                    <td className={tableStyles.selectionColumn} data-label={t('rules.selection')}>
                      <input
                        type="checkbox"
                        aria-label={t('rules.select_rule', { name: labelName })}
                        checked={selection.selectedIds.has(rule.id)}
                        disabled={!selection.selectedIds.has(rule.id) && selection.selectedIds.size >= MAX_RULE_BATCH_SELECTION}
                        onChange={() => selection.toggleOne(rule.id)}
                      />
                    </td>
                    <td className={styles.orderNum} data-label={t('rules.order')}>
                      <div className={styles.orderCell}>
                        <span>{index + 1}</span>
                        <div className={styles.orderControls}>
                          <IconActionButton action="move_top" disabled={filtersActive || reordering || isFirst} onClick={() => void moveRuleTo(index, 0)} title={filtersActive ? t('rules.reorder_filtered_notice') : t('common.move_top')} />
                          <IconActionButton action="move_up" disabled={filtersActive || reordering || isFirst} onClick={() => void moveRuleTo(index, index - 1)} title={filtersActive ? t('rules.reorder_filtered_notice') : t('common.move_up')} />
                          <IconActionButton action="move_down" disabled={filtersActive || reordering || isLast} onClick={() => void moveRuleTo(index, index + 1)} title={filtersActive ? t('rules.reorder_filtered_notice') : t('common.move_down')} />
                          <IconActionButton action="move_bottom" disabled={filtersActive || reordering || isLast} onClick={() => void moveRuleTo(index, rules.length - 1)} title={filtersActive ? t('rules.reorder_filtered_notice') : t('common.move_bottom')} />
                        </div>
                      </div>
                    </td>
                    <td data-label={t('rules.type')}><Badge variant="info">{rule.type}</Badge></td>
                    <td className={styles.payload} data-label={t('rules.payload')}>
                      {rule.payload || 'MATCH'}
                      {rule.name && <div className={styles.ruleName}>{rule.name}</div>}
                      {rule.notes && <div className={styles.ruleNotes}>{rule.notes}</div>}
                    </td>
                    <td data-label={t('rules.target')}><Badge variant="purple">{getGroupName(rule.targetGroupId)}</Badge></td>
                    <td data-label={t('common.status')}>
                      <EnabledSwitch
                        checked={rule.enabled}
                        aria-label={labelName}
                        loading={toggling}
                        disabled={rowBusy}
                        onClick={() => void rowAction.run(`toggle:${rule.id}`, () => updateRule(rule.id, { enabled: !rule.enabled }))}
                      />
                    </td>
                    <td data-label={t('common.actions')}>
                      <div className={`${tableStyles.rowActions} ${styles.rowActions}`}>
                        <IconActionButton action="edit" disabled={rowBusy} onClick={() => openEdit(rule)} />
                        <IconActionButton
                          action="delete"
                          loading={deleting}
                          disabled={rowBusy}
                          aria-label={t('rules.delete_rule', { name: labelName })}
                          onClick={() => void handleDelete(rule)}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <FormModal
        open={modal.open}
        dirty={modal.dirty}
        onClose={modal.close}
        onSave={handleSave}
        saving={modal.saving}
        title={modal.editing ? t('rules.edit') : t('rules.new')}
      >
        {modal.error != null && <ErrorNotice error={modal.error} />}
        <Input label={t('rules.name_optional')} value={modal.form.name ?? ''} onChange={e => modal.setField('name', e.target.value)} />
        <SelectField
          id="manual-rule-type"
          label={t('rules.type')}
          value={modal.form.type}
          onChange={e => modal.setField('type', e.target.value as RuleType)}
          options={ruleTypeOptions.map(type => ({ value: type, label: type }))}
        />
        {modal.form.type !== 'MATCH' && (
          <Input label={t('rules.payload')} value={modal.form.payload} onChange={e => modal.setField('payload', e.target.value)} placeholder={t('rules.payload_placeholder')} />
        )}
        <SelectField
          id="manual-rule-target"
          label={t('rules.target')}
          value={modal.form.targetGroupId}
          onChange={e => modal.setField('targetGroupId', e.target.value)}
        >
          <option value="">{t('rules.default_target')}</option>
          {targetGroups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </SelectField>
        <CheckboxField label={t('common.enabled')} checked={modal.form.enabled} onChange={e => modal.setField('enabled', e.target.checked)} />
        <CheckboxField label={t('rules.no_resolve')} checked={modal.form.noResolve ?? false} onChange={e => modal.setField('noResolve', e.target.checked)} />
        <Input label={t('common.notes')} value={modal.form.notes ?? ''} onChange={e => modal.setField('notes', e.target.value)} />
      </FormModal>

      <FormModal
        open={batchModal.open}
        dirty={batchModal.dirty}
        onClose={batchModal.close}
        onSave={handleBatchImport}
        saving={batchModal.saving}
        title={t('rules.batch_add')}
        size="lg"
      >
        {batchModal.error != null && <ErrorNotice error={batchModal.error} />}
        <SelectField
          id="manual-rule-batch-target"
          label={t('rules.target')}
          value={batchModal.form.targetGroupId}
          onChange={e => { batchModal.setField('targetGroupId', e.target.value); batchModal.setError(null) }}
        >
          <option value="">{t('rules.default_target')}</option>
          {targetGroups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </SelectField>
        <TextareaField
          id="manual-rule-batch-text"
          label={t('rules.batch_text')}
          mono
          className={styles.batchTextarea}
          value={batchModal.form.text}
          onChange={e => { batchModal.setField('text', e.target.value); batchModal.setError(null) }}
          placeholder={'DOMAIN-SUFFIX,example.com,PROXY\nDOMAIN,api.example.com\nIP-CIDR,10.0.0.0/8,no-resolve'}
          hint={t('rules.batch_help')}
        />
      </FormModal>
    </>
  )
}
