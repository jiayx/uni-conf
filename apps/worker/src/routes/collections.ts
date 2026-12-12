import { Hono } from 'hono'
import type { Env } from '../types'
import { mapCollection, mapGroup, mapNode, newId, now } from '../db/helpers'
import type { NodeCollection, NodeCollectionSummary, NodeFilter, NodeRename, ProxyGroup, ProxyNode } from '@uni-conf/types'
import { AUTO_NODE_GROUP_PREFIX, DEFAULT_HEALTH_CHECK, DEFAULT_NODE_POOL_PREFIX, isPlainRecord } from '@uni-conf/shared'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import { enabledNodeRowsQuery } from '../services/enabled-node-rows'
import { applyCollectionTransforms } from '../services/collection-transforms'
import { findGroupDeleteBlockers, type GroupDeleteBlocker, validateGroupWrite } from './groups'
import {
  getNextSortOrder,
  normalizeIdList,
  normalizeOptionalText,
  parseStoredIdList,
  resourceInUseResponse,
  validateOptionalBooleanFields,
} from '../services/request-validation'
import { requestWorkspaceId } from '../services/workspaces'

const app = new Hono<{ Bindings: Env }>()
const FILTER_FIELDS = new Set<NodeFilter['field']>(['name', 'server', 'protocol', 'country', 'countryCode', 'tag', 'sourceId'])
const FILTER_OPERATORS = new Set<NodeFilter['operator']>(['contains', 'not_contains', 'regex', 'not_regex', 'equals', 'not_equals', 'in', 'not_in'])
const RENAME_TYPES = new Set<NodeRename['type']>(['replace', 'regex', 'prefix', 'suffix', 'strip_emoji', 'standardize_country', 'auto_number'])
const DEDUP_STRATEGIES = new Set<NodeCollection['dedup']>(['name', 'server_port', 'protocol_server_port', 'full_config'])
const SORT_STRATEGIES = new Set<NodeCollection['sort']>(['country', 'name', 'source', 'protocol', 'manual'])
const LINKED_GROUP_TYPES = new Set<ProxyGroup['type']>(['select', 'url-test', 'fallback'])

app.get('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const [{ results }, { results: nodeRows }] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM collections WHERE workspace_id = ? ORDER BY created_at DESC')
      .bind(workspaceId)
      .all<Record<string, unknown>>(),
    c.env.DB.prepare(enabledNodeRowsQuery(undefined, workspaceId)).all<Record<string, unknown>>(),
  ])
  const nodes = nodeRows.map(mapNode)
  const summaries: NodeCollectionSummary[] = results.map(mapCollection).map(collection => ({
    ...collection,
    nodeCount: countCollectionNodes(nodes, collection),
  }))
  return c.json({ success: true, data: summaries })
})

app.post('/', async (c) => {
  const body = await c.req.json<Partial<NodeCollection>>()
  const validation = validateCollectionWrite(body, { create: true })
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  const id = newId()
  const ts = now()
  const workspaceId = requestWorkspaceId(c)
  await prepareCollectionInsert(c.env.DB, id, validation, ts, workspaceId).run()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)

  const row = await c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapCollection(row!) }, 201)
})

app.post('/with-group', async (c) => {
  const input = validateCollectionWithGroupInput(await c.req.json<unknown>())
  if (!input.valid) return c.json({ success: false, error: input.error }, 400)
  const collectionValidation = validateCollectionWrite(input.collection, { create: true })
  if (!collectionValidation.valid) return c.json({ success: false, error: collectionValidation.error }, 400)

  const collectionId = newId()
  const groupId = newId()
  const groupValidation = validateLinkedGroupWrite(
    collectionValidation.name!,
    collectionId,
    input.groupType,
    collectionValidation.enabled!,
    { create: true },
  )
  if (!groupValidation.valid) return c.json({ success: false, error: groupValidation.error }, 400)

  const ts = now()
  const workspaceId = requestWorkspaceId(c)
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const sortOrder = await getNextSortOrder(c.env.DB, 'groups', workspaceId)

  await c.env.DB.batch([
    prepareCollectionInsert(c.env.DB, collectionId, collectionValidation, ts, workspaceId),
    prepareLinkedGroupInsert(c.env.DB, {
      id: groupId,
      name: groupValidation.name!,
      type: groupValidation.type!,
      collectionId,
      enabled: Boolean(groupValidation.enabled),
      sortOrder,
      ts,
      workspaceId,
    }),
  ])

  const [collectionRow, groupRow] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?').bind(collectionId, workspaceId).first<Record<string, unknown>>(),
    c.env.DB.prepare('SELECT * FROM groups WHERE id = ? AND workspace_id = ?').bind(groupId, workspaceId).first<Record<string, unknown>>(),
  ])
  return c.json({ success: true, data: { collection: mapCollection(collectionRow!), group: mapGroup(groupRow!) } }, 201)
})

