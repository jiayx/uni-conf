import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Badge } from '@/components/ui/Badge/Badge'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { FormModal } from '@/components/ui/Modal/Modal'
import { BatchSelectionBar } from '@/components/ui/BatchSelectionBar/BatchSelectionBar'
import { CheckboxField, formFieldStyles, SelectField, TextareaField } from '@/components/ui/FormFields/FormFields'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { Input } from '@/components/ui/Input/Input'
import {
  buildManualNodeParsedConfig,
  compactManualNodeExtra,
  completeManualNodeExtra,
  getMissingRequiredManualNodeFields,
  type ManualNodeExtraValue,
} from '@/core/nodes/manual-node-config'
import { MANUAL_NODE_URI_PLACEHOLDER } from '@/core/nodes/manual-node-uri-help'
import { useBatchSelection } from '@/core/hooks/useBatchSelection'
import { useCopyWithFeedback } from '@/core/hooks/useCopyWithFeedback'
import { useFormModal } from '@/core/hooks/useFormModal'
import { useRowAction } from '@/core/hooks/useRowAction'
import { useRequestedEdit } from '@/core/navigation/use-requested-edit'
import { useNodesStore } from '@/store/nodes.store'
import { useSourcesStore } from '@/store/sources.store'
import { api } from '@/lib/api'
import {
  MAINSTREAM_PROXY_PROTOCOLS,
  PROTOCOL_FORM_FIELDS,
  PROXY_PROTOCOL_REGISTRY,
  type ProtocolFieldDefinition,
  type ProxyNode,
  type ProxyProtocol,
} from '@uni-conf/types'
import {
  COUNTRY_FLAG_MAP,
  MAX_NODE_BATCH_SELECTION,
  MAX_NODE_SEARCH_LENGTH,
  buildStructuredProxyConfig,
  detectCountry,
} from '@uni-conf/shared'
import pageStyles from '@/styles/page.module.css'
import tableStyles from '@/components/ui/DataTable/DataTable.module.css'
import styles from './Nodes.module.css'

const PROTOCOL_COLORS: Record<string, 'purple' | 'info' | 'success' | 'warning' | 'default'> = {
  ss: 'success', vmess: 'info', vless: 'info', trojan: 'warning', hysteria2: 'purple',
  hy2: 'purple', tuic: 'purple', socks5: 'default', http: 'default',
}
const PROTOCOL_OPTIONS: ProxyProtocol[] = [...MAINSTREAM_PROXY_PROTOCOLS]
const COMMON_PROTOCOLS = ['ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic'] satisfies ProxyProtocol[]
const COMMON_PROTOCOL_SET = new Set<ProxyProtocol>(COMMON_PROTOCOLS)
const OTHER_PROTOCOLS = PROTOCOL_OPTIONS.filter(protocol => !COMMON_PROTOCOL_SET.has(protocol))

const EMPTY_FORM = {
  name: '',
  protocol: 'ss' as ProxyProtocol,
  server: '',
  port: 443,
  countryCode: '',
  enabled: true,
  notes: '',
  extra: {} as Record<string, ManualNodeExtraValue>,
}

type NodeEditorState = { form: typeof EMPTY_FORM; uriInput: string }
const createInitialEditor = (): NodeEditorState => ({ form: EMPTY_FORM, uriInput: '' })

