import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Badge } from '@/components/ui/Badge/Badge'
import { FormModal } from '@/components/ui/Modal/Modal'
import { Input } from '@/components/ui/Input/Input'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { BatchSelectionBar } from '@/components/ui/BatchSelectionBar/BatchSelectionBar'
import { CheckboxField, formFieldStyles, SelectField, TextareaField } from '@/components/ui/FormFields/FormFields'
import { PlusIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { useRulesStore } from '@/store/rules.store'
import { useGroupsStore } from '@/store/groups.store'
import { MANUAL_RULE_TYPES, parseManualRulesWithDiagnostics, type ManualRuleForm } from '@/core/rules/manual-rules'
import { summarizeBatchRuleCompatibility, type BatchRuleCompatibilitySummary } from '@/core/rules/batch-rule-compatibility'
import { useBatchSelection } from '@/core/hooks/useBatchSelection'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useRuleTargetGroups } from '@/core/hooks/useRuleTargetGroups'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import {
  FULL_CONFIG_EXPORT_FORMATS,
  MAX_NODE_SEARCH_LENGTH,
  MAX_RULE_BATCH_SELECTION,
  getRuleNoResolveHandling,
  resolveRuleForExport,
  validateAndNormalizeRulePayload,
} from '@uni-conf/shared'
import type { ProxyRule, RuleType } from '@uni-conf/types'
import pageStyles from '@/styles/page.module.css'
import tableStyles from '@/components/ui/DataTable/DataTable.module.css'
import styles from './Rules.module.css'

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

  const { targetGroups, defaultTargetGroupId, getGroupName } = useRuleTargetGroups(groups)
  const batchParsed = useMemo(
    () => parseManualRulesWithDiagnostics(
      batchModal.form.text,
      batchModal.form.targetGroupId || defaultTargetGroupId,
      targetGroups,
      rules.length,
    ),
    [batchModal.form.targetGroupId, batchModal.form.text, defaultTargetGroupId, rules.length, targetGroups],
  )
  const batchCompatibility = useMemo(
    () => summarizeBatchRuleCompatibility(batchParsed.rules, FULL_CONFIG_EXPORT_FORMATS),
    [batchParsed.rules],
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

  const resetFilters = () => {
    setSearch('')
    setFilterType('')
    setFilterTarget('')
    setFilterStatus('')
    selection.clear()
  }

  const { openEdit: openModalEdit } = modal
  const openCreate = () => modal.openCreate(createEmptyForm(rules.length, defaultTargetGroupId))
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
  useRequestedEdit(rules, openEdit)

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
    if (!payload.payload) {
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

  const moveRule = async (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= rules.length || reordering) return
    const ordered = [...rules]
    const [item] = ordered.splice(index, 1)
    ordered.splice(target, 0, item)
    setReordering(true)
    rowAction.setError(null)
    try {
      await reorderRules(ordered.map(rule => rule.id))
    } catch (error) {
      rowAction.setError(error)
    } finally {
      setReordering(false)
    }
  }

  const selectAllText = t(
    filteredRules.length > MAX_RULE_BATCH_SELECTION ? 'rules.select_visible_limit' : 'rules.select_all_visible',
    { count: MAX_RULE_BATCH_SELECTION },
  )

  return (
    <div className={pageStyles.page}>
      <PageHeader
        title={t('rules.title')}
        description={`${t('rules.reorder_hint')} · ${t('rules.count_summary', { shown: filteredRules.length, total: rules.length })}`}
        actions={
          <>
            <Button variant="secondary" onClick={openBatch}>{t('rules.batch_add')}</Button>
            <Button onClick={openCreate} icon={<PlusIcon />}>{t('rules.new')}</Button>
          </>
        }
      />
      {loadError && <ErrorNotice error={loadError} className={tableStyles.bulkError} />}
      {rowAction.error != null && <ErrorNotice error={rowAction.error} className={tableStyles.bulkError} />}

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
        <div className={pageStyles.loading}>{t('common.loading')}</div>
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
                const index = rules.findIndex(item => item.id === rule.id)
                const rowBusy = rowAction.busyId === `toggle:${rule.id}` || rowAction.busyId === `delete:${rule.id}`
                const labelName = rule.name || rule.payload || rule.type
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
                          <IconActionButton action="move_up" disabled={filtersActive || reordering || index === 0} onClick={() => void moveRule(index, -1)} title={filtersActive ? t('rules.reorder_filtered_notice') : t('common.move_up')} />
                          <IconActionButton action="move_down" disabled={filtersActive || reordering || index === rules.length - 1} onClick={() => void moveRule(index, 1)} title={filtersActive ? t('rules.reorder_filtered_notice') : t('common.move_down')} />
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
                        loading={rowAction.busyId === `toggle:${rule.id}`}
                        disabled={rowBusy}
                        onClick={() => void rowAction.run(`toggle:${rule.id}`, () => updateRule(rule.id, { enabled: !rule.enabled }))}
                      />
                    </td>
                    <td data-label={t('common.actions')}>
                      <div className={`${tableStyles.rowActions} ${styles.rowActions}`}>
                        <IconActionButton action="edit" disabled={rowBusy} onClick={() => openEdit(rule)} />
                        <IconActionButton
                          action="delete"
                          loading={rowAction.busyId === `delete:${rule.id}`}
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
        {modal.error != null && <ErrorNotice error={modal.error} className={formFieldStyles.formError} />}
        <Input label={t('rules.name_optional')} value={modal.form.name ?? ''} onChange={e => modal.setField('name', e.target.value)} />
        <SelectField
          id="manual-rule-type"
          label={t('rules.type')}
          value={modal.form.type}
          onChange={e => modal.setField('type', e.target.value as RuleType)}
          options={MANUAL_RULE_TYPES.map(type => ({ value: type, label: type }))}
        />
        <Input label={t('rules.payload')} value={modal.form.payload} onChange={e => modal.setField('payload', e.target.value)} placeholder={t('rules.payload_placeholder')} />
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
        <RuleCompatibilityPreview type={modal.form.type} payload={modal.form.payload} noResolve={modal.form.noResolve ?? false} />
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
        {batchModal.error != null && <ErrorNotice error={batchModal.error} className={formFieldStyles.formError} />}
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
        />
        <div className={styles.helpText}>{t('rules.batch_help')}</div>
        {batchParsed.candidateCount > 0 && (
          <BatchRuleCompatibilityPreview
            candidateCount={batchParsed.candidateCount}
            validCount={batchParsed.rules.length}
            invalidCount={batchParsed.issues.length}
            summaries={batchCompatibility}
          />
        )}
      </FormModal>
    </div>
  )
}