app.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Collection not found' }, 404)
  return c.json({ success: true, data: mapCollection(row) })
})

app.put('/:id', async (c) => {
  const id = c.req.param('id')
  const workspaceId = requestWorkspaceId(c)
  const existing = await c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Collection not found' }, 404)
  if (isManagedNodeCollectionNotes(existing.notes)) {
    return c.json({ success: false, error: 'System node groups are managed automatically' }, 409)
  }

  const validation = validateCollectionWrite(await c.req.json<Partial<NodeCollection>>(), { create: false })
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)
  const ts = now()
  await prepareCollectionUpdate(c.env.DB, id, existing, validation, ts, workspaceId).run()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)

  const updated = await c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapCollection(updated!) })
})

app.put('/:id/with-group', async (c) => {
  const id = c.req.param('id')
  const workspaceId = requestWorkspaceId(c)
  const existing = await c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Collection not found' }, 404)
  if (isManagedNodeCollectionNotes(existing.notes)) {
    return c.json({ success: false, error: 'System node groups are managed automatically' }, 409)
  }

  const input = validateCollectionWithGroupInput(await c.req.json<unknown>())
  if (!input.valid) return c.json({ success: false, error: input.error }, 400)
  const collectionValidation = validateCollectionWrite(input.collection, { create: false })
  if (!collectionValidation.valid) return c.json({ success: false, error: collectionValidation.error }, 400)

  const linkedGroup = await c.env.DB.prepare(
    'SELECT * FROM groups WHERE workspace_id = ? AND is_builtin = 0 AND collection_ids = ? ORDER BY created_at ASC LIMIT 1',
  ).bind(workspaceId, JSON.stringify([id])).first<Record<string, unknown>>()
  const groupId = linkedGroup ? String(linkedGroup.id) : newId()
  const groupValidation = validateLinkedGroupWrite(
    collectionValidation.name ?? String(existing.name),
    id,
    input.groupType,
    collectionValidation.enabled ?? Boolean(existing.enabled),
    { create: !linkedGroup, id: groupId },
  )
  if (!groupValidation.valid) return c.json({ success: false, error: groupValidation.error }, 400)

  const ts = now()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const groupStmt = linkedGroup
    ? c.env.DB.prepare(
        `UPDATE groups SET name = ?, type = ?, collection_ids = ?, enabled = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ? AND is_builtin = 0`,
      ).bind(groupValidation.name, groupValidation.type, JSON.stringify([id]), groupValidation.enabled ? 1 : 0, ts, groupId, workspaceId)
    : prepareLinkedGroupInsert(c.env.DB, {
        id: groupId,
        name: groupValidation.name!,
        type: groupValidation.type!,
        collectionId: id,
        enabled: Boolean(groupValidation.enabled),
        sortOrder: await getNextSortOrder(c.env.DB, 'groups', workspaceId),
        ts,
        workspaceId,
      })

  await c.env.DB.batch([
    prepareCollectionUpdate(c.env.DB, id, existing, collectionValidation, ts, workspaceId),
    groupStmt,
  ])

  const [collectionRow, groupRow] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?').bind(id, workspaceId).first<Record<string, unknown>>(),
    c.env.DB.prepare('SELECT * FROM groups WHERE id = ? AND workspace_id = ?').bind(groupId, workspaceId).first<Record<string, unknown>>(),
  ])
  return c.json({ success: true, data: { collection: mapCollection(collectionRow!), group: mapGroup(groupRow!) } })
})