export function Nodes() {
  const { t, i18n } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const confirmAction = useConfirmDialog()
  const { nodes, loading, error: loadError, fetchNodes, addNode, updateNode, setNodesEnabled, deleteNode } = useNodesStore()
  const { sources, fetchSources } = useSourcesStore()
  const [search, setSearch] = useState('')
  const [filterProtocol, setFilterProtocol] = useState('')
  const [filterCountry, setFilterCountry] = useState('')
  const [filterSource, setFilterSource] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const modal = useFormModal<NodeEditorState, ProxyNode>(createInitialEditor, searchParams.get('create') === '1')
  const { openCreate: openModalCreate, openEdit: openModalEdit, setError: setModalError } = modal
  const [editingRequested, setEditingRequested] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const rowAction = useRowAction()
  const [copyingNodeId, setCopyingNodeId] = useState<string | null>(null)
  const { isCopied, copy } = useCopyWithFeedback()

  useEffect(() => { void fetchNodes(); void fetchSources() }, [fetchNodes, fetchSources])
  useEffect(() => {
    if (searchParams.get('create') !== '1') return
    const nextParams = new URLSearchParams(searchParams)
    nextParams.delete('create')
    setSearchParams(nextParams, { replace: true })
  }, [searchParams, setSearchParams])

  const sourceNames = new Map(sources.map(source => [source.id, source.name]))
  const sourceEnabled = new Map(sources.map(source => [source.id, source.enabled]))
  const getNodeSourceName = (node: ProxyNode) =>
    node.isManual ? t('nodes.manual') : node.sourceId ? (sourceNames.get(node.sourceId) ?? node.sourceId) : '—'
  const isDisabledBySource = (node: ProxyNode) =>
    Boolean(!node.isManual && node.sourceId && sourceEnabled.get(node.sourceId) === false)
  const isEffectivelyEnabled = (node: ProxyNode) => node.enabled && !isDisabledBySource(node)

  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filtered = nodes
    .filter(n => {
      if (normalizedSearch && ![n.name, n.server, n.country ?? '', n.countryCode ?? '', getNodeSourceName(n)]
        .some(value => value.toLocaleLowerCase().includes(normalizedSearch))) return false
      if (filterProtocol && n.protocol !== filterProtocol) return false
      if (filterCountry && n.countryCode !== filterCountry) return false
      if (filterSource && (n.sourceId || 'manual') !== filterSource) return false
      if (filterStatus === 'enabled' && !isEffectivelyEnabled(n)) return false
      if (filterStatus === 'disabled' && isEffectivelyEnabled(n)) return false
      return true
    })
    .sort((left, right) => Number(isEffectivelyEnabled(right)) - Number(isEffectivelyEnabled(left)))

  const protocols = [...new Set(nodes.map(n => n.protocol))]
  const countries = [...new Set(nodes.map(n => n.countryCode).filter(Boolean))] as string[]
  const nodeSources = [...new Map(nodes.map(node => [node.sourceId || 'manual', getNodeSourceName(node)])).entries()]
  const filtersActive = Boolean(normalizedSearch || filterProtocol || filterCountry || filterSource || filterStatus)
  const selection = useBatchSelection(filtered.map(n => n.id), MAX_NODE_BATCH_SELECTION, setNodesEnabled)

  const { form, uriInput } = modal.form
  const setForm = (updater: (f: typeof EMPTY_FORM) => typeof EMPTY_FORM) =>
    modal.setForm(current => ({ ...current, form: updater(current.form) }))

  const protocolFields = PROTOCOL_FORM_FIELDS[form.protocol] as readonly ProtocolFieldDefinition[]
  const detectedCountry = detectCountry(form.name)
  const locale = i18n.resolvedLanguage ?? i18n.language
  const regionNames = new Intl.DisplayNames([locale], { type: 'region' })
  const countryOptions = COUNTRY_FLAG_MAP
    .map(([flag, country, code]) => ({ code, country, label: `${flag} ${regionNames.of(code) ?? country} (${code})` }))
    .sort((left, right) => left.label.localeCompare(right.label, locale))

  const resetFilters = () => {
    setSearch('')
    setFilterProtocol('')
    setFilterCountry('')
    setFilterSource('')
    setFilterStatus('')
    selection.clear()
  }

  const openCreate = () => {
    setEditingRequested(false)
    setDetailLoading(false)
    modal.openCreate()
  }

  const openEdit = useCallback(async (summary: ProxyNode) => {
    setEditingRequested(true)
    setDetailLoading(true)
    openModalCreate()
    let node: ProxyNode
    try {
      node = await api.nodes.get(summary.id)
    } catch (error) {
      setModalError(error)
      return
    } finally {
      setDetailLoading(false)
    }
    const nextForm: typeof EMPTY_FORM = {
      name: node.name,
      protocol: node.protocol,
      server: node.server,
      port: node.port,
      countryCode: detectCountry(node.name)?.countryCode === node.countryCode ? '' : node.countryCode ?? '',
      enabled: node.enabled,
      notes: node.notes ?? '',
      extra: {
        ...buildStructuredProxyConfig(node.protocol, node.server, node.port, {
          ...node.rawConfig,
          ...node.parsedConfig.extra,
        }).extra,
        ...(node.parsedConfig.password ? { password: node.parsedConfig.password } : {}),
        ...(node.parsedConfig.uuid ? { uuid: node.parsedConfig.uuid } : {}),
        ...(node.parsedConfig.tls !== undefined ? { tls: node.parsedConfig.tls } : {}),
        ...(node.parsedConfig.sni ? { sni: node.parsedConfig.sni } : {}),
        ...(node.parsedConfig.skipCertVerify !== undefined ? { skipCertVerify: node.parsedConfig.skipCertVerify } : {}),
        ...(node.parsedConfig.network ? { network: node.parsedConfig.network } : {}),
        ...(node.parsedConfig.wsPath ? { wsPath: node.parsedConfig.wsPath } : {}),
      } as Record<string, ManualNodeExtraValue>,
    }
    openModalEdit(node, { form: nextForm, uriInput: '' })
  }, [openModalCreate, openModalEdit, setModalError])

  useRequestedEdit(nodes.filter(node => node.isManual), openEdit)

  const closeFormModal = () => {
    setEditingRequested(false)
    setDetailLoading(false)
    modal.setForm(createInitialEditor())
    modal.setInitialForm(createInitialEditor())
    modal.close()
  }

  const handleSave = async () => {
    if (detailLoading || (editingRequested && !modal.editing)) return
    const uri = uriInput.trim()
    if (!editingRequested && !uri && (!form.name || !form.server || !form.port)) {
      modal.setError(t('nodes.required_fields'))
      return
    }
    const extra = completeManualNodeExtra(form.protocol, compactManualNodeExtra(form.extra))
    if (!uri) {
      const missingFields = getMissingRequiredManualNodeFields(form.protocol, extra)
      if (missingFields.length > 0) {
        modal.setError(t('nodes.missing_protocol_fields', { fields: missingFields.join(', ') }))
        return
      }
    }
    modal.setSaving(true)
    modal.setError(null)
    try {
      if (!editingRequested && uri) {
        await addNode({ uri })
      } else {
        const selectedCountry = countryOptions.find(option => option.code === form.countryCode)
        const country = selectedCountry
          ? { country: selectedCountry.country, countryCode: selectedCountry.code }
          : detectedCountry
        const payload = {
          ...(modal.editing ? { sourceId: modal.editing.sourceId } : {}),
          name: form.name,
          protocol: form.protocol,
          server: form.server,
          port: form.port,
          country: country?.country ?? '',
          countryCode: country?.countryCode ?? '',
          enabled: form.enabled,
          tags: modal.editing?.tags ?? [],
          notes: form.notes.trim(),
          rawConfig: extra,
          parsedConfig: buildManualNodeParsedConfig(form.protocol, form.server, form.port, extra, modal.editing?.parsedConfig),
          isManual: true,
        }
        if (modal.editing) await updateNode(modal.editing.id, payload)
        else await addNode(payload)
      }
      setEditingRequested(false)
      modal.setOpen(false)
      modal.setEditing(null)
      modal.setForm(createInitialEditor())
    } catch (error) {
      modal.setError(error)
    } finally {
      modal.setSaving(false)
    }
  }

  const handleDelete = async (node: ProxyNode) => {
    if (!node.isManual) return
    if (!(await confirmAction({
      description: t('nodes.delete_confirm', { name: node.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    }))) return
    await rowAction.run(`delete:${node.id}`, async () => {
      await deleteNode(node.id)
      selection.removeId(node.id)
    })
  }

  const handleCopyUri = async (node: ProxyNode) => {
    setCopyingNodeId(node.id)
    rowAction.setError(null)
    try {
      const { uri } = await api.nodes.getUri(node.id)
      if (!(await copy(uri, node.id))) throw new Error(t('common.clipboard_copy_failed'))
    } catch (error) {
      rowAction.setError(error)
    } finally {
      setCopyingNodeId(current => (current === node.id ? null : current))
    }
  }

  const selectAllText = t(
    filtered.length > MAX_NODE_BATCH_SELECTION ? 'nodes.select_visible_limit' : 'nodes.select_all_visible',
    { count: MAX_NODE_BATCH_SELECTION },
  )

  return (
    <div className={pageStyles.page}>
      <PageHeader
        title={t('nodes.title')}
        description={t('nodes.count_summary', { shown: filtered.length, total: nodes.length })}
        actions={<Button onClick={openCreate}>{t('nodes.add_manual')}</Button>}
      />
      {loadError != null && <ErrorNotice error={loadError} className={tableStyles.bulkError} />}
      {rowAction.error != null && <ErrorNotice error={rowAction.error} className={tableStyles.bulkError} />}

      <div className={`${tableStyles.filters} ${styles.filters}`}>
        <input
          className={tableStyles.searchInput}
          aria-label={t('common.search')}
          placeholder={t('nodes.search_placeholder')}
          value={search}
          onChange={e => { setSearch(e.target.value.slice(0, MAX_NODE_SEARCH_LENGTH)); selection.clear() }}
        />
        <select aria-label={t('nodes.protocol')} className={tableStyles.filterSelect} value={filterProtocol} onChange={e => { setFilterProtocol(e.target.value); selection.clear() }}>
          <option value="">{t('nodes.all_protocols')}</option>
          {protocols.map(p => <option key={p} value={p}>{p.toUpperCase()}</option>)}
        </select>
        <select aria-label={t('nodes.country')} className={tableStyles.filterSelect} value={filterCountry} onChange={e => { setFilterCountry(e.target.value); selection.clear() }}>
          <option value="">{t('nodes.all_countries')}</option>
          {countries.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label={t('nodes.source')} className={tableStyles.filterSelect} value={filterSource} onChange={e => { setFilterSource(e.target.value); selection.clear() }}>
          <option value="">{t('nodes.all_sources')}</option>
          {nodeSources.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label={t('common.status')} className={tableStyles.filterSelect} value={filterStatus} onChange={e => { setFilterStatus(e.target.value); selection.clear() }}>
          <option value="">{t('nodes.all_statuses')}</option>
          <option value="enabled">{t('common.enabled')}</option>
          <option value="disabled">{t('common.disabled')}</option>
        </select>
        {filtersActive && <Button variant="ghost" size="sm" onClick={resetFilters}>{t('nodes.clear_filters')}</Button>}
      </div>

      <BatchSelectionBar
        selectedCount={selection.selectedIds.size}
        selectedLabel={t('nodes.selected_count', { count: selection.selectedIds.size })}
        enableLabel={t('nodes.enable_selected')}
        disableLabel={t('nodes.disable_selected')}
        clearLabel={t('nodes.clear_selection')}
        limitNotice={filtered.length > MAX_NODE_BATCH_SELECTION
          ? t('nodes.selection_limit_notice', { count: MAX_NODE_BATCH_SELECTION })
          : null}
        busy={selection.busy}
        error={selection.error}
        onEnable={() => selection.setEnabled(true)}
        onDisable={() => selection.setEnabled(false)}
        onClear={selection.clear}
      />

      {loading && nodes.length === 0 ? (
        <div className={pageStyles.loading}>{t('common.loading')}</div>
      ) : nodes.length === 0 ? (
        <EmptyState title={t('nodes.empty_title')} description={t('nodes.empty_description')} />
      ) : filtered.length === 0 ? (
        <EmptyState title={t('nodes.no_results')} description={t('nodes.no_results_help')} action={{ label: t('nodes.clear_filters'), onClick: resetFilters }} />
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
                <th>{t('common.name')}</th>
                <th>{t('nodes.protocol')}</th>
                <th>{t('nodes.server')}</th>
                <th>{t('nodes.country')}</th>
                <th>{t('nodes.source')}</th>
                <th>{t('common.status')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(node => {
                const disabledBySource = node.enabled && isDisabledBySource(node)
                const rowBusy = rowAction.busyId === `toggle:${node.id}` || rowAction.busyId === `delete:${node.id}`
                const copied = isCopied(node.id)
                return (
                  <tr key={node.id} className={tableStyles.row}>
                    <td className={tableStyles.selectionColumn} data-label={t('nodes.selection')}>
                      <input
                        type="checkbox"
                        aria-label={t('nodes.select_node', { name: node.name })}
                        checked={selection.selectedIds.has(node.id)}
                        disabled={!selection.selectedIds.has(node.id) && selection.selectedIds.size >= MAX_NODE_BATCH_SELECTION}
                        onChange={() => selection.toggleOne(node.id)}
                      />
                    </td>
                    <td className={styles.nodeName} data-label={t('common.name')}>{node.name}</td>
                    <td data-label={t('nodes.protocol')}>
                      <Badge variant={PROTOCOL_COLORS[node.protocol] ?? 'default'}>{node.protocol.toUpperCase()}</Badge>
                    </td>
                    <td className={styles.server} data-label={t('nodes.server')}>{node.server}:{node.port}</td>
                    <td data-label={t('nodes.country')}>{node.countryCode ?? '—'}</td>
                    <td data-label={t('nodes.source')}>{getNodeSourceName(node)}</td>
                    <td data-label={t('common.status')}>
                      {disabledBySource ? (
                        <div className={styles.sourcePaused}>
                          <Badge variant="warning">{t('nodes.disabled_by_source')}</Badge>
                          <Link to="/sources" className={styles.sourceLink}>{t('nodes.view_source')}</Link>
                        </div>
                      ) : (
                        <EnabledSwitch
                          checked={node.enabled}
                          aria-label={node.name}
                          loading={rowAction.busyId === `toggle:${node.id}`}
                          disabled={rowBusy}
                          onClick={() => void rowAction.run(`toggle:${node.id}`, () => updateNode(node.id, { enabled: !node.enabled }))}
                        />
                      )}
                    </td>
                    <td data-label={t('common.actions')}>
                      <div className={tableStyles.rowActions}>
                        {node.isManual && (
                          <IconActionButton action="edit" className={styles.rowActionButton} disabled={rowBusy || detailLoading} onClick={() => void openEdit(node)} />
                        )}
                        <IconActionButton
                          action={copied ? 'copied' : 'copy'}
                          className={styles.rowActionButton}
                          disabled={copyingNodeId === node.id}
                          aria-label={copied ? t('nodes.node_uri_copied', { name: node.name }) : t('nodes.copy_node_uri', { name: node.name })}
                          onClick={() => void handleCopyUri(node)}
                        />
                        {node.isManual && (
                          <IconActionButton
                            action="delete"
                            className={styles.rowActionButton}
                            loading={rowAction.busyId === `delete:${node.id}`}
                            disabled={rowBusy}
                            aria-label={t('nodes.delete_node', { name: node.name })}
                            onClick={() => void handleDelete(node)}
                          />
                        )}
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
        onClose={closeFormModal}
        onSave={handleSave}
        saving={modal.saving}
        closeDisabled={modal.saving || detailLoading}
        saveDisabled={detailLoading || (editingRequested && !modal.editing)}
        title={editingRequested ? t('nodes.edit_manual') : t('nodes.add_manual')}
      >
        {modal.error != null && <ErrorNotice error={modal.error} className={formFieldStyles.formError} />}
        {detailLoading && <div className={pageStyles.loading}>{t('common.loading')}</div>}
        {!detailLoading && (!editingRequested || modal.editing) && (
          <>
            {!editingRequested && (
              <div className={styles.uriSection}>
                <TextareaField
                  id="manual-node-uri"
                  label={t('nodes.uri')}
                  mono
                  value={uriInput}
                  onChange={e => modal.setField('uriInput', e.target.value)}
                  placeholder={MANUAL_NODE_URI_PLACEHOLDER}
                  rows={4}
                  hint={t('nodes.uri_hint')}
                />
                <div className={styles.divider}><span>{t('nodes.manual_fields')}</span></div>
              </div>
            )}
            <Input label={t('common.name')} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
            <SelectField
              id="manual-node-protocol"
              label={t('nodes.protocol')}
              hint={t('nodes.protocol_picker_hint')}
              value={form.protocol}
              onChange={e => setForm(f => ({ ...f, protocol: e.target.value as ProxyProtocol, extra: {} }))}
            >
              <optgroup label={t('nodes.common_protocols')}>
                {COMMON_PROTOCOLS.map(p => <option key={p} value={p}>{PROXY_PROTOCOL_REGISTRY[p].label}</option>)}
              </optgroup>
              <optgroup label={t('nodes.other_protocols')}>
                {OTHER_PROTOCOLS.map(p => <option key={p} value={p}>{PROXY_PROTOCOL_REGISTRY[p].label}</option>)}
              </optgroup>
            </SelectField>
            <Input label={t('nodes.server')} value={form.server} onChange={e => setForm(f => ({ ...f, server: e.target.value }))} />
            <Input label={t('nodes.port')} type="number" min="1" max="65535" value={form.port} onChange={e => setForm(f => ({ ...f, port: Number(e.target.value) }))} />
            {protocolFields.length > 0 && (
              <ProtocolFieldsEditor
                protocol={form.protocol}
                fields={protocolFields}
                values={form.extra}
                onChange={(key, value) => setForm(f => ({ ...f, extra: { ...f.extra, [key]: value } }))}
              />
            )}
            <SelectField
              id="manual-node-country"
              label={t('nodes.country')}
              hint={t('nodes.country_hint')}
              value={form.countryCode}
              onChange={e => setForm(f => ({ ...f, countryCode: e.target.value }))}
            >
              <option value="">
                {detectedCountry
                  ? t('nodes.country_auto_detected', {
                      country: `${regionNames.of(detectedCountry.countryCode) ?? detectedCountry.country} (${detectedCountry.countryCode})`,
                    })
                  : t('nodes.country_auto')}
              </option>
              {countryOptions.map(opt => <option key={opt.code} value={opt.code}>{opt.label}</option>)}
            </SelectField>
            <Input label={t('common.notes')} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
            <CheckboxField label={t('common.enabled')} checked={form.enabled} onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} />
          </>
        )}
      </FormModal>
    </div>
  )
}

function ProtocolFieldInput({
  field,
  value,
  onChange,
}: {
  field: ProtocolFieldDefinition
  value: ManualNodeExtraValue
  onChange: (value: ManualNodeExtraValue) => void
}) {
  const { t } = useTranslation()
  const [secretVisible, setSecretVisible] = useState(false)

  if (field.type === 'boolean' && field.allowUnset) {
    return (
      <SelectField
        id={`manual-node-field-${field.key}`}
        label={field.label}
        value={String(value ?? '')}
        onChange={e => onChange(e.target.value === '' ? '' : e.target.value === 'true')}
        options={[
          { value: '', label: t('nodes.client_default') },
          { value: 'true', label: t('nodes.option_enabled') },
          { value: 'false', label: t('nodes.option_disabled') },
        ]}
      />
    )
  }
  if (field.type === 'boolean') {
    return <CheckboxField label={field.label} checked={Boolean(value)} onChange={e => onChange(e.target.checked)} />
  }
  if (field.type === 'select') {
    return (
      <SelectField
        id={`manual-node-field-${field.key}`}
        label={`${field.label}${field.required ? ' *' : ''}`}
        value={String(value ?? '')}
        onChange={e => onChange(e.target.value)}
      >
        {!field.required && <option value="">{t('nodes.field_default')}</option>}
        {field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </SelectField>
    )
  }

  const inputType = field.type === 'number' ? 'number' : field.type === 'password' && !secretVisible ? 'password' : 'text'
  const displayValue = Array.isArray(value) ? value.join(',') : String(value ?? '')
  const secretInputProps = field.type === 'password'
    ? { autoComplete: 'off', autoCapitalize: 'none' as const, spellCheck: false, 'data-1p-ignore': true, 'data-bwignore': true, 'data-lpignore': true }
    : {}

  return (
    <Input
      label={`${field.label}${field.required ? ' *' : ''}`}
      type={inputType}
      value={displayValue}
      placeholder={field.placeholder}
      {...secretInputProps}
      trailingAction={field.type === 'password' ? (
        <button
          type="button"
          aria-label={t(secretVisible ? 'nodes.hide_secret' : 'nodes.show_secret', { field: field.label })}
          aria-pressed={secretVisible}
          onClick={() => setSecretVisible(visible => !visible)}
        >
          <SecretVisibilityIcon visible={secretVisible} />
        </button>
      ) : undefined}
      onChange={e => {
        if (field.type === 'number') onChange(Number(e.target.value))
        else if (field.type === 'string-array') onChange(e.target.value.split(',').map(item => item.trim()).filter(Boolean))
        else onChange(e.target.value)
      }}
    />
  )
}

const ANYTLS_SECTIONS = [
  { titleKey: 'nodes.authentication', gridClass: null, fields: [{ key: 'password' }] },
  {
    titleKey: 'nodes.tls_identity',
    hintKey: 'nodes.anytls_tls_required',
    gridClass: 'protocolSectionGrid' as const,
    fields: [{ key: 'sni' }, { key: 'clientFingerprint' }, { key: 'alpn', wide: true }],
  },
  {
    titleKey: 'nodes.connection_options',
    gridClass: 'protocolToggleGrid' as const,
    fields: [{ key: 'udp' }, { key: 'blockQuic' }, { key: 'skipCertVerify' }],
  },
] as const

function ProtocolFieldsEditor({
  protocol,
  fields,
  values,
  onChange,
}: {
  protocol: ProxyProtocol
  fields: readonly ProtocolFieldDefinition[]
  values: Record<string, ManualNodeExtraValue>
  onChange: (key: string, value: ManualNodeExtraValue) => void
}) {
  const { t } = useTranslation()
  const fieldMap = new Map(fields.map(field => [field.key, field]))
  const renderField = (key: string, className?: string) => {
    const field = fieldMap.get(key)
    if (!field) return null
    return (
      <div key={field.key} className={className}>
        <ProtocolFieldInput
          field={field}
          value={values[field.key] ?? field.defaultValue ?? (field.type === 'boolean' && !field.allowUnset ? false : '')}
          onChange={value => onChange(field.key, value)}
        />
      </div>
    )
  }

  if (protocol === 'anytls') {
    return (
      <div className={styles.anytlsFields}>
        {ANYTLS_SECTIONS.map(section => {
          const content = section.fields.map(item =>
            renderField(item.key, 'wide' in item && item.wide ? styles.protocolFieldWide : undefined),
          )
          return (
            <fieldset key={section.titleKey} className={styles.protocolSection}>
              <legend className="sr-only">{t(section.titleKey)}</legend>
              <div className={styles.protocolSectionTitle} aria-hidden="true"><span>{t(section.titleKey)}</span></div>
              {'hintKey' in section && section.hintKey && (
                <div className={styles.protocolSectionHint}>{t(section.hintKey)}</div>
              )}
              {section.gridClass ? <div className={styles[section.gridClass]}>{content}</div> : content}
            </fieldset>
          )
        })}
      </div>
    )
  }

  return (
    <div className={styles.protocolFields}>
      {fields.map(field => (
        <ProtocolFieldInput
          key={field.key}
          field={field}
          value={values[field.key] ?? field.defaultValue ?? (field.type === 'boolean' && !field.allowUnset ? false : '')}
          onChange={value => onChange(field.key, value)}
        />
      ))}
    </div>
  )
}

function SecretVisibilityIcon({ visible }: { visible: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {visible ? (
        <>
          <path d="m3 3 18 18" />
          <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
          <path d="M9.9 4.2A10.5 10.5 0 0 1 12 4c5.5 0 9 5 9 5a15.7 15.7 0 0 1-2.1 2.7" />
          <path d="M6.6 6.6C4.4 8 3 10 3 10s3.5 5 9 5c1 0 2-.2 2.9-.5" />
        </>
      ) : (
        <>
          <path d="M3 12s3.5-5 9-5 9 5 9 5-3.5 5-9 5-9-5-9-5Z" />
          <circle cx="12" cy="12" r="2" />
        </>
      )}
    </svg>
  )
}