function BatchRuleCompatibilityPreview({
  candidateCount,
  validCount,
  invalidCount,
  summaries,
}: {
  candidateCount: number
  validCount: number
  invalidCount: number
  summaries: BatchRuleCompatibilitySummary[]
}) {
  const { t } = useTranslation()
  return (
    <section className={styles.batchCompatibility} aria-labelledby="batch-rule-compatibility-title">
      <div className={styles.compatibilityHeader}>
        <strong id="batch-rule-compatibility-title">{t('rules.batch_compatibility_title')}</strong>
        <span>{t('rules.batch_compatibility_summary', { total: candidateCount, valid: validCount, invalid: invalidCount })}</span>
      </div>
      {validCount > 0 && (
        <div className={styles.batchCompatibilityTableWrapper}>
          <table className={styles.batchCompatibilityTable}>
            <thead>
              <tr>
                <th>{t('rules.batch_compatibility_client')}</th>
                <th>{t('rules.compat_full')}</th>
                <th>{t('rules.compat_convert')}</th>
                <th>{t('rules.compat_partial')}</th>
                <th>{t('rules.compat_unsupported')}</th>
                <th>{t('rules.batch_compatibility_option_omitted')}</th>
              </tr>
            </thead>
            <tbody>
              {summaries.map(summary => (
                <tr key={summary.format}>
                  <th scope="row">{t(`export.formats.${summary.format}`)}</th>
                  <td>{summary.full}</td>
                  <td className={summary.convert > 0 ? styles.countConvert : undefined}>{summary.convert}</td>
                  <td className={summary.partial > 0 ? styles.countPartial : undefined}>{summary.partial}</td>
                  <td className={summary.unsupported > 0 ? styles.countUnsupported : undefined}>{summary.unsupported}</td>
                  <td className={summary.optionOmitted > 0 ? styles.countPartial : undefined}>{summary.optionOmitted}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {invalidCount > 0 && (
        <div className={styles.batchCompatibilityInvalid}>
          {t('rules.batch_compatibility_invalid_hint', { count: invalidCount })}
        </div>
      )}
    </section>
  )
}

function RuleCompatibilityPreview({ type, payload, noResolve }: { type: RuleType; payload: string; noResolve: boolean }) {
  const { t } = useTranslation()
  const preview = useMemo(() => {
    const validation = validateAndNormalizeRulePayload(type, payload)
    if (!validation.valid) return null
    return FULL_CONFIG_EXPORT_FORMATS.map(format => {
      const resolution = resolveRuleForExport(type, validation.payload, format)
      const noResolveHandling = noResolve ? getRuleNoResolveHandling(type, format) : null
      const noResolveOmitted = noResolveHandling === 'omit'
      return {
        format,
        resolution,
        noResolveOmitted,
        noResolveImplicit: noResolveHandling === 'implicit',
        noResolveNative: noResolveHandling === 'native',
        displayLevel: noResolveOmitted && resolution.level === 'full' ? ('partial' as const) : resolution.level,
      }
    })
  }, [noResolve, payload, type])

  if (!preview || !payload.trim()) return null

  const source = formatRuleExpression(type, payload.trim(), noResolve)
  return (
    <details className={styles.compatibilityPreview}>
      <summary id="manual-rule-compatibility-title">{t('rules.compatibility_preview_title')}</summary>
      <div className={styles.compatibilityHeader}><span>{t('rules.compatibility_preview_desc')}</span></div>
      <div className={styles.compatibilityGrid}>
        {preview.map(item => {
          const target = item.resolution.level === 'unsupported'
            ? t('rules.compatibility_not_exported')
            : formatRuleExpression(item.resolution.type, item.resolution.payload, noResolve && item.noResolveNative)
          const showArrow = item.resolution.level === 'convert'
            || item.resolution.level === 'unsupported'
            || item.noResolveOmitted
            || item.noResolveImplicit
          return (
            <article
              key={item.format}
              className={`${styles.compatibilityItem} ${styles[item.displayLevel]}`}
              aria-label={t('rules.compatibility_client_result', {
                client: t(`export.formats.${item.format}`),
                result: t(`rules.compat_${item.displayLevel}`),
              })}
            >
              <div className={styles.compatibilityItemHeader}>
                <strong>{t(`export.formats.${item.format}`)}</strong>
                <span>{t(`rules.compat_${item.displayLevel}`)}</span>
              </div>
              <code>{source}{showArrow && <> → {target}</>}</code>
              {item.noResolveOmitted && <small>{t('rules.compatibility_no_resolve_omitted')}</small>}
              {item.noResolveImplicit && <small>{t('rules.compatibility_no_resolve_implicit')}</small>}
            </article>
          )
        })}
      </div>
    </details>
  )
}

function formatRuleExpression(type: string, payload: string, noResolve = false): string {
  return [type, ...(payload ? [payload] : []), ...(noResolve ? ['no-resolve'] : [])].join(',')
}