app.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const workspaceId = requestWorkspaceId(c)
  const row = await c.env.DB.prepare('SELECT id, notes FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<{ id: string; notes: string | null }>()
  if (!row) return c.json({ success: false, error: 'Collection not found' }, 404)
  if (isManagedNodeCollectionNotes(row.notes)) {
    return c.json({ success: false, error: 'System node groups are managed automatically' }, 409)
  }

  const [groupRows, exportRows] = await Promise.all([
    c.env.DB.prepare('SELECT id, name, is_builtin, collection_ids FROM groups WHERE workspace_id = ?')
      .bind(workspaceId)
      .all<{ id: string; name: string; is_builtin: number; collection_ids: string | null }>(),
    c.env.DB.prepare('SELECT id, name, include_collection_ids FROM export_configs WHERE workspace_id = ?')
      .bind(workspaceId)
      .all<{ id: string; name: string; include_collection_ids: string | null }>(),
  ])

  const referencingGroups = groupRows.results.filter(g => parseStoredIdList(g.collection_ids).includes(id))
  const nonDedicatedGroups = referencingGroups.filter(g => Boolean(g.is_builtin) || parseStoredIdList(g.collection_ids).length !== 1)
  const blockers: GroupDeleteBlocker[] = [
    ...nonDedicatedGroups.map(group => ({
      error: `node group is referenced by policy group: ${group.name || group.id}`,
      dependency: { type: 'policy-group' as const, id: group.id, name: group.name || group.id },
      remediation: { target: 'groups' as const, id: group.id },
    })),
    ...exportRows.results
      .filter(config => parseStoredIdList(config.include_collection_ids).includes(id))
      .map(config => ({
        error: `node group is included by export profile: ${config.name || config.id}`,
        dependency: { type: 'export-profile' as const, id: config.id, name: config.name || config.id },
        remediation: { target: 'export' as const, id: config.id },
      })),
  ]
  for (const group of referencingGroups.filter(g => !nonDedicatedGroups.includes(g))) {
    const groupBlockers = await findGroupDeleteBlockers(c.env.DB, group.id, workspaceId)
    blockers.push(...groupBlockers.map(blocker => ({
      ...blocker,
      error: `linked policy group cannot be deleted: ${blocker.error}`,
    })))
  }
  if (blockers.length > 0) return resourceInUseResponse(c, blockers)

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM groups WHERE workspace_id = ? AND is_builtin = 0 AND collection_ids = ?')
      .bind(workspaceId, JSON.stringify([id])),
    c.env.DB.prepare('DELETE FROM collections WHERE id = ? AND workspace_id = ?').bind(id, workspaceId),
  ])
  await ensureZeroSetupDefaults(c.env.DB, now(), workspaceId)
  return c.json({ success: true, data: { id } })
})

app.get('/:id/preview', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const row = await c.env.DB.prepare('SELECT * FROM collections WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Collection not found' }, 404)
  const collection = mapCollection(row)

  let nodeRows: Record<string, unknown>[] = []
  if (!collection.emptySelection) {
    const filter = collection.nodeIds.length > 0
      ? { col: 'n.id', ids: collection.nodeIds }
      : collection.sourceIds.length > 0
        ? { col: 'n.source_id', ids: collection.sourceIds }
        : null
    const stmt = filter
      ? c.env.DB.prepare(enabledNodeRowsQuery(`${filter.col} IN (${filter.ids.map(() => '?').join(',')})`, workspaceId)).bind(...filter.ids)
      : c.env.DB.prepare(enabledNodeRowsQuery(undefined, workspaceId))
    nodeRows = (await stmt.all<Record<string, unknown>>()).results
  }

  const nodes = applyCollectionTransforms(nodeRows.map(mapNode), collection)
  return c.json({ success: true, data: { collectionId: id, nodes, total: nodes.length } })
})

