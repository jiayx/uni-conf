import type {
  ExportConfig,
  ExportNodeNamingMode,
  NodeCollection,
  ProxyGroup,
  ProxyNode,
  ProxyRule,
  ProxySource,
  RemoteRuleSet,
} from '@uni-conf/types'
import {
  jsonParse,
  mapCollection,
  mapExportConfig,
  mapGroup,
  mapNode,
  mapRemoteRuleSet,
  mapRule,
  mapSource,
} from './db/helpers'
import { applyRoutingPolicyGroupLinks, listAutoCollectionKeysById } from './services/routing-policy-groups'
import { enabledNodeRowsQuery } from './services/enabled-node-rows'
import { getAppSettings } from './services/app-settings'
import { applyCollectionTransforms } from './services/collection-transforms'
import { DEFAULT_WORKSPACE_ID, workspaceEntityId } from './services/workspaces'
import { proxyConnectionFingerprint, sanitizeExportLabel } from '@uni-conf/shared'

type Row = Record<string, unknown>

export interface ExportData {
  config?: ExportConfig
  nodeRows: Row[]
  groupRows: Row[]
  ruleRows: Row[]
  remoteSetRows: Row[]
  sourceRows: Row[]
  sources: ProxySource[]
  nodes: ProxyNode[]
  groups: ProxyGroup[]
  rules: ProxyRule[]
  remoteSets: RemoteRuleSet[]
  collectionNodeNames: Record<string, string[]>
}

export async function getExportConfigById(db: D1Database, id: string, workspaceId?: string): Promise<ExportConfig | null> {
  const row = await db
    .prepare(`SELECT * FROM export_configs WHERE id = ?${workspaceId ? ' AND workspace_id = ?' : ''}`)
    .bind(...(workspaceId ? [id, workspaceId] : [id]))
    .first<Row>()
  return row ? mapExportConfig(row) : null
}

export async function getEnabledExportConfigByToken(db: D1Database, token: string): Promise<ExportConfig | null> {
  const row = await db.prepare('SELECT * FROM export_configs WHERE token = ? AND enabled = 1').bind(token).first<Row>()
  return row ? mapExportConfig(row) : null
}

export async function buildExportData(
  db: D1Database,
  config?: ExportConfig,
  requestedFormat?: ExportConfig['format'],
  requestedWorkspaceId?: string,
): Promise<ExportData> {
  const workspaceId = requestedWorkspaceId ?? config?.workspaceId ?? DEFAULT_WORKSPACE_ID
  const settings = await getAppSettings(db, workspaceId)

  const allNodeRows = await selectRows(db, enabledNodeRowsQuery(undefined, workspaceId))
  const collectionRows = await buildCollectionNodeRows(db, allNodeRows, workspaceId)
  const autoCollectionKeysById = await listAutoCollectionKeysById(db, workspaceId)
  const allGroupRows = applyRoutingPolicyGroupLinks(
    await selectRows(db, `SELECT * FROM groups WHERE workspace_id = '${workspaceId}' AND enabled = 1 ORDER BY sort_order ASC`),
    settings.routingOutletPreferences,
    autoCollectionKeysById,
  )
  const selectedRuleRows = await selectRows(
    db,
    `SELECT * FROM rules WHERE workspace_id = '${workspaceId}' AND enabled = 1 ORDER BY sort_order ASC`,
    config?.includeRuleIds,
  )
  const selectedRemoteSetRows = await selectRows(
    db,
    `SELECT * FROM remote_rule_sets WHERE workspace_id = '${workspaceId}' AND enabled = 1 ORDER BY sort_order ASC, created_at ASC`,
    config?.includeRemoteSetIds,
  )
  const finalTargetGroupId = workspaceEntityId(
    workspaceId,
    settings.unmatchedTrafficPolicy === 'direct' ? 'builtin-direct' : 'builtin-proxy',
  )
  const groupRows = resolveExportGroupRows(allGroupRows, config, selectedRuleRows, selectedRemoteSetRows, finalTargetGroupId)
  const collectionScopeIds = resolveCollectionScopeIds(config, groupRows, requestedFormat)
  const nodeRows = collectionScopeIds.length ? mergeCollectionRows(collectionRows, collectionScopeIds) : allNodeRows
  const sourceNameById = await buildSourceNameById(db, workspaceId)
  const exportNodeRows = applyExportNodeNames(applyDefaultExportDedup(nodeRows), sourceNameById, settings.exportNodeNamingMode)

  const exportGroupIds = new Set(groupRows.map(row => String(row.id)))
  const ruleRows: Row[] = [
    ...filterRowsByTargetGroup(selectedRuleRows, exportGroupIds).filter(row => String(row.type) !== 'MATCH'),
    {
      id: workspaceEntityId(workspaceId, 'builtin-unmatched-traffic'),
      name: 'Unmatched traffic',
      type: 'MATCH',
      payload: '',
      no_resolve: 0,
      target_group_id: finalTargetGroupId,
      enabled: 1,
      sort_order: Number.MAX_SAFE_INTEGER,
      notes: 'Managed by unmatched traffic policy',
      compatibility: '[]',
      created_at: '',
      updated_at: '',
    },
  ]
  const remoteSetRows = filterRowsByTargetGroup(selectedRemoteSetRows, exportGroupIds)
  const sourceRows = await selectRows(
    db,
    `SELECT * FROM sources WHERE workspace_id = '${workspaceId}' AND enabled = 1 AND type = 'url' ORDER BY created_at ASC`,
  )
  return {
    config,
    nodeRows: exportNodeRows,
    groupRows,
    ruleRows,
    remoteSetRows,
    sourceRows,
    sources: sourceRows.map(mapSource),
    nodes: exportNodeRows.map(mapNode),
    groups: groupRows.map(mapGroup),
    rules: ruleRows.map(mapRule),
    remoteSets: remoteSetRows.map(mapRemoteRuleSet),
    collectionNodeNames: buildCollectionNodeNames(collectionRows, exportNodeRows),
  }
}

