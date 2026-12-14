import { EnabledSwitch } from '@/components/ui/EnabledSwitch/EnabledSwitch'
import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/PageHeader/PageHeader'
import { Button } from '@/components/ui/Button/Button'
import { Badge } from '@/components/ui/Badge/Badge'
import { EmptyState } from '@/components/ui/EmptyState/EmptyState'
import { ErrorNotice } from '@/components/ui/ErrorNotice/ErrorNotice'
import { LoadErrorState } from '@/components/ui/LoadErrorState/LoadErrorState'
import { FormSkeleton, TableSkeleton } from '@/components/ui/Skeleton/Skeleton'
import { SvgIcon } from '@/components/ui/Icons/Icons'
import { FormModal } from '@/components/ui/Modal/Modal'
import { BatchSelectionBar } from '@/components/ui/BatchSelectionBar/BatchSelectionBar'
import { CheckboxField, SelectField, TextareaField } from '@/components/ui/FormFields/FormFields'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { Input } from '@/components/ui/Input/Input'
import { toast } from '@/store/toast.store'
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
  hy2: 'purple', tuic: 'purple', anytls: 'purple', wireguard: 'info', socks5: 'default', http: 'default', https: 'default',
}
const CORE_PROTOCOLS: ProxyProtocol[] = [
  'ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'anytls', 'wireguard', 'socks5', 'http', 'https',
]