type CollectionWriteValidation =
  | {
      valid: true
      name?: string
      sourceIds?: string[]
      nodeIds?: string[]
      filters?: NodeFilter[]
      renames?: NodeRename[]
      dedup?: NodeCollection['dedup']
      sort?: NodeCollection['sort']
      sortCountryOrder?: string[] | null
      enabled?: boolean
      notes?: string | null
    }
  | { valid: false; error: string }

type LinkedGroupType = Extract<ProxyGroup['type'], 'select' | 'url-test' | 'fallback'>
type CollectionWithGroupInputValidation =
  | { valid: true; collection: Partial<NodeCollection>; groupType: LinkedGroupType }
  | { valid: false; error: string }

export function validateCollectionWithGroupInput(value: unknown): CollectionWithGroupInputValidation {
  if (!isPlainRecord(value)) return { valid: false, error: 'body must be an object' }
  if (!isPlainRecord(value.collection)) return { valid: false, error: 'collection must be an object' }
  if (!LINKED_GROUP_TYPES.has(value.groupType as ProxyGroup['type'])) {
    return { valid: false, error: 'groupType must be select, url-test, or fallback' }
  }
  return { valid: true, collection: value.collection as Partial<NodeCollection>, groupType: value.groupType as LinkedGroupType }
}

export function validateCollectionWrite(
  body: Partial<NodeCollection>,
  options: { create: boolean },
): CollectionWriteValidation {
  const booleanError = validateOptionalBooleanFields(body, ['enabled'])
  if (booleanError) return { valid: false, error: booleanError }

  const name = normalizeOptionalText(body.name)
  if ((options.create || body.name !== undefined) && !name) return { valid: false, error: 'name is required' }

  const sourceIds = normalizeIdList(body.sourceIds, 'sourceIds')
  if (!sourceIds.valid) return sourceIds
  const nodeIds = normalizeIdList(body.nodeIds, 'nodeIds')
  if (!nodeIds.valid) return nodeIds
  const sortCountryOrder = normalizeIdList(body.sortCountryOrder, 'sortCountryOrder')
  if (!sortCountryOrder.valid) return sortCountryOrder

  const filters = normalizeFilters(body.filters)
  if (!filters.valid) return filters
  const renames = normalizeRenames(body.renames)
  if (!renames.valid) return renames

  if (body.dedup !== undefined && !DEDUP_STRATEGIES.has(body.dedup)) return { valid: false, error: 'invalid dedup strategy' }
  if (body.sort !== undefined && !SORT_STRATEGIES.has(body.sort)) return { valid: false, error: 'invalid sort strategy' }
  if (body.notes !== undefined && isManagedNodeCollectionNotes(body.notes)) {
    return { valid: false, error: 'system node group marker is reserved' }
  }

  return {
    valid: true,
    name,
    sourceIds: sourceIds.value,
    nodeIds: nodeIds.value,
    filters: filters.value,
    renames: renames.value,
    dedup: options.create ? body.dedup ?? 'name' : body.dedup,
    sort: options.create ? body.sort ?? 'country' : body.sort,
    sortCountryOrder: body.sortCountryOrder !== undefined ? sortCountryOrder.value ?? [] : undefined,
    enabled: options.create ? body.enabled !== false : body.enabled,
    notes: body.notes !== undefined ? normalizeOptionalText(body.notes) ?? null : undefined,
  }
}

function validateLinkedGroupWrite(
  name: string,
  collectionId: string,
  type: LinkedGroupType,
  enabled: boolean,
  options: { create: boolean; id?: string },
) {
  return validateGroupWrite({
    name, type, collectionIds: [collectionId], groupIds: [], builtins: [],
    testUrl: DEFAULT_HEALTH_CHECK.testUrl, interval: DEFAULT_HEALTH_CHECK.interval,
    tolerance: DEFAULT_HEALTH_CHECK.tolerance, lazy: DEFAULT_HEALTH_CHECK.lazy, enabled, isBuiltin: false,
  }, { create: options.create, id: options.id, isBuiltin: false })
}