const targetGroupId = (row: Row) => String(row.target_override_group_id ?? row.target_group_id ?? row.targetGroupId ?? '')

export function filterRowsByTargetGroup(rows: Row[], enabledGroupIds: Set<string>): Row[] {
  return rows.filter(row => enabledGroupIds.has(targetGroupId(row)))
}

export function resolveExportGroupRows(
  allGroupRows: Row[],
  config: ExportConfig | undefined,
  selectedRuleRows: Row[],
  selectedRemoteSetRows: Row[],
  finalTargetGroupId: string,
): Row[] {
  const hasGroupScope = Boolean(config?.includeGroupIds.length)
  const hasRuleScope = Boolean(config?.includeRuleIds.length)
  const hasSetScope = Boolean(config?.includeRemoteSetIds.length)
  if (!hasGroupScope && !hasRuleScope && !hasSetScope) return allGroupRows

  const roots = new Set<string>([
    ...(config?.includeGroupIds ?? []),
    finalTargetGroupId,
    ...(hasRuleScope ? selectedRuleRows.map(targetGroupId) : []),
    ...(hasSetScope ? selectedRemoteSetRows.map(targetGroupId) : []),
  ])
  roots.delete('')
  return expandReferencedGroupRows(allGroupRows, [...roots])
}

async function selectRows(db: D1Database, baseSql: string, includeIds?: string[]): Promise<Row[]> {
  if (!includeIds?.length) return (await db.prepare(baseSql).all<Row>()).results
  const placeholders = includeIds.map(() => '?').join(',')
  const clause = baseSql.includes(' ORDER BY ')
    ? baseSql.replace(' ORDER BY ', ` AND id IN (${placeholders}) ORDER BY `)
    : `${baseSql} AND id IN (${placeholders})`
  return (await db.prepare(clause).bind(...includeIds).all<Row>()).results
}

export function expandReferencedGroupRows(groupRows: Row[], includeGroupIds?: string[]): Row[] {
  if (!includeGroupIds?.length) return groupRows
  const rowsById = new Map(groupRows.map(row => [String(row.id), row]))
  const selected = new Set<string>()
  const pending = [...includeGroupIds]
  while (pending.length > 0) {
    const id = pending.shift()
    if (!id || selected.has(id)) continue
    const row = rowsById.get(id)
    if (!row) continue
    selected.add(id)
    for (const childId of parseStringArray(row.group_ids)) {
      if (!selected.has(childId)) pending.push(childId)
    }
  }
  return groupRows.filter(row => selected.has(String(row.id)))
}

export function resolveCollectionScopeIds(
  config: ExportConfig | undefined,
  groupRows: Row[],
  requestedFormat?: ExportConfig['format'],
): string[] {
  const fmt = requestedFormat ?? config?.format
  if (config && (fmt === 'nodes_base64' || fmt === 'nodes_raw')) return config.includeCollectionIds
  const groupCollectionIds = [...new Set(groupRows.flatMap(row => parseStringArray(row.collection_ids)))]
  return groupCollectionIds.length > 0 ? groupCollectionIds : config?.includeCollectionIds ?? []
}

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String)
  return typeof value === 'string' ? jsonParse<string[]>(value) ?? [] : []
}