type CreateMode = 'uri' | 'manual'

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
  const [createMode, setCreateMode] = useState<CreateMode>('uri')
  const [editingRequested, setEditingRequested] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const rowAction = useRowAction()
  const [copyingNodeId, setCopyingNodeId] = useState<string | null>(null)
  const { isCopied, copy } = useCopyWithFeedback()

  useEffect(() => { void fetchNodes(); void fetchSources() }, [fetchNodes, fetchSources])
  useEffect(() => {
    if (loadError != null && nodes.length > 0) toast.error(loadError)
  }, [loadError, nodes.length])
  useEffect(() => {
    if (searchParams.get('create') !== '1') return
    const nextParams = new URLSearchParams(searchParams)
    nextParams.delete('create')
    setSearchParams(nextParams, { replace: true })
  }, [searchParams, setSearchParams])

  const locale = i18n.resolvedLanguage ?? i18n.language
  const regionNames = useMemo(() => new Intl.DisplayNames([locale], { type: 'region' }), [locale])
  const countryOptions = useMemo(
    () => COUNTRY_FLAG_MAP
      .map(([flag, country, code]) => ({ code, country, flag, label: `${flag} ${regionNames.of(code) ?? country} (${code})` }))
      .sort((left, right) => left.label.localeCompare(right.label, locale)),
    [locale, regionNames],
  )
  const countryOptionByCode = useMemo(
    () => new Map(countryOptions.map(option => [option.code, option])),
    [countryOptions],
  )
  const formatCountryLabel = useCallback(
    (code: string) => countryOptionByCode.get(code)?.label ?? `${regionNames.of(code) ?? code} (${code})`,
    [countryOptionByCode, regionNames],
  )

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
  const protocolOptions = CORE_PROTOCOLS.includes(form.protocol)
    ? CORE_PROTOCOLS
    : [...CORE_PROTOCOLS, form.protocol]
  const detectedCountry = detectCountry(form.name)
  const manualNodes = useMemo(() => nodes.filter(node => node.isManual), [nodes])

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
    setCreateMode('uri')
    modal.openCreate()
  }

  const openEdit = useCallback(async (summary: ProxyNode) => {
    setEditingRequested(true)
    setDetailLoading(true)
    setCreateMode('manual')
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

  useRequestedEdit(manualNodes, openEdit, undefined, loading)

  const closeFormModal = () => {
    setEditingRequested(false)
    setDetailLoading(false)
    modal.setForm(createInitialEditor())
    modal.setInitialForm(createInitialEditor())
    modal.close()
  }

  const handleSave = async () => {
    if (detailLoading || (editingRequested && !modal.editing)) return

    if (!editingRequested && createMode === 'uri') {
      const uris = uriInput.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      if (uris.length === 0) {
        modal.setError(t('nodes.uri_required'))
        return
      }
      modal.setSaving(true)
      modal.setError(null)
      try {
        if (uris.length === 1) {
          await addNode({ uri: uris[0]! })
        } else {
          const results = await Promise.allSettled(uris.map(uri => addNode({ uri })))
          const failedLines: string[] = []
          let firstError: unknown = null
          results.forEach((result, index) => {
            if (result.status === 'rejected') {
              failedLines.push(uris[index]!)
              if (!firstError) firstError = result.reason
            }
          })
          if (failedLines.length > 0) {
            modal.setField('uriInput', failedLines.join('\n'))
            modal.setError(firstError instanceof Error
              ? firstError
              : new Error(t('nodes.uri_batch_failed', { count: failedLines.length })))
            return
          }
        }
        modal.setOpen(false)
        modal.setForm(createInitialEditor())
      } catch (error) {
        modal.setError(error)
      } finally {
        modal.setSaving(false)
      }
      return
    }

    const trimmedName = form.name.trim()
    const trimmedServer = form.server.trim()
    if (!trimmedName || !trimmedServer || !Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
      modal.setError(t('nodes.required_fields'))
      return
    }
    const extra = completeManualNodeExtra(form.protocol, compactManualNodeExtra(form.extra))
    const missingFields = getMissingRequiredManualNodeFields(form.protocol, extra)
    if (missingFields.length > 0) {
      modal.setError(t('nodes.missing_protocol_fields', { fields: missingFields.join(', ') }))
      return
    }
    modal.setSaving(true)
    modal.setError(null)
    try {
      const selectedCountry = countryOptions.find(option => option.code === form.countryCode)
      const country = selectedCountry
        ? { country: selectedCountry.country, countryCode: selectedCountry.code }
        : detectedCountry
      const payload = {
        ...(modal.editing ? { sourceId: modal.editing.sourceId } : {}),
        name: trimmedName,
        protocol: form.protocol,
        server: trimmedServer,
        port: form.port,
        country: country?.country ?? '',
        countryCode: country?.countryCode ?? '',
        enabled: form.enabled,
        tags: modal.editing?.tags ?? [],
        notes: form.notes.trim(),
        rawConfig: extra,
        parsedConfig: buildManualNodeParsedConfig(form.protocol, trimmedServer, form.port, extra, modal.editing?.parsedConfig),
        isManual: true,
      }
      if (modal.editing) await updateNode(modal.editing.id, payload)
      else await addNode(payload)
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
    try {
      const { uri } = await api.nodes.getUri(node.id)
      await copy(uri, node.id)
    } catch (error) {
      toast.error(error)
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
          {countries.map(c => <option key={c} value={c}>{formatCountryLabel(c)}</option>)}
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
        <TableSkeleton rows={6} cols={6} />
      ) : loadError != null && nodes.length === 0 ? (
        <LoadErrorState error={loadError} onRetry={() => void fetchNodes()} />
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
                const toggling = rowAction.isBusy(`toggle:${node.id}`)
                const deleting = rowAction.isBusy(`delete:${node.id}`)
                const rowBusy = toggling || deleting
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
                    <td data-label={t('nodes.country')}>{node.countryCode ? formatCountryLabel(node.countryCode) : '—'}</td>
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
                          loading={toggling}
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
                            loading={deleting}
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
        {modal.error != null && <ErrorNotice error={modal.error} />}
        {detailLoading && <FormSkeleton fields={4} />}
        {!detailLoading && (!editingRequested || modal.editing) && (
          <>
            {!editingRequested && (
              <div className={styles.modeTabs} role="tablist" aria-label={t('nodes.add_manual')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={createMode === 'uri'}
                  className={`${styles.modeTab} ${createMode === 'uri' ? styles.modeTabActive : ''}`}
                  onClick={() => { setCreateMode('uri'); modal.setError(null) }}
                >
                  {t('nodes.mode_uri')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={createMode === 'manual'}
                  className={`${styles.modeTab} ${createMode === 'manual' ? styles.modeTabActive : ''}`}
                  onClick={() => { setCreateMode('manual'); modal.setError(null) }}
                >
                  {t('nodes.mode_manual')}
                </button>
              </div>
            )}
            {!editingRequested && createMode === 'uri' ? (
              <div className={styles.uriSection}>
                <TextareaField
                  id="manual-node-uri"
                  label={t('nodes.uri')}
                  mono
                  value={uriInput}
                  onChange={e => modal.setField('uriInput', e.target.value)}
                  placeholder={MANUAL_NODE_URI_PLACEHOLDER}
                  rows={6}
                  hint={t('nodes.uri_hint')}
                />
              </div>
            ) : (
              <>
                <Input label={t('common.name')} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
                <SelectField
                  id="manual-node-protocol"
                  label={t('nodes.protocol')}
                  hint={t('nodes.protocol_picker_hint')}
                  value={form.protocol}
                  onChange={e => setForm(f => ({ ...f, protocol: e.target.value as ProxyProtocol, extra: {} }))}
                  options={protocolOptions.map(p => ({ value: p, label: PROXY_PROTOCOL_REGISTRY[p].label }))}
                />
                <Input label={t('nodes.server')} value={form.server} onChange={e => setForm(f => ({ ...f, server: e.target.value }))} />
                <Input label={t('nodes.port')} type="number" min="1" max="65535" value={form.port} onChange={e => setForm(f => ({ ...f, port: Number(e.target.value) }))} />
                {protocolFields.length > 0 && (
                  <ProtocolFieldsEditor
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
          <SvgIcon name={secretVisible ? 'eyeOff' : 'eye'} size={15} />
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

function ProtocolFieldsEditor({
  fields,
  values,
  onChange,
}: {
  fields: readonly ProtocolFieldDefinition[]
  values: Record<string, ManualNodeExtraValue>
  onChange: (key: string, value: ManualNodeExtraValue) => void
}) {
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