function prepareLinkedGroupInsert(
  db: D1Database,
  params: { id: string; name: string; type: ProxyGroup['type']; collectionId: string; enabled: boolean; sortOrder: number; ts: string; workspaceId: string },
) {
  return db.prepare(
    `INSERT INTO groups (id, name, type, collection_ids, group_ids, builtins, test_url, interval, tolerance, lazy, enabled, sort_order, is_builtin, created_at, updated_at, workspace_id)
     VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).bind(
    params.id, params.name, params.type, JSON.stringify([params.collectionId]),
    DEFAULT_HEALTH_CHECK.testUrl, DEFAULT_HEALTH_CHECK.interval, DEFAULT_HEALTH_CHECK.tolerance,
    DEFAULT_HEALTH_CHECK.lazy ? 1 : 0, params.enabled ? 1 : 0, params.sortOrder,
    params.ts, params.ts, params.workspaceId,
  )
}

function prepareCollectionInsert(
  db: D1Database,
  id: string,
  validation: Extract<CollectionWriteValidation, { valid: true }>,
  ts: string,
  workspaceId: string,
) {
  return db.prepare(
    `INSERT INTO collections (id, name, source_ids, node_ids, filters, renames, dedup, sort, sort_country_order, enabled, notes, created_at, updated_at, workspace_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, validation.name,
    JSON.stringify(validation.sourceIds ?? []),
    JSON.stringify(validation.nodeIds ?? []),
    JSON.stringify(validation.filters ?? []),
    JSON.stringify(validation.renames ?? []),
    validation.dedup, validation.sort,
    validation.sortCountryOrder ? JSON.stringify(validation.sortCountryOrder) : null,
    validation.enabled ? 1 : 0, validation.notes ?? null, ts, ts, workspaceId,
  )
}

function prepareCollectionUpdate(
  db: D1Database,
  id: string,
  existing: Record<string, unknown>,
  validation: Extract<CollectionWriteValidation, { valid: true }>,
  ts: string,
  workspaceId: string,
) {
  return db.prepare(
    `UPDATE collections SET
      name = ?, source_ids = ?, node_ids = ?, filters = ?, renames = ?,
      dedup = ?, sort = ?, sort_country_order = ?, enabled = ?, notes = ?, updated_at = ?,
      empty_selection = CASE WHEN source_ids != ?2 OR node_ids != ?3 THEN 0 ELSE empty_selection END
     WHERE id = ? AND workspace_id = ?`,
  ).bind(
    validation.name ?? existing.name,
    validation.sourceIds !== undefined ? JSON.stringify(validation.sourceIds) : existing.source_ids,
    validation.nodeIds !== undefined ? JSON.stringify(validation.nodeIds) : existing.node_ids,
    validation.filters !== undefined ? JSON.stringify(validation.filters) : existing.filters,
    validation.renames !== undefined ? JSON.stringify(validation.renames) : existing.renames,
    validation.dedup ?? existing.dedup,
    validation.sort ?? existing.sort,
    validation.sortCountryOrder !== undefined ? JSON.stringify(validation.sortCountryOrder) : existing.sort_country_order,
    validation.enabled !== undefined ? (validation.enabled ? 1 : 0) : existing.enabled,
    validation.notes !== undefined ? validation.notes : existing.notes,
    ts, id, workspaceId,
  )
}

export function isManagedNodeCollectionNotes(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trim()
  return text.startsWith(AUTO_NODE_GROUP_PREFIX) || text.startsWith(DEFAULT_NODE_POOL_PREFIX)
}

export function countCollectionNodes(nodes: ProxyNode[], collection: NodeCollection): number {
  let candidates = nodes
  if (collection.emptySelection || collection.nodeIds.length > 0) {
    const nodeIds = new Set(collection.nodeIds)
    candidates = nodes.filter(node => nodeIds.has(node.id))
  } else if (collection.sourceIds.length > 0) {
    const sourceIds = new Set(collection.sourceIds)
    candidates = nodes.filter(node => sourceIds.has(node.sourceId))
  }
  return applyCollectionTransforms(candidates, collection).length
}

function normalizeFilters(value: unknown): { valid: true; value?: NodeFilter[] } | { valid: false; error: string } {
  if (value === undefined) return { valid: true }
  if (!Array.isArray(value)) return { valid: false, error: 'filters must be an array' }

  const filters: NodeFilter[] = []
  for (const [index, filter] of value.entries()) {
    if (!filter || typeof filter !== 'object') return { valid: false, error: `invalid filter at index ${index}` }
    const item = filter as Partial<NodeFilter>
    const booleanError = validateOptionalBooleanFields(item, ['enabled'])
    if (booleanError) return { valid: false, error: `${booleanError} at filter index ${index}` }
    if (!FILTER_FIELDS.has(item.field as NodeFilter['field'])) return { valid: false, error: `invalid filter field at index ${index}` }
    if (!FILTER_OPERATORS.has(item.operator as NodeFilter['operator'])) return { valid: false, error: `invalid filter operator at index ${index}` }
    const filterValue = normalizeFilterValue(item.value, item.operator as NodeFilter['operator'])
    if (!filterValue.valid) return { valid: false, error: `${filterValue.error} at index ${index}` }
    if ((item.operator === 'regex' || item.operator === 'not_regex') && !isValidRegex(Array.isArray(filterValue.value) ? filterValue.value[0] ?? '' : filterValue.value)) {
      return { valid: false, error: `invalid filter regex at index ${index}` }
    }
    filters.push({
      id: normalizeOptionalText(item.id) ?? `filter-${index}`,
      field: item.field as NodeFilter['field'],
      operator: item.operator as NodeFilter['operator'],
      value: filterValue.value,
      enabled: item.enabled !== false,
    })
  }
  return { valid: true, value: filters }
}

function normalizeFilterValue(
  value: unknown,
  operator: NodeFilter['operator'],
): { valid: true; value: string | string[] } | { valid: false; error: string } {
  const listOperator = operator === 'in' || operator === 'not_in'
  if (Array.isArray(value)) {
    const items = value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    return items.length === 0
      ? { valid: false, error: 'filter value is required' }
      : { valid: true, value: listOperator ? [...new Set(items)] : items[0]! }
  }
  const text = normalizeOptionalText(value)
  if (!text) return { valid: false, error: 'filter value is required' }
  if (!listOperator) return { valid: true, value: text }
  const items = text.split(',').map(item => item.trim()).filter(Boolean)
  return items.length === 0
    ? { valid: false, error: 'filter value is required' }
    : { valid: true, value: [...new Set(items)] }
}

function normalizeRenames(value: unknown): { valid: true; value?: NodeRename[] } | { valid: false; error: string } {
  if (value === undefined) return { valid: true }
  if (!Array.isArray(value)) return { valid: false, error: 'renames must be an array' }

  const renames: NodeRename[] = []
  for (const [index, rename] of value.entries()) {
    if (!rename || typeof rename !== 'object') return { valid: false, error: `invalid rename at index ${index}` }
    const item = rename as Partial<NodeRename>
    const booleanError = validateOptionalBooleanFields(item, ['enabled'])
    if (booleanError) return { valid: false, error: `${booleanError} at rename index ${index}` }
    const type = item.type as NodeRename['type']
    if (!RENAME_TYPES.has(type)) return { valid: false, error: `invalid rename type at index ${index}` }
    const pattern = normalizeOptionalText(item.pattern)
    if ((type === 'replace' || type === 'regex') && !pattern) {
      return { valid: false, error: `rename pattern is required at index ${index}` }
    }
    if (type === 'regex' && !isValidRegex(item.pattern ?? '')) {
      return { valid: false, error: `invalid rename regex at index ${index}` }
    }
    renames.push({
      id: normalizeOptionalText(item.id) ?? `rename-${index}`,
      type,
      pattern,
      replacement: item.replacement !== undefined ? String(item.replacement) : undefined,
      enabled: item.enabled !== false,
      order: Number.isFinite(Number(item.order)) ? Number(item.order) : index,
    })
  }
  return { valid: true, value: renames }
}

function isValidRegex(pattern: string): boolean {
  try { new RegExp(pattern); return true } catch { return false }
}

export default app