async function buildCollectionNodeRows(db: D1Database, allNodeRows: Row[], workspaceId: string): Promise<Map<string, Row[]>> {
  const { results } = await db.prepare('SELECT * FROM collections WHERE workspace_id = ? AND enabled = 1')
    .bind(workspaceId)
    .all<Row>()
  const rowsById = new Map(allNodeRows.map(row => [String(row.id), row]))
  const collectionRows = new Map<string, Row[]>()
  for (const collection of results.map(mapCollection)) {
    const scopedNodes = scopeRowsForCollection(allNodeRows, collection).map(mapNode)
    const rows = applyCollectionTransforms(scopedNodes, collection)
      .flatMap((node) => { const row = rowsById.get(node.id); return row ? [{ ...row, name: node.name }] : [] })
    collectionRows.set(collection.id, rows)
  }
  return collectionRows
}

function mergeCollectionRows(collectionRows: Map<string, Row[]>, collectionIds: string[]): Row[] {
  const selected = new Map<string, Row>()
  for (const id of collectionIds) {
    for (const row of collectionRows.get(id) ?? []) selected.set(String(row.id), row)
  }
  return [...selected.values()]
}

export function buildCollectionNodeNames(collectionRows: Map<string, Row[]>, exportedRows: Row[]): Record<string, string[]> {
  const exportedNameById = new Map(exportedRows.map(row => [String(row.id), String(row.name ?? '')]))
  const exportedNameByDedupKey = new Map(exportedRows.map(row => [getExportDedupKey(row), String(row.name ?? '')]))
  const result: Record<string, string[]> = {}
  for (const [collectionId, rows] of collectionRows) {
    const names = new Set<string>()
    for (const row of rows) {
      const id = String(row.id)
      const name = exportedNameById.has(id) ? exportedNameById.get(id) : exportedNameByDedupKey.get(getExportDedupKey(row))
      if (name) names.add(name)
    }
    result[collectionId] = [...names]
  }
  return result
}

async function buildSourceNameById(db: D1Database, workspaceId: string): Promise<Map<string, string>> {
  const { results } = await db.prepare('SELECT id, name FROM sources WHERE workspace_id = ?')
    .bind(workspaceId)
    .all<{ id: string; name: string }>()
  return new Map(results.map(row => [row.id, row.name]))
}

export function applyExportNodeNames(rows: Row[], sourceNameById: Map<string, string>, mode: ExportNodeNamingMode): Row[] {
  if (mode === 'original') return rows.map(row => ({ ...row, name: sanitizeExportLabel(row.name) }))
  const counters = new Map<string, number>()
  return rows.map((row) => {
    const countryCode = String(row.country_code ?? '').trim().toUpperCase()
    const country = String(row.country ?? '').trim()
    const region = countryCode || (country ? normalizeExportNamePart(country) : 'Other')
    const sourceName = normalizeExportNamePart(sourceNameById.get(String(row.source_id ?? '')) ?? String(row.source_id ?? 'Source'))
    const key = mode === 'region_sequence' ? region : mode === 'source_region_sequence' ? `${sourceName}\u0000${region}` : `${region}\u0000${sourceName}`
    const seq = ((counters.get(key) ?? 0) + 1).toString().padStart(2, '0')
    counters.set(key, Number(seq))
    const name = mode === 'region_sequence'
      ? `${region} - ${seq}`
      : mode === 'source_region_sequence'
        ? `${sourceName} - ${region} - ${seq}`
        : `${region} - ${sourceName} - ${seq}`
    return { ...row, name }
  })
}

export function applyDefaultExportDedup(rows: Row[]): Row[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    const key = getExportDedupKey(row)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function getExportDedupKey(row: Row): string {
  return proxyConnectionFingerprint({
    protocol: String(row.protocol ?? ''),
    server: String(row.server ?? ''),
    port: Number(row.port ?? 0),
    parsedConfig: typeof row.parsed_config === 'string' ? row.parsed_config : null,
    rawConfig: typeof row.raw_config === 'string' ? row.raw_config : null,
  })
}

function normalizeExportNamePart(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Unknown'
}

function scopeRowsForCollection(rows: Row[], collection: NodeCollection): Row[] {
  if (collection.emptySelection || collection.nodeIds.length > 0) {
    const nodeIds = new Set(collection.nodeIds)
    return rows.filter(row => nodeIds.has(String(row.id)))
  }
  if (collection.sourceIds.length > 0) {
    const sourceIds = new Set(collection.sourceIds)
    return rows.filter(row => sourceIds.has(String(row.source_id)))
  }
  return rows
}
